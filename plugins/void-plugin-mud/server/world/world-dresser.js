// The AI step of batch generation: the model names and describes the rooms of a procedural map and may
// add a few new items and NPCs. Its reply is untrusted text: it is parsed as JSON (fenced-json, through
// ctx.lib.parseJsonFromModel), checked against a strict schema (no unknown keys, typed and bounded
// fields, room references to this map only) and only then copied field by field into plain objects.
// Nothing from the reply is ever evaluated, and it never overwrites a library entry: a clashing id gets
// a numbered suffix.
const { HttpError } = require('../lib/json-store')
const { own } = require('./world-model')
const { LIMITS: TEXT_LIMITS } = require('./world-validator')

// Text limits match the world validator's; at most `entries` new items and NPCs per reply
const LIMITS = Object.freeze({ ...TEXT_LIMITS, entries: 10, attacks: 4, loot: 4 })

const SAFE_ID = /^[a-z0-9_]{1,60}$/
const DICE = /^\d{1,2}d\d{1,3}([+-]\d{1,3})?$/
const ITEM_EFFECTS = ['heal', 'light']
const MAX_VIOLATIONS_SHOWN = 6

const SCHEMA = {
  rooms: { id: 'room', name: 'name', description: 'description' },
  items: { id: 'id', name: 'name', type: 'type', description: 'description', room: 'room', effect: 'effect?', healing: 'healing?' },
  npcs: {
    id: 'id', name: 'name', description: 'description', room: 'room',
    hp: 'hp', ac: 'ac', damage: 'damage', attacks: 'attacks', xp: 'xp', loot: 'loot?'
  }
}

const isInt = (value, min, max) => Number.isInteger(value) && value >= min && value <= max
const isText = (value, max) => typeof value === 'string' && value.trim().length > 0 && value.length <= max

// One field check per schema type; each returns an error message or null
const FIELD_CHECKS = {
  room: (value, ctx) => (typeof value === 'string' && ctx.roomIds.includes(value) ? null : `${String(value).slice(0, 20)} is not a room`),
  id: (value) => (typeof value === 'string' && SAFE_ID.test(value) ? null : 'must be lowercase letters, digits and _ (at most 60)'),
  name: (value) => (isText(value, LIMITS.name) ? null : typeof value === 'string' && value.trim() ? 'is too long' : 'must be text'),
  description: (value) => (isText(value, LIMITS.description) ? null : typeof value === 'string' && value.trim() ? 'is too long' : 'must be text'),
  type: (value) => (isText(value, 30) ? null : 'must be short text'),
  effect: (value) => (ITEM_EFFECTS.includes(value) ? null : `must be one of ${ITEM_EFFECTS.join(', ')}`),
  healing: (value) => (isInt(value, 1, 50) ? null : 'must be an integer from 1 to 50'),
  hp: (value) => (isInt(value, 1, 200) ? null : 'must be an integer from 1 to 200'),
  ac: (value) => (isInt(value, 5, 25) ? null : 'must be an integer from 5 to 25'),
  xp: (value) => (isInt(value, 0, 1000) ? null : 'must be an integer from 0 to 1000'),
  damage: (value) => (typeof value === 'string' && DICE.test(value) ? null : 'must be dice like 1d6 or 2d4+1'),
  attacks: (value) => (Array.isArray(value) && value.length >= 1 && value.length <= LIMITS.attacks && value.every(a => isText(a, 40))
    ? null
    : `must be 1-${LIMITS.attacks} short attack names`),
  loot: (value) => (Array.isArray(value) && value.length <= LIMITS.loot && value.every(id => typeof id === 'string' && SAFE_ID.test(id))
    ? null
    : `must be a list of at most ${LIMITS.loot} item ids`)
}

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

const checkEntry = (entry, path, fields, ctx, violations) => {
  if (!isPlainObject(entry)) return violations.push(`${path} must be an object`)
  for (const key of Object.keys(entry)) {
    if (!Object.hasOwn(fields, key)) violations.push(`${path}: unknown key ${key}`)
  }
  for (const [key, spec] of Object.entries(fields)) {
    const optional = spec.endsWith('?')
    if (!Object.hasOwn(entry, key)) {
      if (!optional) violations.push(`${path}.${key} is required`)
      continue
    }
    const problem = FIELD_CHECKS[optional ? spec.slice(0, -1) : spec](entry[key], ctx)
    if (problem) violations.push(`${path}.${key}${spec === 'room' ? ':' : ''} ${problem}`)
  }
}

/**
 * @param {{ ok: boolean, value?: unknown }} parsed - parseJsonFromModel(reply)
 * @param {{ roomIds: string[] }} ctx - the rooms of the map being dressed
 * @returns {{ rooms: object[], items: object[], npcs: object[] }} only schema-checked copies
 */
const parseDressing = (parsed, { roomIds }) => {
  if (!parsed?.ok || !isPlainObject(parsed.value)) throw new HttpError(502, 'AI world reply was not a JSON object')
  const reply = parsed.value
  const violations = []
  for (const key of Object.keys(reply)) {
    if (!Object.hasOwn(SCHEMA, key)) violations.push(`unknown key ${key}`)
  }
  const ctx = { roomIds }
  const lists = {}
  for (const [key, fields] of Object.entries(SCHEMA)) {
    const list = Object.hasOwn(reply, key) ? reply[key] : []
    if (!Array.isArray(list)) {
      violations.push(`${key} must be a list`)
      continue
    }
    if (list.length > (key === 'rooms' ? roomIds.length : LIMITS.entries)) {
      violations.push(`${key}: at most ${key === 'rooms' ? roomIds.length : LIMITS.entries} entries`)
      continue
    }
    const seen = new Set()
    list.forEach((entry, i) => {
      checkEntry(entry, `${key}[${i}]`, fields, ctx, violations)
      const id = isPlainObject(entry) ? entry.id : undefined
      if (typeof id === 'string' && seen.has(id)) violations.push(`${key}[${i}].id: duplicate ${id}`)
      seen.add(id)
    })
    lists[key] = list
  }
  if (violations.length) {
    const more = violations.length > MAX_VIOLATIONS_SHOWN ? ` (+${violations.length - MAX_VIOLATIONS_SHOWN} more)` : ''
    throw new HttpError(502, `AI world reply failed the schema: ${violations.slice(0, MAX_VIOLATIONS_SHOWN).join('; ')}${more}`)
  }
  // Copies of exactly the schema's keys
  const pick = (entry, fields) => Object.fromEntries(Object.keys(fields).filter(key => Object.hasOwn(entry, key)).map(key => [key, structuredClone(entry[key])]))
  return Object.fromEntries(Object.entries(SCHEMA).map(([key, fields]) => [key, lists[key].map(entry => pick(entry, fields))]))
}

const uniqueId = (base, taken) => {
  let id = base
  for (let n = 1; taken.has(id); n++) id = `${base}_${n}`
  taken.add(id)
  return id
}

/**
 * Copies `map` with the dressing applied. New items and NPCs get ids free in the library (and in the
 * dressing); NPC loot follows renamed items.
 * @returns {{ map: object, assets: { items: object, encounters: object, clues: object } }} the staged world
 */
const applyDressing = ({ map, library, dressing, theme }) => {
  const staged = structuredClone(map)
  const areas = staged.level.areas
  for (const { id, name, description } of dressing.rooms) Object.assign(areas[id], { name, description })

  const place = (roomId, kind, entry) => {
    const metadata = areas[roomId].metadata = areas[roomId].metadata || {}
    metadata[kind] = [...(Array.isArray(metadata[kind]) ? metadata[kind] : []), entry]
  }

  const itemIds = new Set(Object.keys(library.items || {}))
  const renamed = {}
  const items = {}
  for (const { room, id: wanted, ...fields } of dressing.items) {
    const id = renamed[wanted] = uniqueId(wanted, itemIds)
    items[id] = { id, ...fields, theme, source: 'generated' }
    place(room, 'items', { id, taken: false })
  }

  const npcIds = new Set(Object.keys(library.encounters || {}))
  const encounters = {}
  for (const { room, id: wanted, loot, ...fields } of dressing.npcs) {
    const id = uniqueId(wanted, npcIds)
    encounters[id] = {
      id,
      type: 'monster',
      ...fields,
      loot: { items: (loot || []).map(itemId => (own(renamed, itemId) ? renamed[itemId] : itemId)) },
      theme,
      source: 'generated'
    }
    place(room, 'encounters', { id, defeated: false })
  }

  return { map: staged, assets: { items, encounters, clues: {} } }
}

// Variables for the mudWorldDress prompt: the rooms to dress and a few library ids for loot
const dressingVars = ({ theme, map, library }) => ({
  theme: theme.name || theme.id,
  themeDescription: theme.description || '',
  atmosphere: theme.atmospherePrompt || '',
  rooms: JSON.stringify(Object.entries(map.level.areas).map(([id, area]) => ({
    id,
    type: area.type,
    name: area.name || area.locationName || null,
    exits: Object.keys(map.level.navigation?.[id] || {}).filter(dir => dir !== 'secret')
  }))),
  libraryItems: Object.keys(library.items || {}).slice(0, 30).join(', '),
  maxEntries: LIMITS.entries,
  nameLimit: LIMITS.name,
  descriptionLimit: LIMITS.description
})

module.exports = { parseDressing, applyDressing, dressingVars, LIMITS }
