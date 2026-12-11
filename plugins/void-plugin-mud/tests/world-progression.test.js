const test = require('node:test')
const assert = require('node:assert/strict')
const { analyzeProgression } = require('../server/world/progression')
const { room, makeWorld, corridor } = require('./support/world-fixture')

test('progression: a plain corridor is fully reachable and its exit is a reachable goal', () => {
  const analysis = analyzeProgression(makeWorld(corridor(4)))
  assert.equal(analysis.start, 'R1')
  assert.deepEqual(analysis.reachable, ['R1', 'R2', 'R3', 'R4'])
  assert.deepEqual(analysis.unreachable, [])
  assert.deepEqual(analysis.goals, ['R4'])
  assert.equal(analysis.goalReachable, true)
  assert.deepEqual(analysis.gates, [])
  assert.deepEqual(analysis.softlockRooms, [])
  assert.deepEqual(analysis.deadEndRequirements, [])
})

test('progression: a light-vulnerable encounter gates the rooms behind it when the only light is beyond it', () => {
  const world = makeWorld(corridor(4, { R2: { encounters: ['grue'] }, R3: { items: ['torch'] } }))
  const analysis = analyzeProgression(world)
  assert.deepEqual(analysis.reachable, ['R1', 'R2'])
  assert.deepEqual(analysis.unreachable, ['R3', 'R4'])
  assert.deepEqual(analysis.gates, [{ room: 'R2', encounter: 'grue', reason: 'needs-light' }])
  assert.equal(analysis.goalReachable, false)
  assert.deepEqual(analysis.deadEndRequirements, [{ room: 'R2', encounter: 'grue', requirement: 'light', sources: ['R3'] }])
})

test('progression: light before the gate opens it; no light anywhere is a dead end with no sources', () => {
  const before = analyzeProgression(makeWorld(corridor(4, { R1: { items: ['torch'] }, R2: { encounters: ['grue'] } })))
  assert.deepEqual(before.unreachable, [])
  assert.deepEqual(before.gates, [])
  assert.equal(before.goalReachable, true)

  const none = analyzeProgression(makeWorld(corridor(3, { R2: { encounters: ['grue'] } })))
  assert.deepEqual(none.deadEndRequirements, [{ room: 'R2', encounter: 'grue', requirement: 'light', sources: [] }])
})

test('progression: an encounter missing from the library can never be defeated', () => {
  const analysis = analyzeProgression(makeWorld(corridor(3, { R2: { encounters: ['phantom'] } })))
  assert.deepEqual(analysis.gates, [{ room: 'R2', encounter: 'phantom', reason: 'unknown-encounter' }])
  assert.deepEqual(analysis.unreachable, ['R3'])
})

test('progression: exits the engine cannot walk (up/down/secret) count for structure but not for play', () => {
  const world = makeWorld({
    rooms: [room('R1', { type: 'start' }), room('R2', { type: 'exit' }), room('R3')],
    nav: { R1: { up: 'R2', secret: ['R3'] }, R2: { down: 'R1' }, R3: { secret: ['R1'] } }
  })
  const analysis = analyzeProgression(world)
  assert.deepEqual(analysis.structural.reachable, ['R1', 'R2', 'R3'])
  assert.deepEqual(analysis.reachable, ['R1'])
  assert.deepEqual(analysis.unreachable, ['R2', 'R3'])
  assert.equal(analysis.goalReachable, false)
})

test('progression: a one-way drop into a room with no way to a goal is a softlock room', () => {
  const world = makeWorld({
    rooms: [room('R1', { type: 'start' }), room('R2'), room('R3'), room('R4', { type: 'exit' })],
    nav: { R1: { east: 'R2' }, R2: { west: 'R1', east: 'R3', south: 'R4' }, R3: {}, R4: { north: 'R2' } }
  })
  const analysis = analyzeProgression(world)
  assert.equal(analysis.goalReachable, true)
  assert.deepEqual(analysis.softlockRooms, ['R3'])
})

test('progression: a boss room is a goal once its boss can be defeated', () => {
  const world = makeWorld({
    rooms: [room('R1', { type: 'start' }), room('R2', { type: 'boss', encounters: ['lord'] })],
    nav: { R1: { east: 'R2' }, R2: { west: 'R1' } }
  })
  const analysis = analyzeProgression(world)
  assert.deepEqual(analysis.goals, ['R2'])
  assert.equal(analysis.goalReachable, true)
})

test('progression: a missing start room leaves nothing reachable', () => {
  const analysis = analyzeProgression(makeWorld({ ...corridor(2), start: 'R9' }))
  assert.equal(analysis.start, null)
  assert.deepEqual(analysis.reachable, [])
  assert.deepEqual(analysis.unreachable, ['R1', 'R2'])
})

test('progression: rooms only reachable through a goal are beyond it (the game ends first)', () => {
  const world = makeWorld({
    rooms: [room('R1', { type: 'start' }), room('R2', { type: 'boss', encounters: ['lord'] }), room('R3'), room('R4', { type: 'exit' })],
    nav: { R1: { east: 'R2' }, R2: { west: 'R1', east: 'R3' }, R3: { west: 'R2', east: 'R4' }, R4: { west: 'R3' } }
  })
  const analysis = analyzeProgression(world)
  assert.deepEqual(analysis.beyondGoal, ['R3', 'R4'])
  assert.deepEqual(analyzeProgression(makeWorld(corridor(3))).beyondGoal, [])
})
