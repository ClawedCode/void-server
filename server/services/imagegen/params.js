// Shared request validator for image generation. Each adapter declares a paramSpec: the parameters it supports and
// their bounds. A rule is { type: 'int' | 'number', min, max, step, default, values? }, { type: 'text', maxLength } or
// { type: 'image' }; an adapter may also list allowed `sizes` ("WxH"). Requests are checked against the spec: unknown or
// unsupported parameters, out-of-range values and sizes off the adapter's step are refused (HttpError 400), fractional
// values snap to their step, and missing values come from the owner's defaults, then the spec's.
const crypto = require('crypto')
const { HttpError } = require('../../lib/http-error')
const { normalizeImages } = require('../ai/images')
const { IMAGE_TYPES } = require('./http')

const MAX_PROMPT = 4000
const MAX_COUNT = 4
const MAX_INIT_IMAGE_BYTES = 10 * 1024 * 1024
const MAX_SEED = 2 ** 32 - 1
const PARAM_NAMES = ['negativePrompt', 'width', 'height', 'steps', 'guidance', 'seed', 'count', 'initImage', 'strength']

const bad = (message) => new HttpError(400, message)
const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value) && !Buffer.isBuffer(value)
const randomSeed = () => crypto.randomInt(0, MAX_SEED)

const decimals = (step) => (String(step).split('.')[1] || '').length

const checkNumber = (name, value, rule) => {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw bad(`${name} must be a number`)
  if (rule.type === 'int' && !Number.isInteger(value)) throw bad(`${name} must be a whole number`)
  if (rule.values && !rule.values.includes(value)) throw bad(`${name} must be one of ${rule.values.join(', ')}`)
  if (value < rule.min || value > rule.max) throw bad(`${name} must be from ${rule.min} to ${rule.max}`)
  if (rule.type === 'int' && rule.step > 1 && value % rule.step !== 0) throw bad(`${name} must be a multiple of ${rule.step}`)
  if (rule.type === 'number' && rule.step) return Number((Math.round(value / rule.step) * rule.step).toFixed(decimals(rule.step)))
  return value
}

const checkText = (name, value, rule) => {
  if (typeof value !== 'string') throw bad(`${name} must be text`)
  if (value.length > rule.maxLength) throw bad(`${name} must be at most ${rule.maxLength} characters`)
  return value
}

// A base64 string, data URL or Buffer -> { buffer, mime }, sniffed from the bytes.
const checkImage = (name, value) => {
  const checked = normalizeImages([{ data: value }], { maxCount: 1, maxBytes: MAX_INIT_IMAGE_BYTES })
  if (!checked.ok) throw bad(`${name}: ${checked.error.replace(/^Image 1: /, '')}`)
  const [image] = checked.images
  if (!IMAGE_TYPES.includes(image.mimeType)) throw bad(`${name} must be a PNG, JPEG or WebP image`)
  return { buffer: image.data, mime: image.mimeType }
}

const checkSize = (adapter, { width, height }) => {
  if (adapter.sizes && !adapter.sizes.includes(`${width}x${height}`)) throw bad(`size must be one of ${adapter.sizes.join(', ')}`)
}

// Unknown keys and keys the adapter does not support are refused by name.
const checkKeys = (input, adapter, allowed) => {
  for (const key of Object.keys(input)) {
    if (!allowed.includes(key)) throw bad(`Unknown parameter: ${key}`)
    if (key !== 'prompt' && !adapter.paramSpec[key]) throw bad(`${adapter.label} does not support ${key}`)
  }
}

const checkValue = (name, value, rule) => {
  if (rule.type === 'text') return checkText(name, value, rule)
  if (rule.type === 'image') return checkImage(name, value)
  return checkNumber(name, value, rule)
}

/**
 * Checks one request against the adapter's paramSpec.
 * @param {object} input     { prompt, negativePrompt?, width?, height?, steps?, guidance?, seed?, count?, initImage?, strength? }
 * @param {object} adapter   the adapter (paramSpec, sizes, label)
 * @param {object} [options] { defaults: the owner's defaults for this adapter, random: () => seed }
 * @returns the complete parameters for the adapter: only what its spec supports, seed always concrete
 */
const validateParams = (input, adapter, { defaults = {}, random = randomSeed } = {}) => {
  if (!isPlainObject(input)) throw bad('Parameters must be an object')
  checkKeys(input, adapter, ['prompt', ...PARAM_NAMES])
  const prompt = typeof input.prompt === 'string' ? input.prompt.trim() : ''
  if (!prompt) throw bad('prompt must be non-empty text')
  if (prompt.length > MAX_PROMPT) throw bad(`prompt must be at most ${MAX_PROMPT} characters`)

  const spec = adapter.paramSpec
  const out = { prompt }
  for (const [name, rule] of Object.entries(spec)) {
    if (name === 'strength') continue
    const value = input[name] ?? defaults[name]
    if (name === 'initImage') {
      if (value !== undefined && value !== null) out.initImage = checkImage(name, value)
    } else if (rule.random && (value === undefined || value === null || value === -1)) {
      out[name] = random()
    } else {
      out[name] = checkValue(name, value ?? rule.default, rule)
    }
  }
  if (out.count > MAX_COUNT) throw bad(`count must be at most ${MAX_COUNT}`)
  if (spec.strength) {
    if (!out.initImage && input.strength !== undefined) throw bad('strength needs initImage')
    if (out.initImage) out.strength = checkNumber('strength', input.strength ?? defaults.strength ?? spec.strength.default, spec.strength)
  }
  checkSize(adapter, out)
  return out
}

// The owner's per-adapter defaults: any supported parameter except the prompt and the init image.
const validateDefaults = (defaults, adapter) => {
  if (defaults === undefined || defaults === null) return {}
  if (!isPlainObject(defaults)) throw bad('defaults must be an object')
  checkKeys(defaults, adapter, PARAM_NAMES.filter(name => name !== 'initImage'))
  const out = Object.fromEntries(Object.entries(defaults).map(([name, value]) => [name, checkValue(name, value, adapter.paramSpec[name])]))
  const size = { width: adapter.paramSpec.width.default, height: adapter.paramSpec.height.default, ...out }
  checkSize(adapter, size)
  return out
}

module.exports = { validateParams, validateDefaults, MAX_PROMPT, MAX_COUNT, MAX_SEED }
