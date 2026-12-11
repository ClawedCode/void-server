// Render request validation. Everything the renderer accepts is checked here, strictly: unknown
// fields, wrong types and out-of-range values are a 400 before any browser or ffmpeg work starts.
const { HttpError } = require('../http-error')
const { FORMATS: OUTPUT_FORMATS } = require('./encode')

const KINDS = ['glsl', 'canvas', 'three']
const FORMATS = Object.keys(OUTPUT_FORMATS)
const AUDIO_FORMATS = ['mp4', 'webm']
const FIELDS = new Set(['kind', 'code', 'width', 'height', 'fps', 'durationSec', 'format', 'audio', 'seed', 'atSec'])

const LIMITS = {
  minSize: 16,
  maxSize: 1920,
  maxFps: 60,
  // Browsers show GIF frame delays under 2/100 s as 1/10 s, so faster GIFs would play slowly
  maxGifFps: 50,
  maxDurationSec: 60,
  maxFrames: 3600,
  maxCodeBytes: 200 * 1024
}

const DEFAULT_SEED = 1

const bad = (message) => new HttpError(400, message)

const integerIn = (value, name, min, max) => {
  if (!Number.isInteger(value) || value < min || value > max) throw bad(`${name} must be an integer from ${min} to ${max}`)
  return value
}

const numberIn = (value, name, min, max, { exclusiveMin = false } = {}) => {
  const ok = typeof value === 'number' && Number.isFinite(value) && (exclusiveMin ? value > min : value >= min) && value <= max
  if (!ok) throw bad(`${name} must be a number ${exclusiveMin ? 'above' : 'from'} ${min} ${exclusiveMin ? 'and up to' : 'to'} ${max}`)
  return value
}

const oneOf = (value, name, options) => {
  if (!options.includes(value)) throw bad(`${name} must be one of ${options.join(', ')}`)
  return value
}

// -> { kind, code, width, height, fps, durationSec, format, frames, seed, audio, atSec }
// png: one frame at atSec (default 0), durationSec optional (null); video: frames = durationSec * fps
const validateRenderInput = (input) => {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw bad('The request body must be a JSON object')
  const unknown = Object.keys(input).filter(key => !FIELDS.has(key))
  if (unknown.length) throw bad(`Unknown field(s): ${unknown.join(', ')}`)

  const kind = oneOf(input.kind, 'kind', KINDS)
  const format = oneOf(input.format, 'format', FORMATS)
  const { code } = input
  if (typeof code !== 'string' || !code.trim()) throw bad('code must be a non-empty string')
  if (Buffer.byteLength(code, 'utf8') > LIMITS.maxCodeBytes) throw bad(`code must be at most ${LIMITS.maxCodeBytes / 1024} KB`)

  const width = integerIn(input.width, 'width', LIMITS.minSize, LIMITS.maxSize)
  const height = integerIn(input.height, 'height', LIMITS.minSize, LIMITS.maxSize)
  const fps = integerIn(input.fps, 'fps', 1, LIMITS.maxFps)
  if (format === 'gif' && fps > LIMITS.maxGifFps) throw bad(`fps must be at most ${LIMITS.maxGifFps} for gif output`)
  const seed = input.seed === undefined ? DEFAULT_SEED : integerIn(input.seed, 'seed', 0, 2 ** 32 - 1)

  if (input.audio !== undefined) {
    if (!AUDIO_FORMATS.includes(format)) throw bad(`audio can only be added to ${AUDIO_FORMATS.join(' or ')} output`)
    if (typeof input.audio !== 'string' || !input.audio.trim()) throw bad('audio must be a path inside the data directory')
  }
  const audio = input.audio === undefined ? null : input.audio

  const hasDuration = input.durationSec !== undefined
  const durationSec = hasDuration || format !== 'png'
    ? numberIn(input.durationSec, 'durationSec', 0, LIMITS.maxDurationSec, { exclusiveMin: true })
    : null

  if (format === 'png') {
    const atSec = input.atSec === undefined ? 0 : numberIn(input.atSec, 'atSec', 0, LIMITS.maxDurationSec)
    return { kind, code, width, height, fps, durationSec, format, frames: 1, seed, audio, atSec }
  }
  if (input.atSec !== undefined) throw bad('atSec is only used for png output')
  const frames = Math.round(durationSec * fps)
  if (frames > LIMITS.maxFrames) throw bad(`durationSec x fps gives ${frames} frames; at most ${LIMITS.maxFrames} are allowed`)
  if (frames < 2) throw bad('A video needs at least 2 frames: raise durationSec or fps')
  return { kind, code, width, height, fps, durationSec, format, frames, seed, audio, atSec: null }
}

module.exports = { validateRenderInput, LIMITS }
