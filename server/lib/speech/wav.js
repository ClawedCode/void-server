// The dictation audio the server accepts: a WAV file of 16-bit PCM, one channel, 16 kHz (what whisper.cpp
// reads, and what the Chat page records and encodes itself). It is parsed here and written out again with a
// fresh 44-byte header, so whisper.cpp only ever reads a file this server wrote. Nothing here touches disk.
const { HttpError } = require('../http-error')

const SAMPLE_RATE = 16000
const MAX_SECONDS = 180
const MIN_SECONDS = 0.3
const HEADER_BYTES = 44
const MAX_DATA_BYTES = MAX_SECONDS * SAMPLE_RATE * 2
// The largest body worth reading: the samples plus room for the header and a few extra chunks
const MAX_BODY_BYTES = MAX_DATA_BYTES + 64 * 1024
// Below this peak (of 32767) the recording is taken as silence and not transcribed: whisper.cpp tends to
// invent words ("Thank you.") for silent audio
const SILENCE_PEAK = 300

const bad = (message, status = 400) => new HttpError(status, message)

// The chunks of a RIFF/WAVE buffer -> { fmt, data } (Buffers), or a 400
const readChunks = (buf) => {
  if (buf.length < HEADER_BYTES || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    throw bad('The audio must be a WAV file')
  }
  const chunks = {}
  let offset = 12
  while (offset + 8 <= buf.length) {
    const id = buf.toString('ascii', offset, offset + 4)
    const size = buf.readUInt32LE(offset + 4)
    const start = offset + 8
    // A recorder that streams may leave the data size unset (0 or 0xFFFFFFFF): take the rest of the file
    const end = id === 'data' && (size === 0 || start + size > buf.length) ? buf.length : start + size
    if (end > buf.length) throw bad(`The WAV file is cut short (in its ${id.trim()} chunk)`)
    if (id === 'fmt ' || id === 'data') chunks[id.trim()] = buf.subarray(start, end)
    if (id === 'data') break
    offset = end + (size % 2)
  }
  if (!chunks.fmt || !chunks.data) throw bad('The WAV file has no fmt or data chunk')
  return chunks
}

/**
 * A WAV upload -> { pcm: Buffer of 16-bit samples, durationSec, peak }. Refuses (HttpError 400 or 413)
 * anything but 16-bit PCM, mono, 16 kHz, shorter than MIN_SECONDS or longer than MAX_SECONDS.
 */
const parseDictationWav = (buf) => {
  if (!Buffer.isBuffer(buf) || !buf.length) throw bad('Send the recording as the request body (audio/wav)')
  if (buf.length > MAX_BODY_BYTES) throw bad(`A recording is at most ${MAX_SECONDS} seconds`, 413)
  const { fmt, data } = readChunks(buf)
  if (fmt.length < 16) throw bad('The WAV fmt chunk is too short')
  const format = fmt.readUInt16LE(0)
  const channels = fmt.readUInt16LE(2)
  const rate = fmt.readUInt32LE(4)
  const bits = fmt.readUInt16LE(14)
  if (format !== 1 || bits !== 16) throw bad('The WAV file must hold 16-bit PCM samples')
  if (channels !== 1) throw bad('The WAV file must have one channel')
  if (rate !== SAMPLE_RATE) throw bad(`The WAV file must be sampled at ${SAMPLE_RATE} Hz`)
  const pcm = data.subarray(0, data.length - (data.length % 2))
  if (pcm.length > MAX_DATA_BYTES) throw bad(`A recording is at most ${MAX_SECONDS} seconds`, 413)
  const durationSec = pcm.length / 2 / SAMPLE_RATE
  if (durationSec < MIN_SECONDS) throw bad('The recording is too short')
  let peak = 0
  for (let i = 0; i < pcm.length; i += 2) {
    const v = Math.abs(pcm.readInt16LE(i))
    if (v > peak) peak = v
  }
  return { pcm, durationSec, peak }
}

// 16-bit mono PCM samples -> a canonical WAV file (Buffer)
const encodeWav = (pcm, sampleRate = SAMPLE_RATE) => {
  const header = Buffer.alloc(HEADER_BYTES)
  header.write('RIFF', 0, 'ascii')
  header.writeUInt32LE(36 + pcm.length, 4)
  header.write('WAVE', 8, 'ascii')
  header.write('fmt ', 12, 'ascii')
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(1, 22)
  header.writeUInt32LE(sampleRate, 24)
  header.writeUInt32LE(sampleRate * 2, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36, 'ascii')
  header.writeUInt32LE(pcm.length, 40)
  return Buffer.concat([header, pcm])
}

module.exports = { parseDictationWav, encodeWav, SAMPLE_RATE, MAX_SECONDS, MAX_BODY_BYTES, SILENCE_PEAK }
