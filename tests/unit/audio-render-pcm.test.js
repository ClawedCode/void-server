// Rendered audio comes back from the page as base64 chunks of Float32 channel data
// (server/lib/audio-render/pcm.js) and is written as 16-bit PCM WAV, mono or stereo (server/lib/audio/wav.js).
const test = require('node:test')
const assert = require('node:assert/strict')
const { decodeFloat32Chunks, assembleWav } = require('../../server/lib/audio-render/pcm')
const { encodeWav, parseWav } = require('../../server/lib/audio/wav')

// What the page does: the channel's bytes, sliced every `chunkSamples` samples, each slice base64
const toChunks = (samples, chunkSamples) => {
  const chunks = []
  for (let i = 0; i < samples.length; i += chunkSamples) {
    const part = samples.subarray(i, i + chunkSamples)
    chunks.push(Buffer.from(part.buffer, part.byteOffset, part.byteLength).toString('base64'))
  }
  return chunks
}

const ramp = (n, scale = 1) => Float32Array.from({ length: n }, (_, i) => scale * ((i / n) * 2 - 1))

test('chunks decode back to the exact Float32 samples, whatever the chunk size', () => {
  const samples = ramp(1001)
  for (const size of [1, 7, 256, 1000, 1001, 5000]) {
    const decoded = decodeFloat32Chunks(toChunks(samples, size), samples.length)
    assert.ok(decoded instanceof Float32Array)
    assert.deepEqual(Array.from(decoded), Array.from(samples), `chunk size ${size}`)
  }
})

test('chunks that do not add up to the expected length are refused', () => {
  const chunks = toChunks(ramp(100), 30)
  assert.throws(() => decodeFloat32Chunks(chunks, 101), /100 samples, expected 101/)
  assert.throws(() => decodeFloat32Chunks(chunks.slice(1), 100), /expected 100/)
  // A chunk that is not a whole number of float32 samples
  assert.throws(() => decodeFloat32Chunks([Buffer.from([1, 2, 3]).toString('base64')], 1), /whole number/)
})

test('assembleWav writes interleaved 16-bit PCM with the channel count in the header', () => {
  const left = Float32Array.from([0, 0.5, -0.5, 1])
  const right = Float32Array.from([1, -1, 0.25, 0])
  const wav = assembleWav({ sampleRate: 22050, channels: [toChunks(left, 3), toChunks(right, 2)], length: 4 })
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF')
  assert.equal(wav.readUInt16LE(22), 2, 'channels')
  assert.equal(wav.readUInt32LE(24), 22050, 'sample rate')
  assert.equal(wav.readUInt32LE(28), 22050 * 4, 'byte rate')
  assert.equal(wav.readUInt16LE(32), 4, 'block align')
  assert.equal(wav.readUInt32LE(40), 16, 'data size')
  const frames = []
  for (let o = 44; o < wav.length; o += 4) frames.push([wav.readInt16LE(o), wav.readInt16LE(o + 2)])
  assert.deepEqual(frames, [[0, 32767], [16384, -32767], [-16383, 8192], [32767, 0]])
  const parsed = parseWav(wav)
  assert.equal(parsed.channels, 2)
  assert.equal(parsed.samples.length, 4)
})

test('encodeWav keeps its mono form and clamps out-of-range and non-finite samples', () => {
  const mono = encodeWav({ sampleRate: 8000, samples: Float32Array.from([2, -3, NaN, Infinity, 0.5]) })
  assert.equal(mono.readUInt16LE(22), 1)
  const values = [0, 1, 2, 3, 4].map(i => mono.readInt16LE(44 + i * 2))
  assert.deepEqual(values, [32767, -32767, 0, 0, 16384])
  const stereo = encodeWav({ sampleRate: 8000, channelData: [Float32Array.from([0.5]), Float32Array.from([-0.5])] })
  assert.equal(stereo.readUInt16LE(22), 2)
  assert.deepEqual([stereo.readInt16LE(44), stereo.readInt16LE(46)], [16384, -16383])
  assert.throws(() => encodeWav({ sampleRate: 8000, channelData: [new Float32Array(2), new Float32Array(3)] }), /same length/)
})
