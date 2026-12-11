// Code-only safety logging: { code, actorId, surface, meta } and nothing else. The code and surface are
// short machine names, the actor a stable id, and meta keeps only allowlisted keys whose values are numbers,
// booleans or one of a short enum; every other key or value is dropped, so free text (a message, a reason a
// user typed) cannot reach the log. The line goes through scrub() before it is written.
const { scrub } = require('../scrub')
const { isStableId, TIERS } = require('./trust-store')
const { FINGERPRINT_KINDS } = require('./fingerprint')

const CODE = /^[a-z][a-z0-9_.-]{0,63}$/
const SURFACE = /^[a-z][a-z0-9_-]{0,31}$/

// key -> 'number' | 'boolean' | [allowed strings]
const DEFAULT_META = {
  count: 'number',
  attempts: 'number',
  durationMs: 'number',
  length: 'number',
  ok: 'boolean',
  dryRun: 'boolean',
  tier: TIERS,
  kind: FINGERPRINT_KINDS
}

const allowed = (rule, value) => {
  if (rule === 'number') return typeof value === 'number' && Number.isFinite(value)
  if (rule === 'boolean') return typeof value === 'boolean'
  return Array.isArray(rule) && rule.includes(value)
}

const createSafetyLog = ({ meta: allowlist = DEFAULT_META, write = (line) => console.log(line) } = {}) => (event = {}) => {
  const { code, actorId, surface, meta = {} } = event
  if (typeof code !== 'string' || !CODE.test(code)) throw new TypeError('safety log code must be a short lower-case name such as "trust.block"')
  const kept = Object.fromEntries(Object.entries(meta && typeof meta === 'object' ? meta : {})
    .filter(([key, value]) => Object.prototype.hasOwnProperty.call(allowlist, key) && allowed(allowlist[key], value)))
  const entry = {
    code,
    ...(actorId !== undefined && { actorId: isStableId(actorId) ? actorId : 'invalid' }),
    ...(typeof surface === 'string' && SURFACE.test(surface) && { surface }),
    meta: kept
  }
  const parts = [
    `code=${entry.code}`,
    ...(entry.actorId ? [`actor=${entry.actorId}`] : []),
    ...(entry.surface ? [`surface=${entry.surface}`] : []),
    ...Object.entries(kept).map(([k, v]) => `${k}=${v}`)
  ]
  write(scrub(`🛡️ safety ${parts.join(' ')}`))
  return entry
}

const safetyLog = createSafetyLog()

module.exports = { createSafetyLog, safetyLog, DEFAULT_META }
