// RIFF/WAVE reading and writing in plain JS. parseWav decodes PCM (8-bit unsigned, 16/24/32-bit signed),
// IEEE float 32 and WAVE_FORMAT_EXTENSIBLE wrappers of those, mixed down to mono Float32 samples in [-1, 1]
// (and, with { keepChannels: true }, also each channel on its own as channelData).
// encodeWav writes 16-bit PCM: mono from `samples`, or one channel per entry of `channelData` (interleaved).

const FORMAT_PCM = 1
const FORMAT_FLOAT = 3
const FORMAT_EXTENSIBLE = 0xfffe

// status 415 lets an HTTP caller pass the error straight to the client as "unsupported media"
class WavError extends Error {
  constructor (message) {
    super(message)
    this.name = 'WavError'
    this.status = 415
  }
}

const toBuffer = (input) => {
  if (Buffer.isBuffer(input)) return input
  if (input instanceof Uint8Array) return Buffer.from(input.buffer, input.byteOffset, input.byteLength)
  throw new TypeError('parseWav expects a Buffer or Uint8Array')
}

const isWav = (input) => {
  const buf = toBuffer(input)
  return buf.length >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WAVE'
}

const readFmt = (buf, at, size) => {
  if (size < 16 || at + 16 > buf.length) throw new WavError('WAV fmt chunk is too short')
  let code = buf.readUInt16LE(at)
  // Extensible: the real format code is the first two bytes of the sub-format GUID (offset 24)
  if (code === FORMAT_EXTENSIBLE) {
    if (size < 40 || at + 26 > buf.length) throw new WavError('WAV extensible fmt chunk is too short')
    code = buf.readUInt16LE(at + 24)
  }
  return {
    code,
    channels: buf.readUInt16LE(at + 2),
    sampleRate: buf.readUInt32LE(at + 4),
    bitsPerSample: buf.readUInt16LE(at + 14)
  }
}

// Sample reader for one encoding: (buffer, byte offset) -> value in [-1, 1]
const sampleReader = ({ code, bitsPerSample }) => {
  if (code === FORMAT_FLOAT && bitsPerSample === 32) return (b, o) => b.readFloatLE(o)
  if (code !== FORMAT_PCM) return null
  if (bitsPerSample === 8) return (b, o) => (b[o] - 128) / 128
  if (bitsPerSample === 16) return (b, o) => b.readInt16LE(o) / 32768
  if (bitsPerSample === 24) return (b, o) => b.readIntLE(o, 3) / 8388608
  if (bitsPerSample === 32) return (b, o) => b.readInt32LE(o) / 2147483648
  return null
}

const parseWav = (input, { keepChannels = false } = {}) => {
  const buf = toBuffer(input)
  if (!isWav(buf)) throw new WavError('Not a WAV file (no RIFF/WAVE header)')

  let fmt = null
  let data = null
  let offset = 12
  while (offset + 8 <= buf.length) {
    const id = buf.toString('ascii', offset, offset + 4)
    const size = buf.readUInt32LE(offset + 4)
    const body = offset + 8
    if (id === 'fmt ') fmt = readFmt(buf, body, size)
    else if (id === 'data') data = { start: body, size: Math.min(size, buf.length - body) }
    offset = body + size + (size & 1) // chunks are word-aligned: odd sizes carry a pad byte
  }

  if (!fmt) throw new WavError('WAV file has no fmt chunk')
  if (!data) throw new WavError('WAV file has no data chunk')
  const read = sampleReader(fmt)
  if (!read) throw new WavError(`Unsupported WAV encoding: format ${fmt.code}, ${fmt.bitsPerSample}-bit`)
  if (fmt.channels < 1) throw new WavError('WAV file declares no channels')
  if (fmt.sampleRate < 1) throw new WavError('WAV file declares no sample rate')

  const bytes = fmt.bitsPerSample / 8
  const blockAlign = bytes * fmt.channels
  const frames = Math.floor(data.size / blockAlign)
  const samples = new Float32Array(frames)
  const channelData = keepChannels ? Array.from({ length: fmt.channels }, () => new Float32Array(frames)) : null
  for (let f = 0, o = data.start; f < frames; f++) {
    let sum = 0
    for (let c = 0; c < fmt.channels; c++, o += bytes) {
      const value = read(buf, o)
      if (channelData) channelData[c][f] = value
      sum += value
    }
    samples[f] = sum / fmt.channels
  }

  return {
    sampleRate: fmt.sampleRate,
    channels: fmt.channels,
    bitsPerSample: fmt.bitsPerSample,
    format: fmt.code === FORMAT_FLOAT ? 'float' : 'pcm',
    samples,
    ...(channelData ? { channelData } : {})
  }
}

// Non-finite samples are written as 0, the rest clamped to [-1, 1]
const toInt16 = (x) => (Number.isFinite(x) ? Math.round(Math.max(-1, Math.min(1, x)) * 32767) : 0)

const encodeWav = ({ sampleRate, samples, channelData = [samples] }) => {
  if (!Number.isInteger(sampleRate) || sampleRate < 1) throw new RangeError('sampleRate must be a positive integer')
  const channels = channelData.length
  const frames = channelData[0].length
  if (channelData.some(c => c.length !== frames)) throw new RangeError('Every channel must have the same length')
  const blockAlign = channels * 2
  const dataSize = frames * blockAlign
  const out = Buffer.alloc(44 + dataSize)
  out.write('RIFF', 0, 'ascii')
  out.writeUInt32LE(36 + dataSize, 4)
  out.write('WAVEfmt ', 8, 'ascii')
  out.writeUInt32LE(16, 16)
  out.writeUInt16LE(FORMAT_PCM, 20)
  out.writeUInt16LE(channels, 22)
  out.writeUInt32LE(sampleRate, 24)
  out.writeUInt32LE(sampleRate * blockAlign, 28)
  out.writeUInt16LE(blockAlign, 32)
  out.writeUInt16LE(16, 34)
  out.write('data', 36, 'ascii')
  out.writeUInt32LE(dataSize, 40)
  for (let c = 0; c < channels; c++) {
    const data = channelData[c]
    for (let f = 0, o = 44 + c * 2; f < frames; f++, o += blockAlign) out.writeInt16LE(toInt16(data[f]), o)
  }
  return out
}

module.exports = { parseWav, encodeWav, isWav, WavError }
