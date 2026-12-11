const { test } = require('node:test')
const assert = require('node:assert/strict')
const {
  buildBatch, pointerLabel, formatDelta, diffSections, issuesByGroup, toggleCompare, STATUS_BADGE, OUTCOME_BADGE
} = require('../client/lib/worldLab.js')

test('buildBatch: one request per world, seeds counting up from the first seed or left to the server', () => {
  assert.deepEqual(buildBatch({ theme: 'void', size: 'small', roomCount: 8, count: 3, firstSeed: 10, replaceMapId: '' }), [
    { theme: 'void', size: 'small', roomCount: 8, seed: 10 },
    { theme: 'void', size: 'small', roomCount: 8, seed: 11 },
    { theme: 'void', size: 'small', roomCount: 8, seed: 12 }
  ])
  assert.deepEqual(buildBatch({ theme: 'void', size: 'medium', roomCount: 10, count: 1, firstSeed: null, replaceMapId: 'map_a' }), [
    { theme: 'void', size: 'medium', roomCount: 10, replaceMapId: 'map_a' }
  ])
})

test('pointerLabel: names the offending entity', () => {
  assert.equal(pointerLabel({ kind: 'exit', room: 'R1', direction: 'north', to: 'R9' }), 'R1 north → R9')
  assert.equal(pointerLabel({ kind: 'room', id: 'R3' }), 'room R3')
  assert.equal(pointerLabel({ kind: 'room', id: 'R2', item: 'lamp' }), 'room R2 · item lamp')
  assert.equal(pointerLabel({ kind: 'room', id: 'R2', field: 'name' }), 'room R2 · name')
  assert.equal(pointerLabel({ kind: 'encounter', id: 'rat', room: 'R42' }), 'NPC rat · room R42')
  assert.equal(pointerLabel({ kind: 'map', id: null }), 'map')
})

test('formatDelta: signed numbers, a dash otherwise', () => {
  assert.equal(formatDelta(3), '+3')
  assert.equal(formatDelta(-2), '-2')
  assert.equal(formatDelta(0), '0')
  assert.equal(formatDelta(null), '—')
})

test('diffSections: only the parts with changes, with readable lines', () => {
  const diff = {
    rooms: { added: [{ id: 'R8', name: 'Annex' }], removed: [], changed: [{ id: 'R2', name: 'Hall', fields: ['description'] }] },
    exits: { added: [], removed: [{ room: 'R7', direction: 'west', to: 'R6' }], changed: [{ room: 'R6', direction: 'east', from: 'R7', to: 'R8' }] },
    items: { added: [], changed: [] },
    encounters: { added: [{ id: 'rat', name: 'Rat' }], changed: [] },
    clues: { added: [], changed: [] }
  }
  assert.deepEqual(diffSections(diff), [
    { key: 'rooms', label: 'Rooms', added: ['R8 Annex'], removed: [], changed: ['R2 Hall (description)'] },
    { key: 'exits', label: 'Exits', added: [], removed: ['R7 west → R6'], changed: ['R6 east: R7 → R8'] },
    { key: 'encounters', label: 'NPCs', added: ['rat Rat'], removed: [], changed: [] }
  ])
})

test('issuesByGroup: report groups with their issues', () => {
  const report = {
    groups: [{ code: 'a', severity: 'error', title: 'A', count: 1 }, { code: 'b', severity: 'warning', title: 'B', count: 2 }],
    issues: [{ code: 'a', message: '1' }, { code: 'b', message: '2' }, { code: 'b', message: '3' }]
  }
  assert.deepEqual(issuesByGroup(report).map(g => [g.code, g.issues.map(i => i.message)]), [['a', ['1']], ['b', ['2', '3']]])
  assert.deepEqual(issuesByGroup(null), [])
})

test('toggleCompare: at most two runs, the oldest pick drops out', () => {
  assert.deepEqual(toggleCompare([], 'a'), ['a'])
  assert.deepEqual(toggleCompare(['a'], 'b'), ['a', 'b'])
  assert.deepEqual(toggleCompare(['a', 'b'], 'c'), ['b', 'c'])
  assert.deepEqual(toggleCompare(['a', 'b'], 'a'), ['b'])
  assert.ok(STATUS_BADGE.ready && OUTCOME_BADGE.victory)
})
