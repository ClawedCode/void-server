const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')
const dice = require('../server/engine/dice')
const { runPlaythrough, compareRuns, POLICIES, MOVE_LOG_LIMIT } = require('../server/world/playthrough')
const { room, makeWorld, corridor } = require('./support/world-fixture')
require('./support/core-lib')

const STARTER = path.join(__dirname, '..', 'starter')
const keyed = (file) => Object.fromEntries(Object.entries(require(path.join(STARTER, 'assets', file))).filter(([k]) => k !== '_meta'))
const starterWorld = () => ({
  map: structuredClone(require(path.join(STARTER, 'maps', 'terminal', 'map_test_dungeon_template.json'))),
  assets: { items: keyed('items.json'), encounters: keyed('encounters.json'), clues: keyed('clues.json') }
})

const trapWorld = () => makeWorld({
  rooms: [room('R1', { type: 'start' }), room('R2'), room('R3'), room('R4', { type: 'exit' })],
  nav: { R1: { east: 'R2' }, R2: { west: 'R1', east: 'R3', south: 'R4' }, R3: {}, R4: { north: 'R2' } }
})

test('playthrough: every policy is deterministic for a seed on the starter dungeon', (t) => {
  t.mock.method(console, 'log', () => {})
  for (const policy of POLICIES) {
    const a = runPlaythrough({ world: starterWorld(), policy, seed: 1234 })
    const b = runPlaythrough({ world: starterWorld(), policy, seed: 1234 })
    assert.deepEqual(a, b, policy)
  }
  const one = runPlaythrough({ world: starterWorld(), policy: 'random', seed: 1 })
  const two = runPlaythrough({ world: starterWorld(), policy: 'random', seed: 2 })
  assert.notDeepEqual(one.moveLog, two.moveLog)
})

test('playthrough: runs are quiet, leave the shared dice unseeded and never touch the given world', (t) => {
  const log = t.mock.method(console, 'log', () => {})
  const world = starterWorld()
  const before = structuredClone(world)
  runPlaythrough({ world, policy: 'completionist', seed: 9 })
  assert.equal(log.mock.callCount(), 0)
  assert.equal(dice.rng, null)
  assert.deepEqual(world, before)
})

test('playthrough: the explorer visits every room it can before the boss ends the starter dungeon', () => {
  const run = runPlaythrough({ world: starterWorld(), policy: 'explorer', seed: 11 })
  assert.equal(run.rooms.total, 7)
  assert.equal(run.rooms.reached, 5)
  assert.deepEqual(run.rooms.unreachable, [])
  assert.deepEqual(run.rooms.beyondGoal, ['R6', 'R7'])
  assert.deepEqual(run.rooms.unvisited, ['R6', 'R7'])
  assert.equal(run.outcome, 'victory', run.endReason)
  assert.equal(run.stepsToCompletion, run.steps)
  assert.ok(run.economy.encountersDefeated >= 2)
})

test('playthrough: the speedrunner finishes in fewer steps than the explorer on a branching map', () => {
  const world = makeWorld({
    rooms: [room('R1', { type: 'start' }), room('R2'), room('R3'), room('R4'), room('R5', { type: 'exit' })],
    nav: { R1: { north: 'R2', east: 'R5' }, R2: { south: 'R1', north: 'R3' }, R3: { south: 'R2', north: 'R4' }, R4: { south: 'R3' }, R5: { west: 'R1' } }
  })
  const fast = runPlaythrough({ world, policy: 'speedrunner', seed: 3 })
  const thorough = runPlaythrough({ world, policy: 'explorer', seed: 3 })
  assert.equal(fast.outcome, 'victory')
  assert.equal(fast.stepsToCompletion, 1)
  assert.equal(thorough.outcome, 'victory')
  assert.ok(thorough.stepsToCompletion > fast.stepsToCompletion)
  assert.equal(thorough.rooms.reached, 5)
})

test('playthrough: the completionist searches rooms and loots, so it gathers items and currency', (t) => {
  t.mock.method(console, 'log', () => {})
  // A seed that beats the boss: potions are used up now, so the completionist wins only some seeds
  const run = runPlaythrough({ world: starterWorld(), policy: 'completionist', seed: 1 })
  assert.equal(run.outcome, 'victory', run.endReason)
  assert.ok(run.economy.itemsUsed >= 1)
  assert.ok(run.economy.itemsCollected >= 3, JSON.stringify(run.economy))
  assert.ok(run.economy.currency > 0)
  assert.equal(run.economy.itemsPlaced, 5)
})

test('playthrough: a one-way drop into a dead end is recorded as a softlock', () => {
  const run = runPlaythrough({ world: trapWorld(), policy: 'explorer', seed: 5 })
  assert.equal(run.outcome, 'softlock')
  assert.deepEqual(run.softlocks.map(s => [s.room, s.reason]), [['R3', 'no-exits']])
  assert.deepEqual(run.staticSoftlockRooms, ['R3'])
  assert.equal(run.stepsToCompletion, null)
})

test('playthrough: a requirement behind its own gate stalls the run and is listed as a dead end', () => {
  const world = makeWorld(corridor(4, { R2: { encounters: ['grue'] }, R3: { items: ['torch'] } }))
  const run = runPlaythrough({ world, policy: 'explorer', seed: 5 })
  assert.equal(run.outcome, 'softlock')
  assert.equal(run.softlocks.at(-1).reason, 'no-way-forward')
  assert.deepEqual(run.rooms.unreachable, ['R3', 'R4'])
  assert.deepEqual(run.deadEndRequirements, [{ room: 'R2', encounter: 'grue', requirement: 'light', sources: ['R3'] }])
  assert.ok(run.moveLog.some(entry => /flee/.test(entry.action)))
})

test('playthrough: light picked up before the gate lets the hero beat a light-vulnerable NPC', () => {
  const world = makeWorld(corridor(4, { R1: { items: ['torch'] }, R2: { encounters: ['grue'] } }))
  const run = runPlaythrough({ world, policy: 'speedrunner', seed: 5 })
  assert.equal(run.outcome, 'victory', run.endReason)
  assert.ok(run.moveLog.some(entry => entry.action === 'use Torch'))
})

test('playthrough: random walks on a goal-less map hit the step cap, count loops and bound the move log', () => {
  const world = makeWorld({ rooms: [room('R1', { type: 'start' }), room('R2')], nav: { R1: { east: 'R2' }, R2: { west: 'R1' } } })
  const run = runPlaythrough({ world, policy: 'random', seed: 8, maxSteps: MOVE_LOG_LIMIT + 50 })
  assert.equal(run.outcome, 'max-steps')
  assert.equal(run.steps, MOVE_LOG_LIMIT + 50)
  assert.ok(run.loops.repeatedStates > 0)
  assert.equal(run.moveLog.length, MOVE_LOG_LIMIT)
  assert.equal(run.moveLogTruncated, 50)
  assert.equal(run.moveLog[0].step, 1)
})

test('playthrough: unknown policies and bad step caps are rejected', () => {
  assert.throws(() => runPlaythrough({ world: makeWorld(corridor(2)), policy: 'teleporter', seed: 1 }), { status: 400 })
  assert.throws(() => runPlaythrough({ world: makeWorld(corridor(2)), policy: 'random', seed: 1, maxSteps: 0 }), { status: 400 })
  assert.throws(() => runPlaythrough({ world: makeWorld(corridor(2)), policy: 'random', seed: 1.5 }), { status: 400 })
})

test('playthrough: compareRuns lines up the summary metrics of two runs with their deltas', () => {
  const a = runPlaythrough({ world: makeWorld(corridor(3)), policy: 'speedrunner', seed: 1 })
  const b = runPlaythrough({ world: makeWorld(corridor(5)), policy: 'speedrunner', seed: 1 })
  const rows = compareRuns(a, b)
  const steps = rows.find(row => row.key === 'steps')
  assert.deepEqual(steps, { key: 'steps', label: 'Steps', a: 2, b: 4, delta: 2 })
  const outcome = rows.find(row => row.key === 'outcome')
  assert.deepEqual(outcome, { key: 'outcome', label: 'Outcome', a: 'victory', b: 'victory', delta: null })
})
