const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
// Core safe-path helpers: the same assertSafeId/resolveInside the plugin receives as ctx.lib
const lib = require('../../../server/lib/safe-path')
const { createGameRepository, messageName, mapAtTurn, resolveStartArea } = require('../server/services/game-repository')

const GAME = 'mud_void_1'

const sampleMap = () => ({
  metadata: { startArea: 'R1' },
  level: {
    areas: {
      R1: {
        id: 'R1',
        type: 'start',
        description: 'A dim hall.',
        metadata: {
          encounters: [{ id: 'void_mite', currentHP: 6, defeated: false }],
          items: [{ id: 'key', taken: false }]
        }
      }
    }
  }
})

const sampleMetadata = (gameId = GAME, extra = {}) => ({
  gameId,
  theme: 'void',
  hostPlayerId: 'narrator',
  playerPlayerId: 'adventurer',
  generatedAt: new Date().toISOString(),
  status: 'staged',
  seed: 42,
  mapId: null,
  turnCount: 0,
  outcome: 'incomplete',
  stopReason: null,
  summary: null,
  invitationVariant: 0,
  invitationSource: 'theme',
  invitation: { publication: null },
  ...extra
})

const sampleTurn = (turn, extra = {}) => ({
  turn,
  action: `action ${turn}`,
  narration: `narration ${turn}`,
  areaId: 'R1',
  heroState: { name: 'Hero', hp: { current: 20, max: 20 } },
  ...extra
})

const setup = (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mud-games-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const dirs = { gamesDir: path.join(root, 'games') }
  const repo = createGameRepository({ dirs, lib })
  const create = (gameId = GAME, extra = {}) =>
    repo.create({ metadata: sampleMetadata(gameId, extra), map: sampleMap(), invitationText: 'Enter the void.' })
  const messages = (gameId = GAME) => fs.readdirSync(path.join(dirs.gamesDir, gameId, 'messages')).sort()
  return { repo, dirs, create, messages }
}

test('repository: save, list, load and delete a game', async (t) => {
  const { repo, create } = setup(t)
  await create()

  const listed = await repo.list()
  assert.equal(listed.length, 1)
  assert.equal(listed[0].gameId, GAME)
  assert.equal(listed[0].turnCount, 0)

  const loaded = await repo.load(GAME)
  assert.deepEqual(loaded.invitation, { text: 'Enter the void.', publication: null })
  assert.equal(loaded.map.metadata.startArea, 'R1')
  assert.equal(loaded.invitationResponse, null)
  assert.equal(loaded.openingNarration, null)
  assert.deepEqual(loaded.turns, [])
  for (const dropped of ['depositRequirement', 'treasureReward', 'hostAccount', 'playerAccount']) {
    assert.equal(Object.hasOwn(loaded.metadata, dropped), false, dropped)
  }

  await repo.remove(GAME)
  assert.deepEqual(await repo.list(), [])
  await assert.rejects(repo.load(GAME), { status: 404 })
})

test('repository: creating an existing game id is a conflict', async (t) => {
  const { create } = setup(t)
  await create()
  await assert.rejects(create(), { status: 409 })
})

test('repository: list ignores non-game directories and sorts newest first', async (t) => {
  const { repo, dirs, create } = setup(t)
  await create('mud_old', { generatedAt: '2020-01-01T00:00:00.000Z' })
  await create('mud_new')
  fs.mkdirSync(path.join(dirs.gamesDir, 'scratch'))
  fs.writeFileSync(path.join(dirs.gamesDir, 'scratch', 'metadata.json'), '{"gameId":"nope"}')
  fs.mkdirSync(path.join(dirs.gamesDir, 'mud_empty'))

  assert.deepEqual((await repo.list()).map(g => g.gameId), ['mud_new', 'mud_old'])
})

test('repository: turns load in numeric order and update turnCount', async (t) => {
  const { repo, create } = setup(t)
  await create()
  for (const n of [1, 2, 10]) await repo.saveTurn(GAME, sampleTurn(n))

  const loaded = await repo.load(GAME)
  assert.deepEqual(loaded.turns.map(turn => turn.turn), [1, 2, 10])
  assert.equal(loaded.metadata.turnCount, 3)
  assert.equal((await repo.readMetadata(GAME)).turnCount, 3)
  assert.equal(loaded.turns[0].publication, null)
})

test('repository: saveTurn rejects error objects, missing narration and bad turn numbers', async (t) => {
  const { repo, create } = setup(t)
  await create()
  await assert.rejects(repo.saveTurn(GAME, { error: true, message: 'nope' }), { status: 400, message: /Invalid turn data/ })
  await assert.rejects(repo.saveTurn(GAME, { turn: 1, action: 'look' }), { status: 400, message: /must include narration/ })
  await assert.rejects(repo.saveTurn(GAME, { turn: 1, action: 'look', narration: '   ' }), { status: 400 })
  await assert.rejects(repo.saveTurn(GAME, sampleTurn(0)), { status: 400 })
  await assert.rejects(repo.saveTurn('mud_missing', sampleTurn(1)), { status: 404 })
})

test('repository: messages are always .md; turn 1 holds the invitation response and opening narration', async (t) => {
  const { repo, create, messages } = setup(t)
  await create()
  await repo.saveTurn(GAME, sampleTurn(1, { action: 'I accept.', narration: 'The door opens.' }))
  await repo.saveTurn(GAME, sampleTurn(2))

  assert.deepEqual(messages(), [
    '000001_invitation.md',
    '000002_invitation_response.md',
    '000003_opening_narration.md',
    '000004_turn_2_action.md',
    '000005_turn_2_narration.md'
  ])
  const loaded = await repo.load(GAME)
  assert.deepEqual(loaded.invitationResponse, { text: 'I accept.' })
  assert.deepEqual(loaded.openingNarration, { text: 'The door opens.' })
  assert.equal(messageName(3, 'narration'), '000007_turn_3_narration.md')
})

test('repository: saveTurn applies a metadata patch', async (t) => {
  const { repo, create } = setup(t)
  await create()
  await repo.saveTurn(GAME, sampleTurn(1), { outcome: 'victory', stopReason: 'Reached exit - Victory!' })
  const metadata = await repo.readMetadata(GAME)
  assert.equal(metadata.outcome, 'victory')
  assert.equal(metadata.turnCount, 1)
})

test('repository: truncate rewinds later turns, their messages and the ending', async (t) => {
  const { repo, create, messages } = setup(t)
  await create()
  for (const n of [1, 2, 3]) await repo.saveTurn(GAME, sampleTurn(n))
  await repo.updateMetadata(GAME, m => ({ ...m, outcome: 'death', stopReason: 'Hero died', summary: 'x' }))

  const result = await repo.truncate(GAME, { fromTurn: 2 })
  assert.equal(result.remainingTurns, 1)
  const loaded = await repo.load(GAME)
  assert.deepEqual(loaded.turns.map(turn => turn.turn), [1])
  assert.equal(loaded.metadata.turnCount, 1)
  assert.equal(loaded.metadata.outcome, 'incomplete')
  assert.equal(loaded.metadata.stopReason, null)
  assert.deepEqual(messages(), ['000001_invitation.md', '000002_invitation_response.md', '000003_opening_narration.md'])
})

test('repository: truncating past the last turn keeps the ending', async (t) => {
  const { repo, create } = setup(t)
  await create()
  await repo.saveTurn(GAME, sampleTurn(1), { outcome: 'victory' })
  await repo.truncate(GAME, { fromTurn: 5 })
  assert.equal((await repo.readMetadata(GAME)).outcome, 'victory')
})

test('repository: updateArea edits the game map copy and rejects unknown areas', async (t) => {
  const { repo, create } = setup(t)
  await create()
  await repo.updateArea(GAME, 'R1', { description: 'Rewritten hall.', metadata: { clues: [] } })
  const loaded = await repo.load(GAME)
  assert.equal(loaded.map.level.areas.R1.description, 'Rewritten hall.')
  assert.deepEqual(loaded.map.level.areas.R1.metadata.clues, [])
  assert.equal(loaded.map.level.areas.R1.metadata.items.length, 1)
  await assert.rejects(repo.updateArea(GAME, 'R9', { description: 'x' }), { status: 404 })
  await assert.rejects(repo.updateArea(GAME, 'constructor', { description: 'x' }), { status: 404 })
})

test('repository: game ids that could escape the games directory are rejected', async (t) => {
  const { repo } = setup(t)
  for (const bad of ['..', '../players', 'mud_x/../../etc', '', 'a'.repeat(81)]) {
    await assert.rejects(repo.load(bad), { status: 400 }, bad)
    await assert.rejects(repo.remove(bad), { status: 400 }, bad)
  }
})

test('mapAtTurn applies the latest discovery state at or before a turn', () => {
  const game = {
    map: sampleMap(),
    turns: [
      { turn: 1, discoveryState: { encounters: {}, items: {} } },
      { turn: 2, discoveryState: { encounters: { R1: [{ id: 'void_mite', defeated: true, currentHP: 0 }] }, items: { R1: [{ id: 'key', taken: true }] } } }
    ]
  }
  assert.equal(mapAtTurn(game, 1).level.areas.R1.metadata.encounters[0].defeated, false)
  const later = mapAtTurn(game, 2)
  assert.equal(later.level.areas.R1.metadata.encounters[0].defeated, true)
  assert.equal(later.level.areas.R1.metadata.items[0].taken, true)
  assert.equal(game.map.level.areas.R1.metadata.items[0].taken, false, 'base map untouched')
})

test('resolveStartArea honors metadata then derives from the level', () => {
  assert.equal(resolveStartArea({ metadata: { startArea: 'R7' } }), 'R7')
  assert.equal(resolveStartArea({ metadata: { startRoom: 'R9' } }), 'R9')
  assert.equal(resolveStartArea({ metadata: {}, level: { areas: { R1: {}, R2: { type: 'start' } } } }), 'R2')
  assert.equal(resolveStartArea({ metadata: {}, level: { rooms: { R4: {}, R5: {} } } }), 'R4')
})
