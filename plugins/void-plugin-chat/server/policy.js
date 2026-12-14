// Who may take part in peer chat, the text rules, and the per-peer rate limit. Pure: no ctx, no files, so the
// server entry, the routes and the tests share one definition.

const INBOUND = ['verified', 'allowlist']
const LIMITS = Object.freeze({
  maxChars: { min: 100, max: 8000, fallback: 2000 },
  perHour: { min: 1, max: 200, fallback: 30 },
  perMinute: 6,
  maxMessages: 2000,
  maxConversations: 200
})
const DEFAULTS = Object.freeze({ version: 1, enabled: false, inbound: 'verified', maxChars: 2000, perHour: 30, peers: {} })

// Ids the sender makes for its messages: m-<base36 time>-<12 hex>
const MESSAGE_ID = /^m-[a-z0-9]{6,12}-[a-f0-9]{12}$/
const SERVER_ID = /^[A-Za-z0-9_-]{1,80}$/
const MEMORY_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/

const isMessageId = (id) => typeof id === 'string' && MESSAGE_ID.test(id)
const isServerId = (id) => typeof id === 'string' && SERVER_ID.test(id)
const isMemoryId = (id) => typeof id === 'string' && MEMORY_ID.test(id)

const inRange = (value, { min, max }) => Number.isInteger(value) && value >= min && value <= max

// Saved settings with every field present and valid (an older or hand-edited file falls back per field)
function normalizeSettings (raw) {
  const s = raw && typeof raw === 'object' ? raw : {}
  const peers = {}
  for (const [serverId, entry] of Object.entries(s.peers && typeof s.peers === 'object' ? s.peers : {})) {
    if (!isServerId(serverId) || !entry || typeof entry !== 'object') continue
    const allow = entry.allow && typeof entry.allow.publicKey === 'string' ? { publicKey: entry.allow.publicKey, at: String(entry.allow.at || '') } : null
    const block = entry.block ? { at: String(entry.block.at || '') } : null
    if (allow || block) peers[serverId] = { ...(allow && { allow }), ...(block && { block }) }
  }
  return {
    version: 1,
    enabled: s.enabled === true,
    inbound: INBOUND.includes(s.inbound) ? s.inbound : DEFAULTS.inbound,
    maxChars: inRange(s.maxChars, LIMITS.maxChars) ? s.maxChars : LIMITS.maxChars.fallback,
    perHour: inRange(s.perHour, LIMITS.perHour) ? s.perHour : LIMITS.perHour.fallback,
    peers
  }
}

/**
 * The owner's changes to the settings, checked: { enabled?, inbound?, maxChars?, perHour? }. Returns the
 * changed keys and the next settings, or { error } for a bad value or an unknown key.
 */
function applySettingsPatch (current, patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return { error: 'Send the settings to change as an object' }
  const unknown = Object.keys(patch).filter(k => !['enabled', 'inbound', 'maxChars', 'perHour'].includes(k))
  if (unknown.length) return { error: `Unknown settings: ${unknown.join(', ')}` }
  if ('enabled' in patch && typeof patch.enabled !== 'boolean') return { error: 'enabled must be true or false' }
  if ('inbound' in patch && !INBOUND.includes(patch.inbound)) return { error: `inbound must be one of ${INBOUND.join(', ')}` }
  for (const key of ['maxChars', 'perHour']) {
    if (key in patch && !inRange(patch[key], LIMITS[key])) return { error: `${key} must be a whole number from ${LIMITS[key].min} to ${LIMITS[key].max}` }
  }
  const changed = Object.keys(patch).filter(k => patch[k] !== current[k])
  return { changed, settings: { ...current, ...patch } }
}

/**
 * Whether `peer` (the capability's view: serverId, verified, publicKey) may take part: send to this server and
 * be written to. { allowed, reason, explicit } with reason one of off, blocked, key-changed, not-verified,
 * not-allowed. An explicit allow holds only for the key the peer had when the owner allowed it.
 */
function decide (settings, peer) {
  const entry = settings.peers[peer.serverId] || {}
  const explicit = Boolean(entry.allow && entry.allow.publicKey === peer.publicKey)
  const verdict = (allowed, reason) => ({ allowed, reason, explicit })
  if (!settings.enabled) return verdict(false, 'off')
  if (entry.block) return verdict(false, 'blocked')
  if (explicit) return verdict(true, 'allowed')
  if (settings.inbound === 'verified' && peer.verified) return verdict(true, 'verified')
  if (entry.allow) return verdict(false, 'key-changed')
  return verdict(false, settings.inbound === 'verified' ? 'not-verified' : 'not-allowed')
}

/**
 * Text as it is kept and shown: Unicode NFC, line breaks as \n, no control characters (other than newline and
 * tab), no bidirectional overrides or invisible format characters (the zero-width joiner of emoji sequences
 * stays), at most two blank lines in a row, trimmed.
 */
const CONTROL = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/g // eslint-disable-line no-control-regex
const BIDI = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g
const INVISIBLE = /[\u00AD\u180E\u200B\u200C\u2060-\u2064\uFEFF]|[\u{E0000}-\u{E007F}]/gu
const cleanText = (raw) => (typeof raw === 'string'
  ? raw.normalize('NFC').replace(/\r\n?/g, '\n').replace(CONTROL, '').replace(BIDI, '').replace(INVISIBLE, '').replace(/\n{4,}/g, '\n\n\n').trim()
  : '')

/**
 * Messages per peer: at most LIMITS.perMinute a minute and `perHour` an hour, counted when taken. In memory:
 * a restart starts the count again.
 */
function createRateLimiter ({ now = Date.now } = {}) {
  const seen = new Map() // serverId -> timestamps within the last hour
  const take = (serverId, perHour) => {
    const t = now()
    const recent = (seen.get(serverId) || []).filter(at => t - at < 3_600_000)
    const lastMinute = recent.filter(at => t - at < 60_000).length
    if (recent.length >= perHour || lastMinute >= LIMITS.perMinute) {
      seen.set(serverId, recent)
      return false
    }
    recent.push(t)
    seen.set(serverId, recent)
    return true
  }
  return { take }
}

// A message's length as the page counts it: characters (code points), so an emoji counts once. At the 8000
// maximum the UTF-8 text stays under the federation capability's 32 KiB payload limit.
const charCount = (text) => [...text].length

module.exports = { INBOUND, LIMITS, charCount, normalizeSettings, applySettingsPatch, decide, cleanText, createRateLimiter, isMessageId, isServerId, isMemoryId }
