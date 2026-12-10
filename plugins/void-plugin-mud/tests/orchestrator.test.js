const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const lib = require('../../../server/lib/safe-path')
const { HttpError } = require('../server/lib/json-store')
const { createGameRepository } = require('../server/services/game-repository')
const { createOrchestrator } = require('../server/services/orchestrator')

const GAME = 'mud_void_1'
const passed = () => ({ passed: true, issues: [] })
const failed = (message = 'invalid content') => ({ passed: false, issues: [{ type: 'error', message }] })

// Every file under the game directory with its contents
const snapshot = (dir) => Object.fromEntries(fs.readdirSync(dir, { recursive: true })
  .map(name => path.join(dir, name))
  .filter(file => fs.statSync(file).isFile())
  .map(file => [path.relative(dir, file), fs.readFileSync(file, 'utf8')]))

const deferred = () => {
  let resolve
  const promise = new Promise(r => { resolve = r })
  return { promise, resolve }
}

/**
 * Real repository on a temp dir; narrator, validator, action rules, content, players and the
 * renderer are fakes. With `opening`, turn 1 already exists.
 */
const fixture = async (t, { opening = true, destination = 'R2', hpChange = 0, areaType = 'normal', mapId = null } = {}) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mud-orchestrator-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const dirs = { gamesDir: path.join(root, 'games') }
  const repo = createGameRepository({ dirs, lib })
  await repo.create({
    metadata: {
      gameId: GAME,
      theme: 'void',
      hostPlayerId: 'host',
      playerPlayerId: 'hero',
      generatedAt: new Date().toISOString(),
      mapId,
      turnCount: 0,
      outcome: 'incomplete',
      stopReason: null,
      summary: null,
      resultRecorded: false,
      lastError: null,
      invitation: { publication: null }
    },
    map: {
      metadata: { startArea: 'R1' },
      level: {
        areas: {
          R1: { id: 'R1', name: 'Entrance', type: 'start', metadata: {} },
          R2: { id: 'R2', name: 'Hall', type: areaType, metadata: {} }
        },
        navigation: { R1: { east: 'R2' }, R2: { west: 'R1' } }
      }
    },
    invitationText: 'Enter'
  })

  const events = []
  const calls = []
  const renders = []
  const results = []
  const removedMaps = []
  const libraryMaps = {}
  const narrator = {
    invitationResponse: async () => 'I accept the call',
    openingNarration: async () => ({ narration: 'Welcome to the entrance.', encounter: null }),
    playerAction: async (args) => { calls.push(['playerAction', args]); return 'move east' },
    narration: async (args) => { calls.push(['narration', args]); return { narration: 'You arrive.', encounter: null } },
    rewriteAction: async ({ action, instruction }) => `${action} (${instruction})`
  }
  const validator = {
    validateInvitationResponse: passed,
    validateNarration: passed,
    validatePlayerAction: async () => passed(),
    validateCompleteTurn: async () => passed(),
    hasActiveEncounter: () => false
  }
  const actions = {
    processAction: (action, state) => {
      calls.push(['processAction', action, structuredClone(state.hero)])
      return { newAreaId: destination, stateChanges: { hpChange, xpGained: 10 }, rolls: [] }
    },
    applyStateChanges: (hero, changes) => { hero.hp.current += changes.hpChange || 0 }
  }
  const content = {
    themes: { get: async (id) => ({ id, name: 'Void', atmospherePrompt: 'Empty', narrationStyle: { tone: 'hushed' } }) },
    list: async (kind) => (kind === 'items'
      ? [{ id: 'worn_keyboard', name: 'Heavy Keyboard', type: 'weapon', damage: '1d8', bonus: 2 }]
      : []),
    maps: {
      get: async (id) => {
        if (!Object.hasOwn(libraryMaps, id)) throw new HttpError(404, `Map not found: ${id}`)
        return libraryMaps[id]
      },
      remove: async (id) => { removedMaps.push(id) }
    }
  }
  const players = {
    get: async (id) => ({ id, name: id === 'hero' ? 'Hero' : 'Host', personaPrompt: `${id} persona`, level: 1, xp: 0, stats: {}, equipment: { weapon: null, armor: null, items: [] } }),
    recordResult: async (id, outcome) => { results.push([id, outcome]) }
  }
  const runStage = async (stage, vars) => {
    calls.push(['runStage', stage, vars])
    return stage === 'mudRefine' ? '"refined acceptance"' : 'A celebrated victory.'
  }
  const orchestrator = createOrchestrator({
    repo,
    narrator,
    validator,
    renderer: { saveTurn: async (gameId, n) => { renders.push([gameId, n]) } },
    broadcast: (event, payload) => events.push([event, payload]),
    content,
    players,
    runStage,
    actions,
    log: { info () {}, warn () {}, error () {} }
  })
  const gameDir = path.join(dirs.gamesDir, GAME)

  if (opening) {
    await orchestrator.nextTurn(GAME)
    events.length = 0
    calls.length = 0
    renders.length = 0
  }
  return { orchestrator, repo, narrator, validator, actions, events, calls, renders, results, removedMaps, libraryMaps, gameDir }
}

test('nextTurn without turn 1 composes the invitation response and opening narration', async (t) => {
  const f = await fixture(t, { opening: false })
  const result = await f.orchestrator.nextTurn(GAME)
  assert.equal(result.turn.turn, 1)
  assert.equal(result.turn.action, 'I accept the call')
  assert.equal(result.turn.narration, 'Welcome to the entrance.')
  assert.equal(result.turn.areaId, 'R1')
  assert.equal(result.turn.publication, null)
  assert.equal(result.turn.heroState.name, 'Hero')
  assert.equal(result.turn.heroState.equipment.weapon.damage, '1d8', 'starting weapon comes from the items library')

  const game = await f.repo.load(GAME)
  assert.deepEqual(game.invitationResponse, { text: 'I accept the call' })
  assert.deepEqual(game.openingNarration, { text: 'Welcome to the entrance.' })
  assert.deepEqual(fs.readdirSync(path.join(f.gameDir, 'messages')).sort(),
    ['000001_invitation.md', '000002_invitation_response.md', '000003_opening_narration.md'])
  assert.deepEqual(fs.readdirSync(path.join(f.gameDir, 'turns')), ['turn-1.json'])
  assert.deepEqual(f.renders, [[GAME, 1]])
  assert.deepEqual(f.events.map(([, payload]) => payload.stage), ['invitation-response', 'opening-narration', 'turn-saved'])
})

test('turn 1 refines an invalid invitation response once and removes surrounding quotes', async (t) => {
  const f = await fixture(t, { opening: false })
  let validations = 0
  f.validator.validateInvitationResponse = () => (++validations === 1 ? failed('too long') : passed())
  const result = await f.orchestrator.nextTurn(GAME)
  assert.equal(validations, 2)
  assert.equal(result.turn.action, 'refined acceptance')
  const refine = f.calls.find(([kind, stage]) => kind === 'runStage' && stage === 'mudRefine')
  assert.equal(refine[2].issue, 'too long')
})

test('turn 1 stops with 502 and writes nothing when the response stays invalid', async (t) => {
  const f = await fixture(t, { opening: false })
  f.validator.validateInvitationResponse = () => failed()
  const before = snapshot(f.gameDir)
  await assert.rejects(f.orchestrator.nextTurn(GAME), { status: 502, message: /Invitation response validation failed/ })
  assert.deepEqual(snapshot(f.gameDir), before)

  f.validator.validateInvitationResponse = passed
  f.validator.validateNarration = () => failed()
  await assert.rejects(f.orchestrator.nextTurn(GAME), { status: 502, message: /Opening narration validation failed/ })
  assert.deepEqual(snapshot(f.gameDir), before)
  assert.equal(f.events.at(-1)[1].stage, 'failed')
})

test('next turn narrates the destination and keeps input and resulting hero states apart', async (t) => {
  const f = await fixture(t, { hpChange: -5 })
  const result = await f.orchestrator.nextTurn(GAME)
  const turn = result.turn
  assert.equal(turn.turn, 2)
  assert.equal(turn.areaId, 'R2')
  assert.equal(turn.location, 'Hall')
  assert.equal(turn.heroState.hp.current, 20)
  assert.equal(turn.heroStateAfter.hp.current, 15)
  assert.equal(turn.publication, null)

  const narration = f.calls.find(([kind]) => kind === 'narration')[1]
  assert.equal(narration.location.id, 'R2')
  assert.equal(narration.turn, 2)
  assert.equal(narration.player.name, 'Hero')
  assert.equal(narration.host.personaPrompt, 'host persona')
  assert.deepEqual(narration.turns.map(t => t.turn), [1])

  const game = await f.repo.load(GAME)
  assert.equal(game.turns[0].heroState.hp.current, 20, 'turn 1 untouched')
  assert.deepEqual(f.renders, [[GAME, 2]])

  // The next turn starts from the hero after turn 2
  await f.orchestrator.nextTurn(GAME)
  const third = (await f.repo.load(GAME)).turns[2]
  assert.equal(third.turn, 3)
  assert.equal(third.heroState.hp.current, 15)
  assert.equal(third.heroStateAfter.hp.current, 10)
})

test('nextTurn leaves game untouched when narrator returns garbage', async (t) => {
  const f = await fixture(t)
  const before = snapshot(f.gameDir)
  f.narrator.narration = async () => ({ narration: '', encounter: null })
  await assert.rejects(f.orchestrator.nextTurn(GAME), { status: 502, message: /empty narration/ })

  f.narrator.narration = async () => ({ narration: '   ' })
  await assert.rejects(f.orchestrator.nextTurn(GAME), { status: 502 })

  f.narrator.playerAction = async () => ''
  await assert.rejects(f.orchestrator.nextTurn(GAME), { status: 502, message: /empty player action/ })

  assert.deepEqual(snapshot(f.gameDir), before)
  assert.equal((await f.repo.load(GAME)).turns.length, 1)
  assert.deepEqual(f.renders, [])
})

test('concurrent nextTurn on same game returns 409', async (t) => {
  const f = await fixture(t)
  const gate = deferred()
  const entered = deferred()
  f.narrator.narration = async () => {
    entered.resolve()
    await gate.promise
    return { narration: 'You arrive.', encounter: null }
  }
  const first = f.orchestrator.nextTurn(GAME)
  await entered.promise
  await assert.rejects(f.orchestrator.nextTurn(GAME), { status: 409, message: 'Game is busy' })
  await assert.rejects(f.orchestrator.deleteGame(GAME), { status: 409 })
  gate.resolve()
  assert.equal((await first).turn.turn, 2)
  assert.deepEqual(fs.readdirSync(path.join(f.gameDir, 'turns')).sort(), ['turn-1.json', 'turn-2.json'])
  // Released: the next caller gets through
  assert.equal((await f.orchestrator.nextTurn(GAME)).turn.turn, 3)
})

test('an invalid generated action stops the turn before anything is processed', async (t) => {
  const f = await fixture(t)
  const before = snapshot(f.gameDir)
  f.validator.validatePlayerAction = async () => failed('cannot go west')
  await assert.rejects(f.orchestrator.nextTurn(GAME), { status: 502, message: /Turn 2 action validation failed: cannot go west/ })
  assert.equal(f.calls.some(([kind]) => kind === 'processAction'), false)
  assert.deepEqual(snapshot(f.gameDir), before)
})

test('a narration that fails validation is saved and reported; complete-turn validation is advisory', async (t) => {
  const f = await fixture(t)
  f.validator.validateNarration = () => failed('mentions a north exit')
  f.validator.validateCompleteTurn = async () => failed('repetitive')
  const result = await f.orchestrator.nextTurn(GAME)
  assert.equal(result.turn.turn, 2)
  assert.equal(result.validation.narration.passed, false)
  assert.equal(result.validation.complete.passed, false)
  assert.equal((await f.repo.load(GAME)).turns.length, 2)
})

for (const [options, outcome, stopReason] of [
  [{ hpChange: -20 }, 'death', 'Hero died'],
  [{ areaType: 'exit' }, 'victory', 'Reached exit - Victory!'],
  [{ areaType: 'boss' }, 'victory', 'Defeated boss - Victory!']
]) {
  test(`ending: ${stopReason} sets the outcome and records the player result`, async (t) => {
    const f = await fixture(t, options)
    const result = await f.orchestrator.nextTurn(GAME)
    assert.equal(result.outcome, outcome)
    assert.equal(result.stopReason, stopReason)

    const metadata = await f.repo.readMetadata(GAME)
    assert.equal(metadata.outcome, outcome)
    assert.equal(metadata.stopReason, stopReason)
    assert.equal(metadata.resultRecorded, true)
    assert.deepEqual(f.results, [['hero', { victory: outcome === 'victory', xp: 10 }]])
    assert.deepEqual(f.events.slice(-2).map(([, payload]) => payload.stage), ['turn-saved', 'complete'])

    const summaryCall = f.calls.find(([kind, stage]) => kind === 'runStage' && stage === 'mudAdventureSummary')
    if (outcome === 'victory') {
      assert.equal(metadata.summary, 'A celebrated victory.')
      const vars = summaryCall[2]
      assert.equal(vars.totalTurns, 2)
      assert.equal(vars.playerName, 'Hero')
      assert.equal(vars.themeName, 'Void')
      assert.equal(vars.tone, 'hushed')
      assert.equal(vars.totalXp, 10)
      assert.equal(vars.areasExplored, 2)
      assert.equal(vars.totalAreas, 2)
      assert.equal(vars.fullClear, true)
    } else {
      assert.equal(metadata.summary, null)
      assert.equal(summaryCall, undefined)
    }

    await assert.rejects(f.orchestrator.nextTurn(GAME), { status: 409, message: /Game is over/ })
  })
}

test('a failing adventure summary leaves the game untouched', async (t) => {
  const f = await fixture(t, { areaType: 'exit' })
  const before = snapshot(f.gameDir)
  const orchestrator = createOrchestrator({
    repo: f.repo,
    narrator: f.narrator,
    validator: f.validator,
    content: { themes: { get: async (id) => ({ id }) }, list: async () => [] },
    players: { get: async (id) => ({ id, name: id }), recordResult: async () => { throw new Error('must not record') } },
    runStage: async () => { throw new HttpError(503, 'AI provider unavailable: down') },
    actions: f.actions
  })
  await assert.rejects(orchestrator.nextTurn(GAME), { status: 503 })
  assert.deepEqual(snapshot(f.gameDir), before)
})

test('deleting turn n rewinds to n-1', async (t) => {
  const f = await fixture(t, { hpChange: -5 })
  await f.orchestrator.nextTurn(GAME)
  await f.orchestrator.nextTurn(GAME)
  assert.equal((await f.repo.load(GAME)).turns.length, 3)

  const result = await f.orchestrator.deleteTurns(GAME, '2')
  assert.equal(result.remainingTurns, 1)
  const game = await f.repo.load(GAME)
  assert.deepEqual(game.turns.map(t => t.turn), [1])
  assert.equal(game.metadata.turnCount, 1)
  assert.equal(fs.existsSync(path.join(f.gameDir, 'messages', '000004_turn_2_action.md')), false)
  assert.equal(f.events.at(-1)[1].stage, 'turns-deleted')

  // Play continues from turn 1's state
  const replay = await f.orchestrator.nextTurn(GAME)
  assert.equal(replay.turn.turn, 2)
  assert.equal(replay.turn.heroState.hp.current, 20)
  await assert.rejects(f.orchestrator.deleteTurns(GAME, 0), { status: 400 })
})

test('regenerating a turn uses the state before it and keeps its number', async (t) => {
  const f = await fixture(t, { hpChange: -5 })
  await f.orchestrator.nextTurn(GAME)
  await f.orchestrator.nextTurn(GAME)
  f.calls.length = 0

  const regenerated = await f.orchestrator.generateNarration(GAME, { turn: 2, playerAction: 'move east carefully' })
  assert.equal(regenerated.turn, 2)
  assert.equal(regenerated.action, 'move east carefully')
  assert.equal(regenerated.heroState.hp.current, 20)
  assert.deepEqual(f.calls.find(([kind]) => kind === 'narration')[1].turns.map(t => t.turn), [1])
  assert.equal(f.calls.some(([kind]) => kind === 'playerAction'), false)
  assert.deepEqual((await f.repo.load(GAME)).turns.map(t => t.turn), [1, 2, 3])

  // An empty playerAction asks the AI for a fresh one
  await f.orchestrator.generateNarration(GAME, { turn: 2, playerAction: '' })
  assert.equal(f.calls.filter(([kind]) => kind === 'playerAction').length, 1)

  const rolled = await f.orchestrator.regenerateNarration(GAME, { turn: 2, rolls: [{ type: 'Player Attack', result: 20 }] })
  assert.deepEqual(rolled.rolls, [{ type: 'Player Attack', result: 20 }])
  assert.equal(rolled.action, 'move east', 'keeps the action of the turn it regenerates')
  await assert.rejects(f.orchestrator.regenerateNarration(GAME, { turn: 9 }), { status: 404 })
  await assert.rejects(f.orchestrator.generateNarration(GAME, { turn: 7 }), { status: 400 })
})

test('generateNarration without a turn plays the next turn with the given action', async (t) => {
  const f = await fixture(t)
  const turn = await f.orchestrator.generateNarration(GAME, { playerAction: 'move east' })
  assert.equal(turn.turn, 2)
  assert.equal(f.calls.some(([kind]) => kind === 'playerAction'), false)
  await assert.rejects(f.orchestrator.generateNarration(GAME, { playerAction: 42 }), { status: 400 })
})

test('generateAction returns a suggestion without writing', async (t) => {
  const f = await fixture(t)
  const before = snapshot(f.gameDir)
  assert.deepEqual(await f.orchestrator.generateAction(GAME), { turn: 2, action: 'move east', areaId: 'R1', location: 'Entrance' })
  const first = await f.orchestrator.generateAction(GAME, { turn: 1 })
  assert.equal(first.action, 'I accept the call')
  assert.deepEqual(snapshot(f.gameDir), before)
})

test('rewriteAction uses the player record and requires both fields', async (t) => {
  const f = await fixture(t)
  assert.deepEqual(await f.orchestrator.rewriteAction(GAME, { action: 'go', instruction: 'be bold' }), { action: 'go (be bold)' })
  await assert.rejects(f.orchestrator.rewriteAction(GAME, { action: 'go' }), { status: 400 })
})

test('saving an edited turn recomputes the hero after it', async (t) => {
  const f = await fixture(t)
  await f.orchestrator.nextTurn(GAME)
  const saved = await f.orchestrator.saveTurn(GAME, '2', { narration: 'Edited.', stateChanges: { hpChange: -3 }, _internal: true })
  assert.equal(saved.narration, 'Edited.')
  assert.equal(saved.heroStateAfter.hp.current, 17)
  assert.equal(Object.hasOwn(saved, '_internal'), false)
  assert.equal(fs.readFileSync(path.join(f.gameDir, 'messages', '000005_turn_2_narration.md'), 'utf8'), 'Edited.')
  await assert.rejects(f.orchestrator.saveTurn(GAME, 5, { narration: 'gap' }), { status: 400 })
  await assert.rejects(f.orchestrator.saveTurn(GAME, 2, { narration: '' }), { status: 400 })
})

test('invitation response and opening narration are edited separately and form turn 1 together', async (t) => {
  const f = await fixture(t, { opening: false })
  const response = await f.orchestrator.generateInvitationResponse(GAME)
  assert.equal(response.text, 'I accept the call')
  assert.equal((await f.repo.load(GAME)).turns.length, 0)

  const opening = await f.orchestrator.generateOpeningNarration(GAME)
  assert.equal(opening.text, 'Welcome to the entrance.')
  let game = await f.repo.load(GAME)
  assert.equal(game.turns[0].action, 'I accept the call')

  await f.orchestrator.setOpeningNarration(GAME, 'A new opening.')
  await f.orchestrator.setInvitationResponse(GAME, 'Count me in!')
  await f.orchestrator.setInvitation(GAME, 'A fresh invitation')
  game = await f.repo.load(GAME)
  assert.equal(game.turns[0].narration, 'A new opening.')
  assert.equal(game.turns[0].action, 'Count me in!')
  assert.equal(game.invitation.text, 'A fresh invitation')
  assert.equal(game.openingNarration.text, 'A new opening.')

  await f.orchestrator.nextTurn(GAME)
  await f.orchestrator.deleteOpeningNarration(GAME)
  game = await f.repo.load(GAME)
  assert.deepEqual(game.turns, [])
  assert.equal(game.openingNarration, null)
  assert.deepEqual(game.invitationResponse, { text: 'Count me in!' })

  await f.orchestrator.deleteInvitationResponse(GAME)
  game = await f.repo.load(GAME)
  assert.equal(game.invitationResponse, null)
  assert.equal(game.invitation.text, 'A fresh invitation')
  await assert.rejects(f.orchestrator.setInvitation(GAME, ''), { status: 400 })
})

test('missing source or destination areas are reported', async (t) => {
  const f = await fixture(t, { destination: 'missing' })
  await assert.rejects(f.orchestrator.nextTurn(GAME), { status: 409, message: /Destination area missing not found in map level/ })
  const turnFile = path.join(f.gameDir, 'turns', 'turn-1.json')
  fs.writeFileSync(turnFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(turnFile, 'utf8')), areaId: 'gone' }))
  await assert.rejects(f.orchestrator.nextTurn(GAME), { status: 409, message: /Area gone not found in map level/ })
})

test('resume fills the missing prelude and plays until an ending', async (t) => {
  const f = await fixture(t, { opening: false, areaType: 'exit' })
  const result = await f.orchestrator.resume(GAME, { maxTurns: 5 })
  assert.deepEqual(result, { gameId: GAME, turnCount: 2, stopReason: 'Reached exit - Victory!' })
  assert.deepEqual(f.events.map(([, payload]) => payload.stage),
    ['invitation-response', 'opening-narration', 'turn-saved', 'action', 'narration', 'turn-saved', 'complete'])
  for (const [event, payload] of f.events) {
    assert.equal(event, 'game:progress')
    assert.deepEqual(Object.keys(payload).sort(), ['gameId', 'stage', 'turn'])
  }

  // Already over: nothing more is generated
  assert.deepEqual(await f.orchestrator.resume(GAME), { gameId: GAME, turnCount: 2, stopReason: 'Reached exit - Victory!' })
})

test('resume stops at maxTurns or at a narration that fails validation', async (t) => {
  const f = await fixture(t)
  assert.deepEqual(await f.orchestrator.resume(GAME, { maxTurns: 3 }), { gameId: GAME, turnCount: 3, stopReason: 'Turn limit reached' })
  assert.equal(f.events.at(-1)[1].stage, 'stopped')

  f.validator.validateNarration = () => failed('mentions a north exit')
  const stopped = await f.orchestrator.resume(GAME, { maxTurns: 10 })
  assert.equal(stopped.turnCount, 4)
  assert.match(stopped.stopReason, /Turn 4 narration validation failed: mentions a north exit/)
  assert.match((await f.repo.readMetadata(GAME)).lastError, /Turn 4 narration validation failed/)
})

test('resume records the error of a failed run', async (t) => {
  const f = await fixture(t)
  f.narrator.narration = async () => { throw new HttpError(503, 'AI provider unavailable: offline') }
  await assert.rejects(f.orchestrator.resume(GAME), { status: 503 })
  assert.equal((await f.repo.readMetadata(GAME)).lastError, 'AI provider unavailable: offline')
  assert.equal(f.events.at(-1)[1].stage, 'failed')
})

test('startResume answers at once and rejects a second start while running', async (t) => {
  const f = await fixture(t)
  const gate = deferred()
  f.narrator.narration = async () => {
    await gate.promise
    return { narration: 'You arrive.', encounter: null }
  }
  assert.deepEqual(await f.orchestrator.startResume(GAME, { maxTurns: 2 }), { gameId: GAME, status: 'generating' })
  await assert.rejects(f.orchestrator.startResume(GAME), { status: 409, message: 'Game is busy' })
  await assert.rejects(f.orchestrator.startResume('mud_missing'), { status: 404 })
  gate.resolve()
  while (f.events.at(-1)?.[1].stage !== 'stopped') await new Promise(resolve => setImmediate(resolve))
  assert.equal((await f.repo.load(GAME)).turns.length, 2)
})

test('deleting a game removes the library map generated for it only', async (t) => {
  const f = await fixture(t, { mapId: `${GAME}_map` })
  f.libraryMaps[`${GAME}_map`] = { id: `${GAME}_map`, tags: ['generated', 'game-instance'], sourceGameId: GAME }
  await f.orchestrator.deleteGame(GAME)
  assert.deepEqual(f.removedMaps, [`${GAME}_map`])
  assert.equal(fs.existsSync(f.gameDir), false)
  assert.equal(f.events.at(-1)[1].stage, 'deleted')

  const other = await fixture(t, { mapId: 'catacombs' })
  other.libraryMaps.catacombs = { id: 'catacombs', tags: ['saved'] }
  await other.orchestrator.deleteGame(GAME)
  assert.deepEqual(other.removedMaps, [])
})

test('updateArea edits the map under the game lock', async (t) => {
  const f = await fixture(t)
  const result = await f.orchestrator.updateArea(GAME, 'R2', { description: 'A brighter hall.' })
  assert.equal(result.area.description, 'A brighter hall.')
  assert.equal((await f.repo.load(GAME)).map.level.areas.R2.description, 'A brighter hall.')
  await assert.rejects(f.orchestrator.updateArea(GAME, '../R2', {}), { status: 400 })
  await assert.rejects(f.orchestrator.updateArea(GAME, '__proto__', {}), { status: 404 })
})
