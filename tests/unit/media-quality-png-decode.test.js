// decodePng: 8-bit RGB and RGBA PNGs (every row filter type) back to RGB24 frames, so a rendered still
// can go through the frame checks without ffmpeg. Test PNGs are built here with each filter applied.
const test = require('node:test')
const assert = require('node:assert/strict')
const zlib = require('zlib')
const { encodePng, decodePng, crc32 } = require('../../server/lib/media-quality/png')
const quality = require('../../server/lib/media-quality')
const { rainbow, solid } = require('./helpers/frames')

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

const chunk = (type, body) => {
  const out = Buffer.alloc(12 + body.length)
  out.writeUInt32BE(body.length, 0)
  out.write(type, 4, 'latin1')
  body.copy(out, 8)
  out.writeUInt32BE(crc32(out.subarray(4, 8 + body.length)), 8 + body.length)
  return out
}

const paeth = (a, b, c) => {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c
}

// Encodes RGBA (or RGB) pixels with row filter `filterFor(y)`, split over two IDAT chunks
const encodeFiltered = ({ width, height, channels, pixel, filterFor }) => {
  const stride = width * channels
  const rows = []
  let previous = Buffer.alloc(stride)
  for (let y = 0; y < height; y++) {
    const row = Buffer.alloc(stride)
    for (let x = 0; x < width; x++) row.set(pixel(x, y).slice(0, channels), x * channels)
    const filter = filterFor(y)
    const out = Buffer.alloc(stride + 1)
    out[0] = filter
    for (let i = 0; i < stride; i++) {
      const a = i >= channels ? row[i - channels] : 0
      const b = previous[i]
      const c = i >= channels ? previous[i - channels] : 0
      const predictor = [0, a, b, (a + b) >> 1, paeth(a, b, c)][filter]
      out[i + 1] = (row[i] - predictor) & 0xff
    }
    rows.push(out)
    previous = row
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header.set([8, channels === 4 ? 6 : 2, 0, 0, 0], 8)
  const data = zlib.deflateSync(Buffer.concat(rows))
  const half = data.length >> 1
  return Buffer.concat([SIGNATURE, chunk('IHDR', header), chunk('IDAT', data.subarray(0, half)), chunk('IDAT', data.subarray(half)), chunk('IEND', Buffer.alloc(0))])
}

const pixel = (x, y) => [(x * 37 + y * 11) & 0xff, (x * 5 + y * 53) & 0xff, (x * y + 7) & 0xff, 255]

test('decodePng round-trips encodePng output', () => {
  const frame = rainbow(24, 10)
  const decoded = decodePng(encodePng(frame))
  assert.equal(decoded.width, 24)
  assert.equal(decoded.height, 10)
  assert.deepEqual(decoded.data, frame.data)
})

for (const channels of [3, 4]) {
  test(`decodePng undoes every row filter (${channels === 4 ? 'RGBA' : 'RGB'})`, () => {
    const png = encodeFiltered({ width: 9, height: 10, channels, pixel, filterFor: y => y % 5 })
    const decoded = decodePng(png)
    for (let y = 0; y < 10; y++) {
      for (let x = 0; x < 9; x++) {
        const i = (y * 9 + x) * 3
        assert.deepEqual([...decoded.data.subarray(i, i + 3)], pixel(x, y).slice(0, 3), `pixel ${x},${y}`)
      }
    }
  })
}

test('decodePng composites RGBA over black, so a transparent canvas reads as black', () => {
  const png = encodeFiltered({ width: 2, height: 1, channels: 4, pixel: (x) => (x === 0 ? [200, 100, 50, 0] : [200, 100, 50, 255]), filterFor: () => 0 })
  const { data } = decodePng(png)
  assert.deepEqual([...data], [0, 0, 0, 200, 100, 50])
})

test('decodePng refuses what it does not read, with a clear message', () => {
  assert.throws(() => decodePng(Buffer.from('not a png')), /not a PNG/)
  const header = Buffer.alloc(13)
  header.writeUInt32BE(1, 0)
  header.writeUInt32BE(1, 4)
  header.set([16, 2, 0, 0, 0], 8)
  const sixteenBit = Buffer.concat([SIGNATURE, chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(Buffer.alloc(7))), chunk('IEND', Buffer.alloc(0))])
  assert.throws(() => decodePng(sixteenBit), /8-bit RGB or RGBA/)
})

test('decodePng is exported from the media-quality index and feeds the frame checks', () => {
  const frame = quality.decodePng(encodePng(solid(16, 16, [0, 0, 0])))
  const { issues } = quality.assessFrameSequence([frame], { requireMotion: false })
  assert.ok(issues.some(i => i.code === 'black_screen'))
})
