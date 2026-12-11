// Rendered audio crosses from the page as base64 chunks of each channel's Float32 samples (little-endian,
// as the page's Float32Array bytes). These turn them back into Float32Arrays and into a 16-bit WAV.
const { encodeWav } = require('../audio/wav')

// base64 chunks, in order -> one Float32Array of exactly `length` samples
const decodeFloat32Chunks = (chunks, length) => {
  const out = new Float32Array(length)
  let at = 0
  for (const chunk of chunks) {
    const bytes = Buffer.from(chunk, 'base64')
    if (bytes.length % 4) throw new Error('A rendered audio chunk is not a whole number of float32 samples')
    const count = bytes.length / 4
    if (at + count > length) throw new Error(`Rendered audio has more than ${length} samples, expected ${length}`)
    for (let i = 0; i < count; i++) out[at + i] = bytes.readFloatLE(i * 4)
    at += count
  }
  if (at !== length) throw new Error(`Rendered audio has ${at} samples, expected ${length}`)
  return out
}

// { sampleRate, channels: [[base64 chunk, ...] per channel], length } -> 16-bit PCM WAV Buffer
const assembleWav = ({ sampleRate, channels, length }) =>
  encodeWav({ sampleRate, channelData: channels.map(chunks => decodeFloat32Chunks(chunks, length)) })

module.exports = { decodeFloat32Chunks, assembleWav }
