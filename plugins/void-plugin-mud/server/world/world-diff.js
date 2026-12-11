// What promoting a staged world would change: rooms, exits and library entries (items, NPCs, clues)
// added, removed or changed against the live library. A staged world without a target map is all new.
const { own, roomIds, roomOf, exitsOf, placed, ASSET_KINDS } = require('./world-model')

const ROOM_FIELDS = {
  name: room => room.name ?? null,
  description: room => room.description ?? null,
  type: room => room.type ?? null,
  items: room => placed(room, 'items').map(item => item.id),
  encounters: room => placed(room, 'encounters').map(enc => enc.id),
  clues: room => placed(room, 'clues').map(clue => clue.id)
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const nameOf = (entry) => entry?.name ?? null

// { "<room>|<direction>": { room, direction, to } }; secret passages become one entry per target
const exitTable = (map) => Object.fromEntries(roomIds(map).flatMap(room => exitsOf(map, room)
  .map(({ direction, to }) => [`${room}|${direction}${direction === 'secret' ? `|${to}` : ''}`, { room, direction, to }])))

const diffRooms = (current, staged) => {
  const before = current ? roomIds(current) : []
  const after = roomIds(staged)
  const room = (map, id) => ({ id, name: nameOf(roomOf(map, id)) })
  return {
    added: after.filter(id => !before.includes(id)).map(id => room(staged, id)),
    removed: before.filter(id => !after.includes(id)).map(id => room(current, id)),
    changed: after.filter(id => before.includes(id)).map(id => ({
      ...room(staged, id),
      fields: Object.keys(ROOM_FIELDS).filter(field => !same(ROOM_FIELDS[field](roomOf(current, id)), ROOM_FIELDS[field](roomOf(staged, id))))
    })).filter(entry => entry.fields.length)
  }
}

const diffExits = (current, staged) => {
  const before = current ? exitTable(current) : {}
  const after = exitTable(staged)
  return {
    added: Object.keys(after).filter(key => !own(before, key)).map(key => after[key]),
    removed: Object.keys(before).filter(key => !own(after, key)).map(key => before[key]),
    changed: Object.keys(after).filter(key => own(before, key) && before[key].to !== after[key].to)
      .map(key => ({ room: after[key].room, direction: after[key].direction, from: before[key].to, to: after[key].to }))
  }
}

const diffAssets = (library = {}, staged = {}) => {
  const ids = Object.keys(staged)
  return {
    added: ids.filter(id => !own(library, id)).map(id => ({ id, name: nameOf(staged[id]) })),
    changed: ids.filter(id => own(library, id)).map(id => ({
      id,
      name: nameOf(staged[id]),
      fields: [...new Set([...Object.keys(library[id]), ...Object.keys(staged[id])])].filter(key => !same(library[id][key], staged[id][key]))
    })).filter(entry => entry.fields.length)
  }
}

/**
 * @param {{ map: object|null, assets: object }} current - the library map being replaced (null for a new map) and the library assets
 * @param {{ map: object, assets: object }} staged - the staged map and its own (new or changed) assets
 */
const diffWorld = (current, staged) => {
  const rooms = diffRooms(current.map, staged.map)
  const exits = diffExits(current.map, staged.map)
  const assets = Object.fromEntries(ASSET_KINDS.map(kind => [kind, diffAssets(current.assets?.[kind], staged.assets?.[kind])]))
  const parts = [rooms, exits, ...Object.values(assets)]
  const count = (key) => parts.reduce((n, part) => n + (part[key]?.length || 0), 0)
  return {
    target: { mapId: current.map?.id ?? staged.map?.id ?? null, replaces: Boolean(current.map) },
    rooms,
    exits,
    ...assets,
    counts: { added: count('added'), removed: count('removed'), changed: count('changed') }
  }
}

module.exports = { diffWorld }
