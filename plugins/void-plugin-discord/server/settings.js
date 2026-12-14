// Plugin settings (data/void-plugin-discord/settings.json). Everything defaults to seeing and saying
// nothing: disabled, dry run, no guild, an empty channel allowlist, no unprompted messages, no stored text.
// The bot token is never part of the settings: it lives in the secrets store.
const SNOWFLAKE = /^\d{17,20}$/
const TEMPLATE_ID = /^[A-Za-z0-9_-]{1,80}$/
const NAME = /^[\p{L}\p{N}][\p{L}\p{N} _.-]{0,31}$/u
const MAX_CHANNELS = 50

const DEFAULT_SETTINGS = Object.freeze({
  enabled: false,
  dryRun: true,
  guildId: '',
  channels: [],
  name: '',
  templateId: 'discord-presence',
  storeText: false,
  // Announce live-code sessions (the livecode plugin's session-opened event, over the plugin bus) in one
  // allowlisted channel
  announce: Object.freeze({ livecode: false, channelId: '' }),
  unprompted: Object.freeze({ enabled: false, baseProbability: 0.05, decay: 0.5, cooldownMinutes: 360, quietMinutes: 30 }),
  rateLimits: Object.freeze({
    channel: Object.freeze({ capacity: 5, refillPerMinute: 0.5 }),
    global: Object.freeze({ capacity: 20, refillPerMinute: 2 })
  })
})

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const isBool = (v) => typeof v === 'boolean'
const inRange = (min, max, { integer = false } = {}) => (v) =>
  typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max && (!integer || Number.isInteger(v))

const UNPROMPTED_RULES = {
  enabled: [isBool, 'unprompted.enabled must be true or false'],
  baseProbability: [inRange(0, 0.5), 'unprompted.baseProbability must be between 0 and 0.5'],
  decay: [inRange(0, 1), 'unprompted.decay must be between 0 and 1'],
  cooldownMinutes: [inRange(10, 10080, { integer: true }), 'unprompted.cooldownMinutes must be a whole number from 10 to 10080'],
  quietMinutes: [inRange(1, 1440, { integer: true }), 'unprompted.quietMinutes must be a whole number from 1 to 1440']
}

const ANNOUNCE_RULES = {
  livecode: [isBool, 'announce.livecode must be true or false'],
  channelId: [(v) => v === '' || (typeof v === 'string' && SNOWFLAKE.test(v)), 'announce.channelId must be a Discord channel id (17-20 digits) or empty']
}

const BUCKET_RULES = {
  capacity: [inRange(1, 100, { integer: true }), 'capacity must be a whole number from 1 to 100'],
  refillPerMinute: [inRange(0.01, 60), 'refillPerMinute must be between 0.01 and 60']
}

const isChannelList = (v) => Array.isArray(v) && v.length <= MAX_CHANNELS && v.every(id => typeof id === 'string' && SNOWFLAKE.test(id))

const TOP_RULES = {
  enabled: [isBool, 'enabled must be true or false'],
  dryRun: [isBool, 'dryRun must be true or false'],
  guildId: [(v) => v === '' || (typeof v === 'string' && SNOWFLAKE.test(v)), 'guildId must be a Discord id (17-20 digits) or empty'],
  channels: [isChannelList, `channels must be a list of at most ${MAX_CHANNELS} Discord channel ids (17-20 digits)`],
  name: [(v) => v === '' || (typeof v === 'string' && NAME.test(v)), 'name must be empty or 1-32 letters, digits, spaces, _ . or -'],
  templateId: [(v) => typeof v === 'string' && TEMPLATE_ID.test(v), 'templateId must be a template id'],
  storeText: [isBool, 'storeText must be true or false']
}

// A validated, merged copy of one nested group: { value } or { error }.
const patchGroup = (current, patch, rules, prefix = '') => {
  if (!isPlainObject(patch)) return { error: `${prefix || 'value'} must be an object` }
  const next = { ...current }
  for (const [key, value] of Object.entries(patch)) {
    if (!Object.hasOwn(rules, key)) return { error: `unknown setting ${prefix}${key}` }
    const [valid, message] = rules[key]
    if (!valid(value)) return { error: prefix && !message.startsWith(prefix) ? `${prefix}${message}` : message }
    next[key] = value
  }
  return { value: next }
}

const patchRateLimits = (current, patch) => {
  if (!isPlainObject(patch)) return { error: 'rateLimits must be an object' }
  const next = { ...current }
  for (const [key, value] of Object.entries(patch)) {
    if (!['channel', 'global'].includes(key)) return { error: `unknown setting rateLimits.${key}` }
    const result = patchGroup(current[key], value, BUCKET_RULES, `rateLimits.${key}.`)
    if (result.error) return result
    next[key] = result.value
  }
  return { value: next }
}

/** { value, changed } with the patch applied, or { error } naming the first bad key. */
const applyPatch = (current, patch) => {
  if (!isPlainObject(patch)) return { error: 'settings must be an object' }
  const next = { ...current }
  for (const [key, value] of Object.entries(patch)) {
    if (key === 'unprompted') {
      const result = patchGroup(current.unprompted, value, UNPROMPTED_RULES, 'unprompted.')
      if (result.error) return { error: result.error }
      next.unprompted = result.value
    } else if (key === 'announce') {
      const result = patchGroup(current.announce, value, ANNOUNCE_RULES, 'announce.')
      if (result.error) return { error: result.error }
      next.announce = result.value
    } else if (key === 'rateLimits') {
      const result = patchRateLimits(current.rateLimits, value)
      if (result.error) return { error: result.error }
      next.rateLimits = result.value
    } else if (Object.hasOwn(TOP_RULES, key)) {
      const [valid, message] = TOP_RULES[key]
      if (!valid(value)) return { error: message }
      next[key] = key === 'channels' ? [...new Set(value)] : value
    } else {
      return { error: `unknown setting ${key}` }
    }
  }
  const changed = Object.keys(next).filter(k => JSON.stringify(next[k]) !== JSON.stringify(current[k]))
  return { value: next, changed }
}

// Stored settings with every bad or unknown value replaced by its default (a hand-edited file never
// widens what the bot sees).
const normalizeSettings = (raw) => {
  const stored = isPlainObject(raw) ? raw : {}
  const keep = (rules, source, defaults) => Object.fromEntries(Object.entries(defaults).map(([key, fallback]) =>
    [key, Object.hasOwn(source, key) && rules[key][0](source[key]) ? source[key] : fallback]))
  const top = keep(TOP_RULES, stored, Object.fromEntries(Object.keys(TOP_RULES).map(k => [k, DEFAULT_SETTINGS[k]])))
  if (Array.isArray(stored.channels)) {
    top.channels = [...new Set(stored.channels.filter(id => typeof id === 'string' && SNOWFLAKE.test(id)))].slice(0, MAX_CHANNELS)
  }
  const unprompted = keep(UNPROMPTED_RULES, isPlainObject(stored.unprompted) ? stored.unprompted : {}, DEFAULT_SETTINGS.unprompted)
  const announce = keep(ANNOUNCE_RULES, isPlainObject(stored.announce) ? stored.announce : {}, DEFAULT_SETTINGS.announce)
  const limits = isPlainObject(stored.rateLimits) ? stored.rateLimits : {}
  const rateLimits = Object.fromEntries(['channel', 'global'].map(k =>
    [k, keep(BUCKET_RULES, isPlainObject(limits[k]) ? limits[k] : {}, DEFAULT_SETTINGS.rateLimits[k])]))
  return { ...top, announce, unprompted, rateLimits }
}

/** True only for a message in the configured guild and one of the allowlisted channels (never a DM). */
const isAllowlisted = (settings, { guildId, channelId }) =>
  Boolean(settings.guildId) && guildId === settings.guildId &&
  typeof channelId === 'string' && settings.channels.includes(channelId)

module.exports = { DEFAULT_SETTINGS, SNOWFLAKE, normalizeSettings, applyPatch, isAllowlisted }
