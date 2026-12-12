// client/lib/widgetSummary.js: what the MUD dashboard widget shows, from GET /games (newest first) and
// GET /balance/runs (newest first): the active world (the newest game still in progress, else the newest
// game) and the last play-through.
const { test } = require('node:test')
const assert = require('node:assert/strict')

const load = () => import('../client/lib/widgetSummary.js')

const GAMES = [
  { gameId: 'mud_c', theme: 'cyber', outcome: 'victory', turnCount: 12, generatedAt: '2026-12-10T10:00:00.000Z' },
  { gameId: 'mud_b', theme: 'gothic', outcome: 'incomplete', turnCount: 4, generatedAt: '2026-12-09T10:00:00.000Z' },
  { gameId: 'mud_a', theme: 'cyber', outcome: 'incomplete', turnCount: 2, generatedAt: '2026-12-08T10:00:00.000Z' }
]

const RUN = {
  id: 'run_1765400000000_abcdef',
  createdAt: '2026-12-10T11:00:00.000Z',
  world: { source: 'map', id: 'map_1', name: 'Sunken Vault' },
  policy: 'explorer',
  outcome: 'victory',
  steps: 140,
  stepsToCompletion: 120,
  softlocks: [{ step: 3, room: 'A1', reason: 'x' }],
  endReason: 'victory'
}

test('the active world is the newest game in progress', async () => {
  const { widgetSummary } = await load()
  const { world } = widgetSummary({ games: GAMES, runs: [] })
  assert.deepEqual(world, { gameId: 'mud_b', theme: 'gothic', outcome: 'incomplete', turns: 4, inProgress: true, at: '2026-12-09T10:00:00.000Z' })
})

test('with no game in progress the newest game shows; nothing at all is null', async () => {
  const { widgetSummary } = await load()
  const finished = GAMES.map(g => ({ ...g, outcome: 'death' }))
  assert.equal(widgetSummary({ games: finished, runs: [] }).world.gameId, 'mud_c')
  assert.equal(widgetSummary({ games: finished, runs: [] }).world.inProgress, false)
  assert.deepEqual(widgetSummary({}), { world: null, run: null })
  assert.deepEqual(widgetSummary({ games: 'x', runs: null }), { world: null, run: null })
})

test('the last play-through is the newest run, summarized', async () => {
  const { widgetSummary } = await load()
  assert.deepEqual(widgetSummary({ games: [], runs: [RUN, { ...RUN, id: 'older' }] }).run, {
    id: RUN.id,
    worldName: 'Sunken Vault',
    policy: 'explorer',
    outcome: 'victory',
    steps: 140,
    stepsToCompletion: 120,
    softlocks: 1,
    at: '2026-12-10T11:00:00.000Z'
  })
})
