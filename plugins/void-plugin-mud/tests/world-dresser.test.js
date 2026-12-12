const test = require('node:test')
const assert = require('node:assert/strict')
const { parseJsonFromModel } = require('../../../server/lib/fenced-json')
const { parseDressing, applyDressing, LIMITS } = require('../server/world/world-dresser')
const { makeWorld, corridor, ITEMS, ENCOUNTERS } = require('./support/world-fixture')
require('./support/core-lib')

const ROOMS = ['R1', 'R2', 'R3']
const reply = (body) => '```json\n' + JSON.stringify(body) + '\n```'
const npc = (extra = {}) => ({ id: 'mold_king', name: 'Mold King', description: 'A heap of rot.', room: 'R2', hp: 12, ac: 11, damage: '1d6', attacks: ['Spore'], xp: 30, ...extra })
const item = (extra = {}) => ({ id: 'glow_moss', name: 'Glow Moss', type: 'light_source', description: 'Faintly luminous moss.', room: 'R1', effect: 'light', ...extra })
const valid = () => ({
  rooms: [{ id: 'R1', name: 'Mossy Gate', description: 'Green light pools on the stones.' }],
  items: [item()],
  npcs: [npc({ loot: ['glow_moss'] })]
})

const parse = (text) => parseDressing(parseJsonFromModel(text), { roomIds: ROOMS })
const rejects = (body, pattern) => assert.throws(() => parse(reply(body)), (err) => {
  assert.equal(err.status, 502)
  assert.match(err.message, pattern)
  return true
})

test('world dresser: a fenced reply that fits the schema parses to rooms, items and npcs', () => {
  const dressing = parse(`Here is your world:\n${reply(valid())}\nEnjoy.`)
  assert.deepEqual(dressing.rooms, valid().rooms)
  assert.deepEqual(dressing.items, valid().items)
  assert.deepEqual(dressing.npcs, valid().npcs)
  assert.deepEqual(parse(reply({ rooms: [] })), { rooms: [], items: [], npcs: [] })
})

test('world dresser: replies that are not JSON objects are rejected', () => {
  assert.throws(() => parse('no json here'), { status: 502 })
  assert.throws(() => parse('[1, 2]'), { status: 502 })
})

test('world dresser: unknown keys anywhere are rejected, including __proto__', () => {
  rejects({ ...valid(), weather: 'rain' }, /unknown key weather/)
  rejects({ rooms: [{ id: 'R1', name: 'A', description: 'B', exits: {} }] }, /rooms\[0\]: unknown key exits/)
  rejects({ npcs: [npc({ script: 'process.exit()' })] }, /npcs\[0\]: unknown key script/)
  assert.throws(() => parse('{"rooms": [], "__proto__": {"polluted": true}}'), /unknown key __proto__/)
  assert.equal({}.polluted, undefined)
})

test('world dresser: types, ranges, lengths, ids and room references are checked strictly', () => {
  rejects({ rooms: [{ id: 'R9', name: 'A', description: 'B' }] }, /rooms\[0\]\.id: R9 is not a room/)
  rejects({ rooms: [{ id: 'R1', name: 'A' }] }, /rooms\[0\]\.description is required/)
  rejects({ rooms: [{ id: 'R1', name: 'n'.repeat(LIMITS.name + 1), description: 'B' }] }, /rooms\[0\]\.name is too long/)
  rejects({ items: [item({ id: '../../etc' })] }, /items\[0\]\.id/)
  rejects({ items: [item({ effect: 'teleport' })] }, /items\[0\]\.effect/)
  rejects({ items: [item({ room: 'R7' })] }, /items\[0\]\.room: R7 is not a room/)
  rejects({ npcs: [npc({ hp: 1e9 })] }, /npcs\[0\]\.hp/)
  rejects({ npcs: [npc({ hp: '12' })] }, /npcs\[0\]\.hp/)
  rejects({ npcs: [npc({ damage: '1d6; rm -rf' })] }, /npcs\[0\]\.damage/)
  rejects({ npcs: [npc({ attacks: [] })] }, /npcs\[0\]\.attacks/)
  rejects({ npcs: [npc({ attacks: [{ name: 'Bite' }] })] }, /npcs\[0\]\.attacks/)
  rejects({ npcs: [npc({ loot: 'glow_moss' })] }, /npcs\[0\]\.loot/)
  rejects({ rooms: [{ id: 'R1', name: 'A', description: 'B' }, { id: 'R1', name: 'C', description: 'D' }] }, /rooms\[1\]\.id: duplicate R1/)
  rejects({ items: [item(), item()] }, /items\[1\]\.id: duplicate glow_moss/)
  rejects({ items: Array.from({ length: LIMITS.entries + 1 }, (_, i) => item({ id: `moss_${i}` })) }, /items: at most/)
})

test('world dresser: text is kept verbatim and never evaluated', () => {
  const sneaky = '${process.exit(1)} {{owner.key}} <script>alert(1)</script>'
  const dressing = parse(reply({ rooms: [{ id: 'R2', name: 'Odd Room', description: sneaky }] }))
  assert.equal(dressing.rooms[0].description, sneaky)
})

test('world dresser: applying renames rooms, adds new entries and places them, never overwriting the library', () => {
  const world = makeWorld(corridor(3))
  const library = { items: { ...ITEMS, glow_moss: { id: 'glow_moss', name: 'Old Moss' } }, encounters: ENCOUNTERS, clues: {} }
  const staged = applyDressing({ map: world.map, library, dressing: parse(reply(valid())), theme: 'terminal' })

  assert.equal(staged.map.level.areas.R1.name, 'Mossy Gate')
  assert.equal(staged.map.level.areas.R1.description, 'Green light pools on the stones.')
  assert.deepEqual(Object.keys(staged.assets.items), ['glow_moss_1'])
  assert.equal(staged.assets.items.glow_moss_1.name, 'Glow Moss')
  assert.equal(staged.assets.items.glow_moss_1.theme, 'terminal')
  assert.deepEqual(staged.map.level.areas.R1.metadata.items, [{ id: 'glow_moss_1', taken: false }])
  assert.deepEqual(staged.map.level.areas.R2.metadata.encounters, [{ id: 'mold_king', defeated: false }])
  assert.deepEqual(staged.assets.encounters.mold_king.loot, { items: ['glow_moss_1'] }, 'loot follows the renamed item')
  assert.equal(staged.assets.encounters.mold_king.type, 'monster')
  assert.equal(world.map.level.areas.R1.name, 'Room R1', 'the input map is not mutated')
  assert.equal(library.items.glow_moss.name, 'Old Moss')
})
