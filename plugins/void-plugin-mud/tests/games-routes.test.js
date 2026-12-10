const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const express = require('express')
const lib = require('../../../server/lib/safe-path')
const { createContentService } = require('../server/services/content-service')
const { createPlayerService } = require('../server/services/player-service')
const { createGameRepository } = require('../server/services/game-repository')
const { createGameFactory } = require('../server/services/game-factory')
const { createOrchestrator } = require('../server/services/orchestrator')
const { createGamesRouter } = require('../server/routes/games')
const { seedIfEmpty } = require('../server/seed')

const LIBRARY_MAP = 'map_test_dungeon_template'
const passed = () => ({ passed: true, issues: [] })

const deferred = () => {
  let resolve
  const promise = new Promise(r => { resolve = r })
  return { promise, resolve }
}

const snapshot = (dir) => Object.fromEntries(fs.readdirSync(dir, { recursive: true })
  .map(name => path.join(dir, name))
  .filter(file => fs.statSync(file).isFile())
  .map(file => [path.relative(dir, file), fs.readFileSync(file, 'utf8')]))

// Seeded starter library and players, real engine rules; only the AI (narrator, validator, runStage) is faked
const startApp = async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mud-games-routes-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  t.mock.method(console, 'log', () => {})
  const dirs = {
    root,
    themesFile: path.join(root, 'themes.json'),
    templatesFile: path.join(root, 'templates.json'),
    assetsDir: path.join(root, 'assets'),
    invitationsFile: path.join(root, 'invitations.json'),
    mapsDir: path.join(root, 'maps'),
    mapsIndex: path.join(root, 'maps', 'index.json'),
    playersDir: path.join(root, 'players'),
    avatarsDir: path.join(root, 'avatars'),
    gamesDir: path.join(root, 'games')
  }
  await seedIfEmpty(dirs, path.join(__dirname, '..', 'starter'))

  const narrator = {
    invitation: async () => ({ text: 'Come inside.' }),
    invitationResponse: async () => 'Count me in, lead the way!',
    openingNarration: async () => ({ narration: 'You stand in the entrance hall. A passage leads east.', encounter: null }),
    playerAction: async () => 'look around the room',
    narration: async () => ({ narration: 'Dust drifts through the quiet hall. The way east stays open.', encounter: null }),
    rewriteAction: async ({ action }) => action.toUpperCase()
  }
  const validator = {
    validateInvitationResponse: passed,
    validateNarration: passed,
    validatePlayerAction: async () => passed(),
    validateCompleteTurn: async () => passed(),
    hasActiveEncounter: () => false
  }
  const events = []
  const aiCalls = []
  const broadcast = (event, payload) => events.push([event, payload])
  const content = createContentService({ dirs, generate: async () => { throw new Error('no library generation here') } })
  const players = createPlayerService({ dirs })
  const repo = createGameRepository({ dirs, lib })
  const orchestrator = createOrchestrator({
    repo,
    narrator,
    validator,
    broadcast,
    content,
    players,
    runStage: async () => 'Victory summary.',
    log: { info () {}, warn () {}, error () {} }
  })

  const asyncRoute = (fn) => (req, res, next) => Promise.resolve().then(() => fn(req, res, next)).catch(next)
  const aiLimit = (req, res, next) => { aiCalls.push(`${req.method} ${req.path}`); next() }
  const router = express.Router()
  router.use(express.json())
  router.use('/games', createGamesRouter({
    express,
    factory: createGameFactory({ content, players, repo, narrator }),
    orchestrator,
    repo,
    asyncRoute,
    broadcast,
    aiLimit,
    assertSafeId: lib.assertSafeId
  }))
  const app = express()
  app.use('/api/mud', router)
  app.use((err, req, res, next) => res.status(err.status || 500).json({ success: false, error: err.message }))
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  t.after(() => new Promise(resolve => server.close(resolve)))

  const base = `http://127.0.0.1:${server.address().port}/api/mud/games`
  const call = async (method, route, body) => {
    const res = await fetch(base + route, {
      method,
      headers: body ? { 'content-type': 'application/json' } : {},
      body: body && JSON.stringify(body)
    })
    return { status: res.status, body: await res.json() }
  }
  const newGame = async (extra = {}) => {
    const res = await call('POST', '/', { theme: 'terminal', hostPlayerId: 'narrator', playerPlayerId: 'adventurer', mapId: LIBRARY_MAP, ...extra })
    assert.equal(res.status, 200, JSON.stringify(res.body))
    return res.body.gameId
  }
  return { call, newGame, narrator, events, aiCalls, dirs, players }
}

test('routes: generate requires existing host and player ids', async (t) => {
  const { call, dirs } = await startApp(t)
  const base = { theme: 'terminal', mapId: LIBRARY_MAP }

  const missing = await call('POST', '/', { ...base, playerPlayerId: 'adventurer' })
  assert.equal(missing.status, 400)
  assert.match(missing.body.error, /hostPlayerId is required/)
  const unknownHost = await call('POST', '/', { ...base, hostPlayerId: 'ghost', playerPlayerId: 'adventurer' })
  assert.equal(unknownHost.status, 400)
  assert.match(unknownHost.body.error, /Host player not found: ghost/)
  const unknownPlayer = await call('POST', '/', { ...base, hostPlayerId: 'narrator', playerPlayerId: 'ghost' })
  assert.equal(unknownPlayer.status, 400)
  assert.equal(fs.existsSync(dirs.gamesDir), false, 'nothing written')

  const created = await call('POST', '/', { ...base, hostPlayerId: 'narrator', playerPlayerId: 'adventurer' })
  assert.equal(created.status, 200)
  assert.match(created.body.gameId, /^mud_terminal_\d+$/)
  assert.equal(created.body.generating, false)
  assert.equal(created.body.metadata.hostPlayerId, 'narrator')
  assert.equal(created.body.metadata.mapId, LIBRARY_MAP)
  const listed = await call('GET', '/')
  assert.deepEqual(listed.body.games.map(g => g.gameId), [created.body.gameId])
})

test('routes: game id traversal rejected', async (t) => {
  const { call, newGame } = await startApp(t)
  const gameId = await newGame()
  for (const bad of ['..%2F..%2Fplayers', '..%2Fgames', `${gameId}%2F..%2F..`, 'mud_x%5C..%5C..', 'a'.repeat(81)]) {
    for (const [method, route] of [['GET', ''], ['DELETE', ''], ['POST', '/next-turn'], ['PUT', '/area/R1'], ['DELETE', '/turn/1']]) {
      const res = await call(method, `/${bad}${route}`, method === 'PUT' ? {} : undefined)
      assert.equal(res.status, 400, `${method} /${bad}${route}`)
      assert.match(res.body.error, /Invalid game id/)
    }
  }
  assert.equal((await call('PUT', `/${gameId}/area/..%2Fx`, {})).status, 400)
  assert.equal((await call('PUT', `/${gameId}/area/constructor`, { description: 'x' })).status, 404)
  assert.equal((await call('GET', '/mud_terminal_404')).status, 404)
})

test('routes: next-turn plays turn 1 and then turn 2 with the real action rules', async (t) => {
  const { call, newGame, events, aiCalls } = await startApp(t)
  const gameId = await newGame()

  const first = await call('POST', `/${gameId}/next-turn`)
  assert.equal(first.status, 200, JSON.stringify(first.body))
  assert.equal(first.body.turn.turn, 1)
  assert.equal(first.body.turn.action, 'Count me in, lead the way!')
  const second = await call('POST', `/${gameId}/next-turn`)
  assert.equal(second.status, 200, JSON.stringify(second.body))
  assert.equal(second.body.turn.turn, 2)
  assert.equal(second.body.turn.action, 'look around the room')

  const game = (await call('GET', `/${gameId}`)).body
  assert.equal(game.metadata.turnCount, 2)
  assert.deepEqual(game.turns.map(turn => turn.turn), [1, 2])
  assert.deepEqual(aiCalls, ['POST /', `POST /${gameId}/next-turn`, `POST /${gameId}/next-turn`])
  for (const [event, payload] of events) {
    assert.equal(event, 'game:progress')
    assert.deepEqual(Object.keys(payload).sort(), ['gameId', 'stage', 'turn'])
  }
})

test('routes: next-turn with garbage narration answers 502 and leaves the game untouched', async (t) => {
  const { call, newGame, narrator, dirs } = await startApp(t)
  const gameId = await newGame()
  await call('POST', `/${gameId}/next-turn`)
  const gameDir = path.join(dirs.gamesDir, gameId)
  const before = snapshot(gameDir)

  narrator.narration = async () => ({ narration: '' })
  const res = await call('POST', `/${gameId}/next-turn`)
  assert.equal(res.status, 502)
  assert.deepEqual(res.body, { success: false, error: 'AI returned an empty narration' })
  assert.deepEqual(snapshot(gameDir), before)
})

test('routes: concurrent next-turn on the same game answers 409 Game is busy', async (t) => {
  const { call, newGame, narrator } = await startApp(t)
  const gameId = await newGame()
  await call('POST', `/${gameId}/next-turn`)

  const gate = deferred()
  const entered = deferred()
  narrator.narration = async () => {
    entered.resolve()
    await gate.promise
    return { narration: 'You wait in the hall.', encounter: null }
  }
  const first = call('POST', `/${gameId}/next-turn`)
  await entered.promise
  const second = await call('POST', `/${gameId}/next-turn`)
  assert.equal(second.status, 409)
  assert.deepEqual(second.body, { success: false, error: 'Game is busy' })
  assert.equal((await call('GET', `/${gameId}`)).body.busy, true)
  gate.resolve()
  assert.equal((await first).status, 200)
  assert.equal((await call('GET', `/${gameId}`)).body.busy, false)
})

test('routes: builder edits, rewind and delete', async (t) => {
  const { call, newGame, aiCalls } = await startApp(t)
  const gameId = await newGame()

  assert.equal((await call('POST', `/${gameId}/invitation/response`)).body.text, 'Count me in, lead the way!')
  assert.equal((await call('PUT', `/${gameId}/invitation/response`, { text: 'I am ready.' })).status, 200)
  assert.equal((await call('POST', `/${gameId}/opening-narration`)).status, 200)
  assert.equal((await call('PUT', `/${gameId}/opening-narration`, { text: 'The hall is cold.' })).status, 200)
  assert.equal((await call('PUT', `/${gameId}/invitation`, { text: 'New invitation' })).status, 200)
  assert.equal((await call('PUT', `/${gameId}/invitation`, {})).status, 400)

  const action = await call('POST', `/${gameId}/turn/generate/action`, {})
  assert.deepEqual([action.body.turn, action.body.action], [2, 'look around the room'])
  assert.equal((await call('POST', `/${gameId}/turn/rewrite-action`, { action: 'look', customPrompt: 'shout it' })).body.action, 'LOOK')
  const narration = await call('POST', `/${gameId}/turn/generate/narration`, { playerAction: 'look around the room' })
  assert.equal(narration.body.turn, 2)
  const regenerated = await call('POST', `/${gameId}/regenerate-narration`, { turnNumber: 2, rolls: [{ type: 'Player Attack', result: 3 }] })
  assert.deepEqual(regenerated.body.rolls, [{ type: 'Player Attack', result: 3 }])
  const edited = await call('PUT', `/${gameId}/turn/2`, { narration: 'Edited by hand.' })
  assert.equal(edited.body.narration, 'Edited by hand.')
  assert.equal((await call('PUT', `/${gameId}/turn/abc`, { narration: 'x' })).status, 400)
  assert.equal((await call('PUT', `/${gameId}/area/R1`, { description: 'Freshly painted.' })).body.area.description, 'Freshly painted.')

  let game = (await call('GET', `/${gameId}`)).body
  assert.equal(game.invitation.text, 'New invitation')
  assert.equal(game.turns[0].action, 'I am ready.')
  assert.equal(game.turns[0].narration, 'The hall is cold.')
  assert.equal(game.turns[1].narration, 'Edited by hand.')

  assert.equal((await call('DELETE', `/${gameId}/turn/2`)).body.remainingTurns, 1)
  assert.equal((await call('DELETE', `/${gameId}/opening-narration`)).status, 200)
  game = (await call('GET', `/${gameId}`)).body
  assert.deepEqual(game.turns, [])
  assert.equal(game.openingNarration, null)
  assert.equal((await call('DELETE', `/${gameId}/invitation/response`)).status, 200)
  assert.equal((await call('GET', `/${gameId}`)).body.invitationResponse, null)

  for (const route of ['/invitation/response', '/opening-narration', '/turn/generate/action', '/turn/generate/narration', '/turn/rewrite-action', '/regenerate-narration']) {
    assert.ok(aiCalls.includes(`POST /${gameId}${route}`), route)
  }

  assert.deepEqual((await call('DELETE', `/${gameId}`)).body, { success: true })
  assert.equal((await call('GET', `/${gameId}`)).status, 404)
})

test('routes: autoGenerate and resume run in the background', async (t) => {
  const { call, events, players } = await startApp(t)
  const created = await call('POST', '/', {
    theme: 'terminal', hostPlayerId: 'narrator', playerPlayerId: 'adventurer', mapId: LIBRARY_MAP, autoGenerate: true, maxTurns: 2
  })
  assert.equal(created.status, 200)
  assert.equal(created.body.generating, true)
  const { gameId } = created.body
  const done = () => events.some(([, p]) => p.gameId === gameId && ['stopped', 'complete', 'failed'].includes(p.stage))
  while (!done()) await new Promise(resolve => setImmediate(resolve))
  assert.equal((await call('GET', `/${gameId}`)).body.turns.length, 2)

  const resumed = await call('POST', `/${gameId}/resume`, { maxTurns: 3 })
  assert.deepEqual(resumed.body, { gameId, status: 'generating' })
  const busy = await call('POST', `/${gameId}/resume`, {})
  assert.equal(busy.status, 409)
  while (events.filter(([, p]) => p.gameId === gameId && p.stage === 'stopped').length < 2) await new Promise(resolve => setImmediate(resolve))
  assert.equal((await call('GET', `/${gameId}`)).body.turns.length, 3)
  assert.equal((await players.get('adventurer')).record.gamesPlayed, 0, 'no ending yet')
})
