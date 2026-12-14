// server/lib/audio/wav.js: RIFF/WAVE parsing (PCM 8/16/24/32-bit, float 32, extensible) and 16-bit encoding.
const test = require('node:test')
const assert = require('node:assert/strict')
const { parseWav, encodeWav, isWav } = require('../../server/lib/audio/wav')

// Builds a WAV from per-frame channel values in [-1, 1]. `extensible` wraps the format in
// WAVE_FORMAT_EXTENSIBLE; `before` adds chunks ahead of fmt; `dataSizeOverride` lies about the data size.
const buildWav = ({ format = 1, bits = 16, channels = 1, sampleRate = 8000, frames, extensible = false, before = [], dataSizeOverride }) => {
  const bytes = bits / 8
  const data = Buffer.alloc(frames.length * channels * bytes)
  let o = 0
  for (const frame of frames) {
    for (let c = 0; c < channels; c++) {
      const v = frame[c]
      if (format === 3) data.writeFloatLE(v, o)
      else if (bits === 8) data.writeUInt8(Math.round(v * 127) + 128, o)
      else if (bits === 16) data.writeInt16LE(Math.round(v * 32767), o)
      else if (bits === 24) data.writeIntLE(Math.round(v * 8388607), o, 3)
      else data.writeInt32LE(Math.round(v * 2147483647), o)
      o += bytes
    }
  }
  const fmt = Buffer.alloc(extensible ? 40 : 16)
  fmt.writeUInt16LE(extensible ? 0xfffe : format, 0)
  fmt.writeUInt16LE(channels, 2)
  fmt.writeUInt32LE(sampleRate, 4)
  fmt.writeUInt32LE(sampleRate * channels * bytes, 8)
  fmt.writeUInt16LE(channels * bytes, 12)
  fmt.writeUInt16LE(bits, 14)
  if (extensible) {
    fmt.writeUInt16LE(22, 16)
    fmt.writeUInt16LE(bits, 18)
    fmt.writeUInt32LE(channels === 2 ? 3 : 4, 20)
    // KSDATAFORMAT_SUBTYPE_*: format code in the first two bytes, then the fixed GUID tail
    Buffer.from([format, 0, 0, 0, 0, 0, 0x10, 0, 0x80, 0, 0, 0xaa, 0, 0x38, 0x9b, 0x71]).copy(fmt, 24)
  }
  const chunk = (id, body, size = body.length) => {
    const head = Buffer.alloc(8)
    head.write(id, 0, 'ascii')
    head.writeUInt32LE(size, 4)
    return Buffer.concat([head, body, body.length % 2 ? Buffer.alloc(1) : Buffer.alloc(0)])
  }
  const body = Buffer.concat([
    Buffer.from('WAVE'),
    ...before.map(([id, b]) => chunk(id, b)),
    chunk('fmt ', fmt),
    chunk('data', data, dataSizeOverride ?? data.length)
  ])
  const riff = Buffer.alloc(8)
  riff.write('RIFF', 0, 'ascii')
  riff.writeUInt32LE(body.length, 4)
  return Buffer.concat([riff, body])
}

const close = (actual, expected, eps = 1e-3) =>
  assert.ok(Math.abs(actual - expected) < eps, `expected ${expected}, got ${actual}`)

const FRAMES = [[0], [0.5], [-0.5], [0.25]]

for (const bits of [8, 16, 24, 32]) {
  test(`parses ${bits}-bit PCM mono`, () => {
    const wav = parseWav(buildWav({ bits, frames: FRAMES }))
    assert.equal(wav.sampleRate, 8000)
    assert.equal(wav.channels, 1)
    assert.equal(wav.bitsPerSample, bits)
    assert.equal(wav.format, 'pcm')
    assert.ok(wav.samples instanceof Float32Array)
    assert.equal(wav.samples.length, 4)
    FRAMES.forEach(([v], i) => close(wav.samples[i], v, bits === 8 ? 0.01 : 1e-3))
  })
}

test('parses IEEE float 32 (format 3)', () => {
  const wav = parseWav(buildWav({ format: 3, bits: 32, frames: [[0.125], [-1], [1]] }))
  assert.equal(wav.format, 'float')
  assert.deepEqual(Array.from(wav.samples), [0.125, -1, 1])
})

test('mixes stereo down to mono by averaging the channels', () => {
  const wav = parseWav(buildWav({ channels: 2, frames: [[0.5, -0.5], [1, 0], [0.2, 0.4]] }))
  assert.equal(wav.channels, 2)
  assert.equal(wav.samples.length, 3)
  close(wav.samples[0], 0)
  close(wav.samples[1], 0.5)
  close(wav.samples[2], 0.3)
})

test('reads the sub-format of WAVE_FORMAT_EXTENSIBLE', () => {
  const pcm = parseWav(buildWav({ extensible: true, bits: 24, channels: 2, frames: [[0.5, 0.5]] }))
  assert.equal(pcm.format, 'pcm')
  close(pcm.samples[0], 0.5)
  const float = parseWav(buildWav({ extensible: true, format: 3, bits: 32, frames: [[0.75]] }))
  assert.equal(float.format, 'float')
  assert.equal(float.samples[0], 0.75)
})

test('skips unknown chunks and honours odd-size padding', () => {
  const buf = buildWav({ frames: FRAMES, before: [['LIST', Buffer.from('abc')], ['junk', Buffer.alloc(5, 7)]] })
  const wav = parseWav(buf)
  assert.equal(wav.samples.length, 4)
  close(wav.samples[1], 0.5)
})

test('clamps a data chunk size that overruns the buffer', () => {
  const wav = parseWav(buildWav({ frames: FRAMES, dataSizeOverride: 0xffffff00 }))
  assert.equal(wav.samples.length, 4)
  close(wav.samples[3], 0.25)
})

test('accepts a Uint8Array view', () => {
  const buf = buildWav({ frames: FRAMES })
  const view = new Uint8Array(buf.buffer, buf.byteOffset, buf.length)
  assert.equal(parseWav(view).samples.length, 4)
})

test('rejects garbage and unsupported encodings with clear errors', () => {
  assert.throws(() => parseWav(Buffer.from('definitely not audio, just text')), /Not a WAV file/)
  assert.throws(() => parseWav(Buffer.alloc(4)), /Not a WAV file/)
  assert.throws(() => parseWav('RIFF'), /Buffer/)
  const noData = buildWav({ frames: FRAMES }).subarray(0, 12 + 8 + 16)
  assert.throws(() => parseWav(noData), /no data chunk/)
  const riffOnly = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WAVE')])
  assert.throws(() => parseWav(riffOnly), /no fmt chunk/)
  const adpcm = buildWav({ frames: FRAMES })
  adpcm.writeUInt16LE(2, 20)
  assert.throws(() => parseWav(adpcm), /Unsupported WAV encoding/)
  const err = (() => { try { parseWav(Buffer.from('nope nope nope')) } catch (e) { return e } })()
  assert.equal(err.status, 415)
})

test('isWav sniffs the RIFF/WAVE header', () => {
  assert.equal(isWav(buildWav({ frames: FRAMES })), true)
  assert.equal(isWav(Buffer.from('ID3\u0003 not a wav file')), false)
  assert.equal(isWav(Buffer.alloc(3)), false)
})

test('encodeWav writes 16-bit mono PCM that parses back', () => {
  const samples = new Float32Array([0, 0.5, -0.5, 1, -1, 2])
  const buf = encodeWav({ sampleRate: 22050, samples })
  assert.equal(buf.length, 44 + samples.length * 2)
  const wav = parseWav(buf)
  assert.equal(wav.sampleRate, 22050)
  assert.equal(wav.bitsPerSample, 16)
  assert.equal(wav.channels, 1)
  close(wav.samples[1], 0.5)
  close(wav.samples[2], -0.5)
  close(wav.samples[5], 1) // clamped
  assert.throws(() => encodeWav({ sampleRate: 0, samples }), /sampleRate/)
})

test('keepChannels: each channel on its own beside the mono mix', () => {
  const left = Float32Array.from([0.5, -0.5, 0.25])
  const right = Float32Array.from([0, 0.5, -0.25])
  const wav = parseWav(encodeWav({ sampleRate: 8000, channelData: [left, right] }), { keepChannels: true })
  assert.equal(wav.channelData.length, 2)
  for (let i = 0; i < 3; i++) {
    assert.ok(Math.abs(wav.channelData[0][i] - left[i]) < 1e-4)
    assert.ok(Math.abs(wav.channelData[1][i] - right[i]) < 1e-4)
    assert.ok(Math.abs(wav.samples[i] - (left[i] + right[i]) / 2) < 1e-4)
  }
  assert.equal(parseWav(encodeWav({ sampleRate: 8000, channelData: [left, right] })).channelData, undefined)
})
