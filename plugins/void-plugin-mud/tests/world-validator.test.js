const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')
const { validateWorld, RULES, LIMITS } = require('../server/world/world-validator')
const { room, makeWorld, corridor, codes, ITEMS, ENCOUNTERS } = require('./support/world-fixture')

const only = (report, code) => report.issues.filter(issue => issue.code === code)

test('world validator: a clean corridor passes with no issues', () => {
  const report = validateWorld(makeWorld(corridor(3)))
  assert.deepEqual(report.issues, [])
  assert.equal(report.passed, true)
  assert.deepEqual(report.counts, { error: 0, warning: 0 })
})

test('world validator: every issue carries a known code, its severity, a message and a pointer', () => {
  const world = makeWorld({
    rooms: [room('R1', { type: 'start', items: ['nope'] }), room('R2', { description: '' }), room('R3')],
    nav: { R1: { east: 'R2', north: 'R9' }, R2: { north: 'R1' } }
  })
  const report = validateWorld(world)
  assert.ok(report.issues.length >= 4)
  for (const issue of report.issues) {
    assert.ok(Object.hasOwn(RULES, issue.code), issue.code)
    assert.equal(issue.severity, RULES[issue.code].severity)
    assert.equal(typeof issue.message, 'string')
    assert.equal(typeof issue.pointer.kind, 'string')
  }
  assert.equal(report.passed, false)
})

test('world validator: exits to missing rooms and exits from unknown rooms are errors', () => {
  const world = makeWorld({ ...corridor(2), nav: { R1: { east: 'R2', north: 'R9' }, R2: { west: 'R1' }, R7: { south: 'R1' } } })
  const report = validateWorld(world)
  assert.deepEqual(only(report, 'exit-missing-room').map(i => i.pointer), [{ kind: 'exit', room: 'R1', direction: 'north', to: 'R9' }])
  assert.deepEqual(only(report, 'exit-unknown-room').map(i => i.pointer), [{ kind: 'room', id: 'R7' }])
  assert.equal(RULES['exit-missing-room'].severity, 'error')
})

test('world validator: one-way exits and direction pairs that do not mirror are warnings', () => {
  const oneWay = makeWorld({
    rooms: [room('R1', { type: 'start' }), room('R2'), room('R3', { type: 'exit' })],
    nav: { R1: { east: 'R2' }, R2: { east: 'R3' }, R3: { west: 'R2' } }
  })
  assert.deepEqual(only(validateWorld(oneWay), 'exit-one-way').map(i => i.pointer), [{ kind: 'exit', room: 'R1', direction: 'east', to: 'R2' }])

  const mismatch = makeWorld({
    rooms: [room('R1', { type: 'start' }), room('R2', { type: 'exit' })],
    nav: { R1: { east: 'R2' }, R2: { north: 'R1' } }
  })
  const issues = only(validateWorld(mismatch), 'exit-direction-mismatch')
  assert.equal(issues.length, 2)
  assert.deepEqual(issues[0].pointer, { kind: 'exit', room: 'R1', direction: 'east', to: 'R2' })
  assert.match(issues[0].message, /R2 leads back north, expected west/)
  assert.equal(RULES['exit-direction-mismatch'].severity, 'warning')
})

test('world validator: exits the engine cannot walk are warnings', () => {
  const world = makeWorld({
    rooms: [room('R1', { type: 'start' }), room('R2', { type: 'exit' })],
    nav: { R1: { east: 'R2', up: 'R2' }, R2: { west: 'R1', down: 'R1' } }
  })
  assert.deepEqual(only(validateWorld(world), 'exit-not-walkable').map(i => i.pointer.direction), ['up', 'down'])
})

test('world validator: rooms unreachable from the start and a missing start are errors', () => {
  const orphan = makeWorld({ rooms: [...corridor(2).rooms, room('R3')], nav: corridor(2).nav })
  assert.deepEqual(only(validateWorld(orphan), 'room-unreachable').map(i => i.pointer), [{ kind: 'room', id: 'R3' }])

  const noStart = validateWorld(makeWorld({ ...corridor(2), start: 'R9' }))
  assert.deepEqual(codes(noStart).filter(c => c === 'start-missing'), ['start-missing'])
  assert.equal(only(noStart, 'room-unreachable').length, 0, 'no start: reachability is not reported room by room')
})

test('world validator: duplicate ids across rooms and assets are errors', () => {
  const world = makeWorld({ ...corridor(3), items: { ...ITEMS, lamp: { ...ITEMS.torch } } })
  world.map.level.areas.R3.id = 'R2'
  const pointers = only(validateWorld(world), 'duplicate-id').map(i => i.pointer)
  assert.deepEqual(pointers, [{ kind: 'room', id: 'R3' }, { kind: 'item', id: 'lamp' }])
})

test('world validator: rooms holding unknown items or encounters are errors', () => {
  const world = makeWorld(corridor(3, { R2: { items: ['ghost_item'], encounters: ['ghost_npc'] } }))
  const report = validateWorld(world)
  assert.deepEqual(only(report, 'item-unknown').map(i => i.pointer), [{ kind: 'room', id: 'R2', item: 'ghost_item' }])
  assert.deepEqual(only(report, 'encounter-unknown').map(i => i.pointer), [{ kind: 'room', id: 'R2', encounter: 'ghost_npc' }])
})

test('world validator: NPC references to unknown items, NPCs or rooms are reported', () => {
  const encounters = {
    ...ENCOUNTERS,
    rat: {
      ...ENCOUNTERS.rat,
      loot: { items: ['torch', 'cursed_ring'], currency: { id: 'gold_dust', min: 1, max: 2 } },
      minionId: 'swarm',
      introNarration: 'It squeaks of the vault in R42 and of R2.'
    }
  }
  const report = validateWorld(makeWorld({ ...corridor(3, { R2: { encounters: ['rat'] } }), encounters }))
  assert.deepEqual(only(report, 'npc-unknown-ref').map(i => i.pointer), [
    { kind: 'encounter', id: 'rat', item: 'cursed_ring' },
    { kind: 'encounter', id: 'rat', item: 'gold_dust' },
    { kind: 'encounter', id: 'rat', encounter: 'swarm' }
  ])
  const text = only(report, 'npc-text-unknown-room')
  assert.deepEqual(text.map(i => i.pointer), [{ kind: 'encounter', id: 'rat', room: 'R42' }])
  assert.equal(RULES['npc-text-unknown-room'].severity, 'warning')
})

test('world validator: clues pointing at missing secret rooms are errors', () => {
  const world = makeWorld(corridor(2))
  world.map.level.areas.R1.metadata.clues = [{ id: 'scratch', name: 'Scratches', triggerPhrases: ['scratch'], revealsSecret: true, secretAreaId: 'R8' }]
  assert.deepEqual(only(validateWorld(world), 'clue-unknown-room').map(i => i.pointer), [{ kind: 'room', id: 'R1', clue: 'scratch', room: 'R8' }])
})

test('world validator: empty and over-long text in rooms and the assets they use are warnings', () => {
  const items = { ...ITEMS, torch: { ...ITEMS.torch, description: 'x'.repeat(LIMITS.description + 1) } }
  const world = makeWorld({ ...corridor(3, { R2: { items: ['torch'] } }), items })
  world.map.level.areas.R1.description = '   '
  world.map.level.areas.R3.name = 'n'.repeat(LIMITS.name + 1)
  const report = validateWorld(world)
  assert.deepEqual(only(report, 'text-empty').map(i => i.pointer), [{ kind: 'room', id: 'R1', field: 'description' }])
  assert.deepEqual(only(report, 'text-too-long').map(i => i.pointer), [
    { kind: 'room', id: 'R3', field: 'name' },
    { kind: 'item', id: 'torch', field: 'description' }
  ])
})

test('world validator: requirements that are missing or only obtainable behind their own gate are errors', () => {
  const behind = validateWorld(makeWorld(corridor(4, { R2: { encounters: ['grue'] }, R3: { items: ['torch'] } })))
  const gated = only(behind, 'requirement-behind-gate')
  assert.deepEqual(gated.map(i => i.pointer), [{ kind: 'room', id: 'R2', encounter: 'grue' }])
  assert.match(gated[0].message, /light.*R3/)
  assert.ok(codes(behind).includes('goal-unreachable'))
  assert.equal(only(behind, 'room-unreachable').length, 0, 'structurally the rooms behind the gate are connected')

  const missing = validateWorld(makeWorld(corridor(3, { R2: { encounters: ['grue'] } })))
  assert.deepEqual(only(missing, 'requirement-missing').map(i => i.pointer), [{ kind: 'room', id: 'R2', encounter: 'grue' }])

  const fine = validateWorld(makeWorld(corridor(4, { R1: { items: ['torch'] }, R2: { encounters: ['grue'] } })))
  assert.deepEqual(fine.issues, [])
})

test('world validator: a world without goals warns; softlock rooms are errors', () => {
  const noGoal = makeWorld({ rooms: [room('R1', { type: 'start' }), room('R2')], nav: { R1: { east: 'R2' }, R2: { west: 'R1' } } })
  assert.deepEqual(codes(validateWorld(noGoal)), ['goal-missing'])

  const trap = makeWorld({
    rooms: [room('R1', { type: 'start' }), room('R2'), room('R3'), room('R4', { type: 'exit' })],
    nav: { R1: { east: 'R2' }, R2: { west: 'R1', east: 'R3', south: 'R4' }, R3: {}, R4: { north: 'R2' } }
  })
  const report = validateWorld(trap)
  assert.deepEqual(only(report, 'softlock-room').map(i => i.pointer), [{ kind: 'room', id: 'R3' }])
})

test('world validator: issues are sorted errors first, and the starter library maps have no errors', async (t) => {
  const report = validateWorld(makeWorld({
    rooms: [room('R1', { type: 'start' }), room('R2', { description: '' }), room('R3')],
    nav: { R1: { east: 'R2' }, R2: { west: 'R1' } }
  }))
  const severities = report.issues.map(i => i.severity)
  assert.deepEqual(severities, [...severities].sort((a, b) => (a === b ? 0 : a === 'error' ? -1 : 1)))

  const starter = path.join(__dirname, '..', 'starter')
  const keyed = (file) => Object.fromEntries(Object.entries(require(path.join(starter, 'assets', file))).filter(([k]) => k !== '_meta'))
  const assets = { items: keyed('items.json'), encounters: keyed('encounters.json'), clues: keyed('clues.json') }
  for (const file of ['terminal/map_test_dungeon_template.json', 'lovecraftian/map_lovecraftian_1764122543951.json']) {
    const map = require(path.join(starter, 'maps', file))
    const errors = validateWorld({ map, assets }).issues.filter(i => i.severity === 'error')
    assert.deepEqual(errors, [], file)
  }
})

test('world validator: rooms that can only be reached past a goal are warnings', () => {
  const world = makeWorld({
    rooms: [room('R1', { type: 'start' }), room('R2', { type: 'boss', encounters: ['lord'] }), room('R3', { type: 'treasure' })],
    nav: { R1: { east: 'R2' }, R2: { west: 'R1', north: 'R3' }, R3: { south: 'R2' } }
  })
  const issues = validateWorld(world).issues.filter(i => i.code === 'room-beyond-goal')
  assert.deepEqual(issues.map(i => i.pointer), [{ kind: 'room', id: 'R3' }])
  assert.equal(issues[0].severity, 'warning')
})

test('world validator: the report groups issues by rule with titles and counts, errors first', () => {
  const world = makeWorld({
    rooms: [room('R1', { type: 'start' }), room('R2', { description: '' }), room('R3', { description: '' }), room('R4')],
    nav: { R1: { east: 'R2' }, R2: { west: 'R1', east: 'R3' }, R3: { west: 'R2' } }
  })
  const { groups } = validateWorld(world)
  assert.deepEqual(groups.map(g => [g.code, g.severity, g.count]), [
    ['room-unreachable', 'error', 1],
    ['text-empty', 'warning', 2],
    ['goal-missing', 'warning', 1]
  ])
  assert.equal(groups[0].title, RULES['room-unreachable'].title)
})
