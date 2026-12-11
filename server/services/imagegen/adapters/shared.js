// Settings every adapter shares: enabled, a per-generation timeout and the owner's default parameters.
const { HttpError } = require('../../../lib/http-error')
const { validateDefaults } = require('../params')

const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000
const MIN_TIMEOUT_MS = 10 * 1000
const MAX_TIMEOUT_MS = 30 * 60 * 1000
const MAX_TEXT = 200

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

// { enabled, timeoutMs, defaults } from raw settings, refusing keys outside COMMON + extraKeys.
const baseConfig = (raw, adapter, extraKeys) => {
  const input = raw ?? {}
  if (!isPlainObject(input)) throw new HttpError(400, `${adapter.label} settings must be an object`)
  const unknown = Object.keys(input).filter(key => !['enabled', 'timeoutMs', 'defaults', ...extraKeys].includes(key))
  if (unknown.length) throw new HttpError(400, `Unknown setting for ${adapter.label}: ${unknown.join(', ')}`)
  if (input.enabled !== undefined && typeof input.enabled !== 'boolean') throw new HttpError(400, 'enabled must be true or false')
  const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS
  if (!Number.isInteger(timeoutMs) || timeoutMs < MIN_TIMEOUT_MS || timeoutMs > MAX_TIMEOUT_MS) {
    throw new HttpError(400, `timeoutMs must be a whole number from ${MIN_TIMEOUT_MS} to ${MAX_TIMEOUT_MS}`)
  }
  const defaults = validateDefaults(input.defaults, adapter)
  return { input, enabled: input.enabled === true, timeoutMs, defaults }
}

// Optional short text (a model or checkpoint name): '' when absent.
const optionalText = (value, name, pattern) => {
  if (value === undefined || value === null || value === '') return ''
  if (typeof value !== 'string' || value.length > MAX_TEXT || (pattern && !pattern.test(value))) {
    throw new HttpError(400, `${name} must be text of at most ${MAX_TEXT} characters`)
  }
  return value.trim()
}

module.exports = { baseConfig, optionalText, isPlainObject }
