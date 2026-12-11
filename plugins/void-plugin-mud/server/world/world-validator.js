// Structural rules for a whole world (a map and the library assets its rooms use). The game validator
// (engine/validator.js) checks generated turns; this one checks the world those turns are played in.
// Every issue is { code, severity, message, pointer }, where pointer names the offending entity:
//   { kind: 'map' | 'room' | 'exit' | 'item' | 'encounter', id?, room?, direction?, to?, ... }
const { WALKABLE, OPPOSITE, own, roomIds, roomOf, exitsOf, startOf, placed } = require('./world-model')
const { analyzeProgression } = require('./progression')

const RULES = Object.freeze({
  'start-missing': { severity: 'error', title: 'Start room missing' },
  'exit-missing-room': { severity: 'error', title: 'Exits to missing rooms' },
  'exit-unknown-room': { severity: 'error', title: 'Exits listed for missing rooms' },
  'room-unreachable': { severity: 'error', title: 'Rooms unreachable from the start' },
  'duplicate-id': { severity: 'error', title: 'Duplicate ids' },
  'item-unknown': { severity: 'error', title: 'Rooms holding unknown items' },
  'encounter-unknown': { severity: 'error', title: 'Rooms holding unknown NPCs' },
  'clue-unknown-room': { severity: 'error', title: 'Clues revealing missing rooms' },
  'requirement-missing': { severity: 'error', title: 'Requirements nothing in the world meets' },
  'requirement-behind-gate': { severity: 'error', title: 'Requirements only met behind their own gate' },
  'goal-unreachable': { severity: 'error', title: 'No reachable goal' },
  'softlock-room': { severity: 'error', title: 'Softlock rooms' },
  'room-beyond-goal': { severity: 'warning', title: 'Rooms only reachable past a goal' },
  'exit-one-way': { severity: 'warning', title: 'One-way exits' },
  'exit-direction-mismatch': { severity: 'warning', title: 'Exit directions that do not mirror' },
  'exit-not-walkable': { severity: 'warning', title: 'Exits players cannot walk' },
  'npc-unknown-ref': { severity: 'warning', title: 'NPCs dropping or summoning unknown entries' },
  'npc-text-unknown-room': { severity: 'warning', title: 'NPC text naming missing rooms' },
  'text-empty': { severity: 'warning', title: 'Empty text' },
  'text-too-long': { severity: 'warning', title: 'Over-long text' },
  'goal-missing': { severity: 'warning', title: 'No goal room' }
})

const LIMITS = Object.freeze({ name: 80, description: 1200 })
const ASSET_KINDS = { items: 'item', encounters: 'encounter', clues: 'clue' }
const ROOM_REF = /\bR\d+\b/g
const NPC_TEXT_FIELDS = ['introNarration', 'defeatDescription', 'warningMessages', 'dialogue']

const unique = (list) => [...new Set(list)]

const textIssues = (pointer, entity) => ['name', 'description'].flatMap(field => {
  const value = entity?.[field]
  if (typeof value !== 'string' || !value.trim()) return [['text-empty', `${pointer.kind} ${pointer.id} has no ${field}`, { ...pointer, field }]]
  if (value.length > LIMITS[field]) return [['text-too-long', `${pointer.kind} ${pointer.id} ${field} is ${value.length} characters (limit ${LIMITS[field]})`, { ...pointer, field }]]
  return []
})

// Loot may be { items, currency } (what the engine reads) or a plain list of item ids
const lootItemIds = (loot) => {
  if (Array.isArray(loot)) return loot
  return [...(Array.isArray(loot?.items) ? loot.items : []), ...(typeof loot?.currency?.id === 'string' ? [loot.currency.id] : [])]
}

const npcText = (encounter) => NPC_TEXT_FIELDS
  .flatMap(field => (Array.isArray(encounter[field]) ? encounter[field] : [encounter[field]]))
  .filter(text => typeof text === 'string')
  .join('\n')

/**
 * @param {{ map: object, assets: { items?: object, encounters?: object, clues?: object } }} world
 * @returns {{ passed: boolean, counts: { error: number, warning: number }, issues: object[],
 *   groups: { code: string, severity: string, title: string, count: number }[], analysis: object }}
 */
const validateWorld = (world) => {
  const { map } = world
  const assets = world.assets || {}
  const items = assets.items || {}
  const encounters = assets.encounters || {}
  const ids = roomIds(map)
  const mapPointer = { kind: 'map', id: map?.id || null }
  const found = []
  const add = (code, message, pointer) => found.push({ code, severity: RULES[code].severity, message, pointer })

  // ---- start, exits and structure ----
  const start = startOf(map)
  if (!start) add('start-missing', `Start room ${map?.metadata?.startArea || '(none)'} is not a room of this map`, mapPointer)

  for (const id of Object.keys(map?.level?.navigation || {})) {
    if (!roomOf(map, id)) add('exit-unknown-room', `Exits are listed for ${id}, which is not a room`, { kind: 'room', id })
  }

  for (const id of ids) {
    for (const { direction, to } of exitsOf(map, id)) {
      const pointer = { kind: 'exit', room: id, direction, to }
      if (!roomOf(map, to)) {
        add('exit-missing-room', `Exit ${id} ${direction} leads to ${to}, which does not exist`, pointer)
        continue
      }
      if (direction !== 'secret' && !WALKABLE.includes(direction)) {
        add('exit-not-walkable', `Exit ${id} ${direction} → ${to} uses a direction players cannot walk`, pointer)
      }
      const back = exitsOf(map, to).filter(exit => exit.to === id)
      if (!back.length) {
        add('exit-one-way', `Exit ${id} ${direction} → ${to} has no way back from ${to}`, pointer)
        continue
      }
      const paired = back.map(exit => exit.direction).filter(dir => Object.hasOwn(OPPOSITE, dir))
      if (Object.hasOwn(OPPOSITE, direction) && paired.length && !paired.includes(OPPOSITE[direction])) {
        add('exit-direction-mismatch', `Exit ${id} ${direction} → ${to}: ${to} leads back ${paired.join('/')}, expected ${OPPOSITE[direction]}`, pointer)
      }
    }
  }

  const analysis = analyzeProgression({ map, assets })
  if (start) {
    for (const id of analysis.structural.unreachable) add('room-unreachable', `Room ${id} cannot be reached from the start (${start})`, { kind: 'room', id })
  }

  // ---- ids ----
  const seenRooms = new Map()
  for (const id of ids) {
    const declared = typeof roomOf(map, id).id === 'string' ? roomOf(map, id).id : id
    if (seenRooms.has(declared)) add('duplicate-id', `Room ${id} has id ${declared}, already used by ${seenRooms.get(declared)}`, { kind: 'room', id })
    else seenRooms.set(declared, id)
  }
  for (const [kind, singular] of Object.entries(ASSET_KINDS)) {
    const seen = new Map()
    for (const [key, entry] of Object.entries(assets[kind] || {})) {
      const declared = typeof entry?.id === 'string' ? entry.id : key
      if (seen.has(declared)) add('duplicate-id', `${singular} ${key} has id ${declared}, already used by ${seen.get(declared)}`, { kind: singular, id: key })
      else seen.set(declared, key)
    }
  }

  // ---- references ----
  const usedItems = []
  const usedEncounters = []
  for (const id of ids) {
    const room = roomOf(map, id)
    for (const item of placed(room, 'items')) {
      if (own(items, item.id)) usedItems.push(item.id)
      else add('item-unknown', `Room ${id} holds item ${item.id}, which is not in the library`, { kind: 'room', id, item: item.id })
    }
    for (const enc of placed(room, 'encounters')) {
      if (own(encounters, enc.id)) usedEncounters.push(enc.id)
      else add('encounter-unknown', `Room ${id} holds NPC ${enc.id}, which is not in the library`, { kind: 'room', id, encounter: enc.id })
    }
    for (const clue of placed(room, 'clues')) {
      if (typeof clue.secretAreaId === 'string' && !roomOf(map, clue.secretAreaId)) {
        add('clue-unknown-room', `Clue ${clue.id} in ${id} reveals ${clue.secretAreaId}, which is not a room`, { kind: 'room', id, clue: clue.id, room: clue.secretAreaId })
      }
    }
  }

  for (const id of unique(usedEncounters)) {
    const npc = own(encounters, id)
    const pointer = { kind: 'encounter', id }
    for (const itemId of unique(lootItemIds(npc.loot))) {
      if (typeof itemId === 'string' && !own(items, itemId)) add('npc-unknown-ref', `NPC ${id} drops item ${itemId}, which is not in the library`, { ...pointer, item: itemId })
    }
    if (typeof npc.minionId === 'string' && !own(encounters, npc.minionId)) {
      add('npc-unknown-ref', `NPC ${id} summons ${npc.minionId}, which is not in the library`, { ...pointer, encounter: npc.minionId })
    }
    for (const ref of unique(npcText(npc).match(ROOM_REF) || [])) {
      if (!roomOf(map, ref)) add('npc-text-unknown-room', `NPC ${id} mentions room ${ref}, which is not in this map`, { ...pointer, room: ref })
    }
  }

  // ---- text ----
  const texts = [
    ...ids.flatMap(id => textIssues({ kind: 'room', id }, roomOf(map, id))),
    ...unique(usedItems).flatMap(id => textIssues({ kind: 'item', id }, own(items, id))),
    ...unique(usedEncounters).flatMap(id => textIssues({ kind: 'encounter', id }, own(encounters, id)))
  ]
  for (const [code, message, pointer] of texts) add(code, message, pointer)

  // ---- progression (play reachability) ----
  for (const { room, encounter, sources } of analysis.deadEndRequirements) {
    const pointer = { kind: 'room', id: room, encounter }
    if (sources.length) add('requirement-behind-gate', `${encounter} in ${room} needs light; the only light is in ${sources.join(', ')}, behind it`, pointer)
    else add('requirement-missing', `${encounter} in ${room} needs light, and no room holds a light source`, pointer)
  }
  if (!analysis.goals.length) add('goal-missing', 'No exit or boss room: a game on this map cannot be won', mapPointer)
  else if (start && !analysis.goalReachable) add('goal-unreachable', `No goal room (${analysis.goals.join(', ')}) can be finished from the start`, mapPointer)
  for (const id of analysis.beyondGoal) add('room-beyond-goal', `Room ${id} can only be reached past a goal room, where the game already ends`, { kind: 'room', id })
  for (const id of analysis.softlockRooms) add('softlock-room', `Room ${id} can be entered but no goal can be reached from it`, { kind: 'room', id })

  const issues = [...found.filter(i => i.severity === 'error'), ...found.filter(i => i.severity !== 'error')]
  const counts = { error: issues.filter(i => i.severity === 'error').length, warning: issues.filter(i => i.severity === 'warning').length }
  const groups = [...new Set(issues.map(i => i.code))]
    .map(code => ({ code, severity: RULES[code].severity, title: RULES[code].title, count: issues.filter(i => i.code === code).length }))
  return { passed: counts.error === 0, counts, issues, groups, analysis }
}

module.exports = { validateWorld, RULES, LIMITS }
