// Shared reading of a "world": a library map plus the library assets its rooms use.
//   { map: { metadata: { startArea }, level: { areas, navigation } }, assets: { items, encounters, clues } }
// Assets are keyed by id, as the engine reads them. Every lookup goes through Object.hasOwn because ids
// come from files and model output.
const { resolveStartArea } = require('../services/game-repository')

// Directions the engine's action parser understands; other navigation keys (up, down, secret) exist in
// maps but a player can never walk them
const WALKABLE = ['north', 'south', 'east', 'west']
const OPPOSITE = { north: 'south', south: 'north', east: 'west', west: 'east', up: 'down', down: 'up' }
// Library kinds a world's rooms place
const ASSET_KINDS = ['items', 'encounters', 'clues']

const own = (obj, key) => (obj && typeof obj === 'object' && Object.hasOwn(obj, key) ? obj[key] : undefined)
const areasOf = (map) => map?.level?.areas || {}
const roomIds = (map) => Object.keys(areasOf(map))
const roomOf = (map, id) => own(areasOf(map), id)

// Every exit of a room as { direction, to }; `secret` holds a list of targets
const exitsOf = (map, roomId) => Object.entries(own(map?.level?.navigation, roomId) || {})
  .flatMap(([direction, target]) => (Array.isArray(target) ? target : [target])
    .filter(to => typeof to === 'string' && to)
    .map(to => ({ direction, to })))

const walkableExits = (map, roomId) => exitsOf(map, roomId)
  .filter(exit => WALKABLE.includes(exit.direction) && roomOf(map, exit.to))

// Start room id, or null when the map names none that exists
const startOf = (map) => {
  const id = resolveStartArea(map)
  return typeof id === 'string' && roomOf(map, id) ? id : null
}

const placed = (room, kind) => (Array.isArray(room?.metadata?.[kind]) ? room.metadata[kind] : [])
  .filter(entry => entry && typeof entry.id === 'string')

// Rooms that end the game when reached: exits, and boss rooms once their boss is down
const goalRoomIds = (map) => roomIds(map).filter(id => ['exit', 'boss'].includes(roomOf(map, id).type))

// Items that let the hero damage a light-vulnerable encounter: using one lights it (see the engine's combat
// rules). Light weapons would need equipping, and the engine has no equip action, so they never count.
const isLightSource = (item) => item?.effect === 'light'

// Breadth-first walk from `start`; next(id) lists the ids reachable in one step. Visit order is kept.
const walk = (start, next) => {
  const seen = new Set(start ? [start] : [])
  const queue = start ? [start] : []
  for (let i = 0; i < queue.length; i++) {
    for (const id of next(queue[i])) {
      if (!seen.has(id)) {
        seen.add(id)
        queue.push(id)
      }
    }
  }
  return seen
}

// Ids of `all` in their original order, split by membership in `set`
const partition = (all, set) => [all.filter(id => set.has(id)), all.filter(id => !set.has(id))]

module.exports = {
  WALKABLE,
  OPPOSITE,
  ASSET_KINDS,
  own,
  areasOf,
  roomIds,
  roomOf,
  exitsOf,
  walkableExits,
  startOf,
  placed,
  goalRoomIds,
  isLightSource,
  walk,
  partition
}
