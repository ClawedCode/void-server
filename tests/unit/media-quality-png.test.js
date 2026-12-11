// Minimal PNG encoder and contact sheets: decoded back with a small inflate-based reader (and by
// ffmpeg when it is installed) to prove the bytes round-trip.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const zlib = require('zlib')
const { spawnSync } = require('child_process')
const { encodePng, crc32 } = require('../../server/lib/media-quality/png')
const { encodeContactSheet } = require('../../server/lib/media-quality')
const ffmpeg = require('../../server/services/ffmpeg-service')
const { fromFn, solid, rainbow } = require('./helpers/frames')

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

// Reads 8-bit RGB PNGs whose rows all use filter 0, checking every chunk's CRC
const decodePng = (png) => {
  assert.deepEqual(png.subarray(0, 8), SIGNATURE)
  const chunks = []
  for (let at = 8; at < png.length;) {
    const length = png.readUInt32BE(at)
    const type = png.toString('latin1', at + 4, at + 8)
    const body = png.subarray(at + 8, at + 8 + length)
    assert.equal(png.readUInt32BE(at + 8 + length), crc32(png.subarray(at + 4, at + 8 + length)), `${type} CRC`)
    chunks.push({ type, body })
    at += 12 + length
  }
  assert.deepEqual(chunks.map(c => c.type), ['IHDR', 'IDAT', 'IEND'])
  const ihdr = chunks[0].body
  const width = ihdr.readUInt32BE(0)
  const height = ihdr.readUInt32BE(4)
  assert.deepEqual([...ihdr.subarray(8)], [8, 2, 0, 0, 0])
  const raw = zlib.inflateSync(chunks[1].body)
  assert.equal(raw.length, height * (1 + width * 3))
  const data = Buffer.alloc(width * height * 3)
  for (let y = 0; y < height; y++) {
    const row = y * (1 + width * 3)
    assert.equal(raw[row], 0)
    raw.copy(data, y * width * 3, row + 1, row + 1 + width * 3)
  }
  return { width, height, data }
}

test('crc32 matches the standard check value', () => {
  assert.equal(crc32(Buffer.from('123456789')), 0xcbf43926)
  assert.equal(crc32(Buffer.from('IEND')), 0xae426082)
})

test('encodePng round-trips an RGB frame', () => {
  const frame = rainbow(37, 11)
  const decoded = decodePng(encodePng(frame))
  assert.equal(decoded.width, 37)
  assert.equal(decoded.height, 11)
  assert.deepEqual(decoded.data, frame.data)
})

test('encodePng rejects malformed frames', () => {
  assert.throws(() => encodePng({ width: 2, height: 2, data: Buffer.alloc(5) }), /12 bytes/)
})

test('encodeContactSheet tiles frames in a grid, left to right then top to bottom', () => {
  const colors = [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 0], [0, 255, 255]]
  const frames = colors.map(c => solid(4, 3, c))
  const sheet = decodePng(encodeContactSheet(frames, { columns: 3 }))
  assert.equal(sheet.width, 12)
  assert.equal(sheet.height, 6)
  const at = (x, y) => [...sheet.data.subarray((y * sheet.width + x) * 3, (y * sheet.width + x) * 3 + 3)]
  assert.deepEqual(at(0, 0), colors[0])
  assert.deepEqual(at(5, 2), colors[1])
  assert.deepEqual(at(11, 0), colors[2])
  assert.deepEqual(at(0, 3), colors[3])
  assert.deepEqual(at(7, 5), colors[4])
  assert.deepEqual(at(11, 5), [0, 0, 0], 'empty cells stay black')
})

test('encodeContactSheet defaults to a near-square grid and checks its input', () => {
  const frames = Array.from({ length: 4 }, () => solid(2, 2, [9, 9, 9]))
  const sheet = decodePng(encodeContactSheet(frames))
  assert.deepEqual([sheet.width, sheet.height], [4, 4])
  assert.throws(() => encodeContactSheet([]), /at least one frame/)
  assert.throws(() => encodeContactSheet([solid(2, 2, [0, 0, 0]), solid(3, 2, [0, 0, 0])]), /same size/)
  assert.throws(() => encodeContactSheet(frames, { columns: 0 }), /columns/)
})

test('ffmpeg decodes the encoded PNG to the same pixels', async (t) => {
  if (!(await ffmpeg.isFfmpegAvailable())) return t.skip('ffmpeg is not installed')
  const frame = fromFn(20, 10, (x, y) => [x * 12, y * 25, (x + y) * 8])
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-png-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'frame.png')
  fs.writeFileSync(file, encodePng(frame))
  const out = spawnSync(await ffmpeg.getFfmpegPath(), ['-v', 'error', '-i', file, '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'])
  assert.equal(out.status, 0, String(out.stderr))
  assert.deepEqual(out.stdout, frame.data)
})
