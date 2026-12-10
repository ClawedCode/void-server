const test = require('node:test')
const assert = require('node:assert/strict')
const { createTurnNarrator } = require('../server/services/turn-narrator')
const { createRunStage, PROMPTS_DIR } = require('../server/ai/run-stage')

const WALLET_KEYS = /deposit|wallet|treasure(Amount|Token|Reward)|token|payout/i

const fixture = () => {
  const calls = []
  const state = {
    runStage: async (stage, vars) => {
      calls.push({ stage, vars })
      return '  Generated copy.  '
    }
  }
  const narrator = createTurnNarrator({ runStage: (...args) => state.runStage(...args) })
  const assets = {
    items: { key: { name: 'Key', type: 'key', description: 'An old key' } },
    encounters: {
      sentinel: {
        id: 'sentinel', name: 'Sentinel', type: 'boss', description: 'A guard',
        hp: 12, ac: 10, attacks: ['1d6'], introNarration: 'It wakes.',
        weaknesses: { sword: 'The blade cuts its cables.' }
      }
    }
  }
  const theme = {
    name: 'Catacombs', description: 'An abandoned vault', atmospherePrompt: 'Quiet',
    narrationStyle: { tone: 'eerie', vocabulary: ['dust'], prohibitedWords: ['cozy'] }
  }
  const game = {
    metadata: { gameId: 'game-1', hostPlayerId: 'narrator', playerPlayerId: 'adventurer' },
    map: {
      metadata: { startArea: 'R1' },
      level: {
        areas: {
          R1: { id: 'R1', name: 'Entry', description: 'A dark entry', metadata: {} },
          R2: { id: 'R2', name: 'Vault', description: 'A locked vault', metadata: {} }
        },
        navigation: { R1: { east: 'R2' }, R2: { west: 'R1' } }
      }
    },
    turns: []
  }
  const hero = {
    name: 'Zed', level: 1, hp: { current: 10, max: 20 }, xp: 0,
    inventory: [{ id: 'torch', name: 'Torch', type: 'light_source' }],
    equipment: { weapon: { id: 'sword', name: 'Sword' } }, exploredAreas: []
  }
  const host = { id: 'gm', name: 'Grim Teller', personaPrompt: 'HOST-PERSONA: speak in riddles.' }
  const player = {
    id: 'zed', name: 'Zed', personaPrompt: 'PLAYER-PERSONA: terse and brave.',
    characterDescription: 'A silver-scaled lizardfolk scout'
  }
  const setRunStage = (fn) => { state.runStage = fn }
  return { narrator, calls, assets, theme, game, hero, host, player, setRunStage }
}

test('invitation uses host persona and player name, without deposit data', async () => {
  const f = fixture()
  const result = await f.narrator.invitation({ game: f.game, host: f.host, player: f.player, theme: f.theme })
  assert.deepEqual(result, { text: 'Generated copy.' })
  assert.equal(f.calls[0].stage, 'mudInvitation')
  assert.equal(f.calls[0].vars.hostPersona, 'HOST-PERSONA: speak in riddles.')
  assert.equal(f.calls[0].vars.hostName, 'Grim Teller')
  assert.equal(f.calls[0].vars.playerName, 'Zed')
  assert.equal(f.calls[0].vars.themeDescription, 'An abandoned vault')
  assert.equal(Object.keys(f.calls[0].vars).some(key => WALLET_KEYS.test(key)), false)
})

test('narrator uses host.personaPrompt (no hardcoded persona)', async () => {
  const f = fixture()
  const prompts = []
  const runStage = createRunStage({
    ai: { generate: async (prompt) => { prompts.push(prompt); return 'Copy.' } },
    promptsDir: PROMPTS_DIR
  })
  f.setRunStage(runStage)
  const base = { game: f.game, host: f.host, player: f.player, theme: f.theme, assets: f.assets }
  await f.narrator.invitation(base)
  await f.narrator.openingNarration(base)
  await f.narrator.narration({ ...base, turn: 2, location: f.game.map.level.areas.R1, hero: f.hero, action: 'look', actionResult: {} })
  for (const prompt of prompts) {
    assert.ok(prompt.startsWith('HOST-PERSONA: speak in riddles.'), prompt.slice(0, 80))
    assert.match(prompt, /Zed/)
    assert.doesNotMatch(prompt, /PLAYER-PERSONA/)
  }
  await f.narrator.invitationResponse({ ...base, invitation: { text: 'Come.' } })
  await f.narrator.playerAction({ ...base, hero: f.hero, location: f.game.map.level.areas.R1 })
  await f.narrator.rewriteAction({ player: f.player, action: 'go east', instruction: 'Make it terse' })
  for (const prompt of prompts.slice(3)) {
    assert.match(prompt, /PLAYER-PERSONA: terse and brave\./)
    assert.doesNotMatch(prompt, /HOST-PERSONA/)
  }
  for (const prompt of prompts) assert.doesNotMatch(prompt, /\{\{|@Zed|deposit|wallet/i)
})

test('invitation responses strip persona wrappers and quotes', async () => {
  const f = fixture()
  for (const text of ['"**[Zed]**: Ready."', '@zed: Ready.', '[Zed]: Ready.', '  Ready.  ']) {
    f.setRunStage(async (stage, vars) => { f.calls.push({ stage, vars }); return text })
    assert.equal(await f.narrator.invitationResponse({
      host: f.host, player: f.player, theme: f.theme, invitation: { text: 'Enter.' }
    }), 'Ready.')
  }
  assert.equal(f.calls[0].stage, 'mudInvitationResponse')
  assert.equal(f.calls[0].vars.invitationText, 'Enter.')
  assert.equal(f.calls[0].vars.playerPersona, 'PLAYER-PERSONA: terse and brave.')
  assert.equal(f.calls[0].vars.hostName, 'Grim Teller')
})

test('opening narration returns the active encounter and the exit list', async () => {
  const f = fixture()
  f.game.map.level.areas.R1.metadata.encounters = [{ id: 'sentinel', currentHP: 5 }]
  f.game.invitationResponse = { text: 'Ready.' }
  const result = await f.narrator.openingNarration({ game: f.game, host: f.host, player: f.player, theme: f.theme, assets: f.assets })
  assert.equal(result.narration, 'Generated copy.')
  assert.deepEqual(result.encounter, {
    id: 'sentinel', name: 'Sentinel', description: 'A guard', hp: { current: 5, max: 12 },
    ac: 10, attacks: ['1d6'], attack: { damage: '1d6' }, isBoss: true
  })
  assert.equal(f.calls[0].stage, 'mudOpeningNarration')
  assert.equal(f.calls[0].vars.invitationResponseText, 'Ready.')
  assert.equal(f.calls[0].vars.exits, 'ONLY these directions are valid:\n- EAST')
  assert.equal(f.calls[0].vars.playerCharacterDescription, 'A silver-scaled lizardfolk scout')
})

test('opening narration rejects missing start areas before calling the model', async () => {
  const f = fixture()
  f.game.map.metadata.startArea = 'missing'
  await assert.rejects(
    f.narrator.openingNarration({ game: f.game, host: f.host, player: f.player, theme: f.theme, assets: f.assets }),
    /Start area missing not found/
  )
  assert.equal(f.calls.length, 0)
})

test('player action regeneration excludes the target and later turns from context', async () => {
  const f = fixture()
  f.game.turns = [
    { turn: 1, areaId: 'R1', action: 'look', narration: 'Entry scene' },
    { turn: 2, areaId: 'R2', action: 'move east', narration: 'Future scene' }
  ]
  assert.equal(await f.narrator.playerAction({
    game: f.game, host: f.host, player: f.player, theme: f.theme, assets: f.assets,
    hero: f.hero, location: f.game.map.level.areas.R1, turn: 2
  }), 'Generated copy.')
  const { stage, vars } = f.calls[0]
  assert.equal(stage, 'mudPlayer')
  assert.equal(vars.lastNarration, 'Entry scene')
  assert.equal(vars.recentHistory, 'Turn 1: look\nEntry scene')
  assert.equal(vars.availableExits, '- EAST [NEW]')
  assert.equal(vars.inventory, 'Torch')
  assert.equal(vars.hasLight, 'yes')
  assert.equal(vars.playerPersona, 'PLAYER-PERSONA: terse and brave.')
  assert.equal(vars.hostName, 'Grim Teller')
  assert.equal(vars.playerDead, false)
})

test('player action sees the active encounter in its area', async () => {
  const f = fixture()
  f.game.map.level.areas.R1.metadata.encounters = [{ id: 'sentinel' }]
  await f.narrator.playerAction({
    game: f.game, host: f.host, player: f.player, theme: f.theme, assets: f.assets,
    hero: f.hero, location: f.game.map.level.areas.R1
  })
  assert.deepEqual(f.calls[0].vars.activeEncounter, {
    id: 'sentinel', name: 'Sentinel', description: 'A guard', hp: 12, ac: 10, attacks: '1d6'
  })
  assert.match(f.calls[0].vars.recommendedActions, /attack Sentinel/)
})

test('action rewrites pass custom input and the player persona, returning trimmed text', async () => {
  const f = fixture()
  assert.equal(await f.narrator.rewriteAction({ player: f.player, action: 'go east', instruction: 'Make it terse' }), 'Generated copy.')
  assert.deepEqual(f.calls, [{ stage: 'mudRewriteAction', vars: {
    originalAction: 'go east', customPrompt: 'Make it terse', playerPersona: 'PLAYER-PERSONA: terse and brave.'
  } }])
})

test('turn narration preserves combat, discovery, history and character context', async () => {
  const f = fixture()
  const location = f.game.map.level.areas.R2
  location.metadata.encounters = [{ id: 'sentinel', currentHP: 5 }]
  location.encounterDescription = 'The sentinel towers over you.'
  const actionResult = {
    stateChanges: { itemsGained: [{ name: 'Key', type: 'key', description: 'Old' }] },
    narrationContext: { combat: { encounterNewHP: 5, encounterMaxHP: 12 } },
    rolls: [{ type: 'attack', result: 15, dice: '1d20', rolls: [15], target: 10, success: true }]
  }
  f.game.turns = [
    { turn: 1, areaId: 'R1', action: 'look', narration: 'Entry scene\nWhat do you do?\nOLD MENU' },
    { turn: 2, areaId: 'R2', action: 'future action', narration: 'Future scene' }
  ]
  const result = await f.narrator.narration({
    game: f.game, host: f.host, player: f.player, theme: f.theme, assets: f.assets,
    turn: 2, location, hero: f.hero, action: 'move east', actionResult, corridorTraversed: true
  })
  assert.equal(result.narration, 'Generated copy.')
  assert.equal(result.encounter.id, 'sentinel')
  const { stage, vars } = f.calls[0]
  assert.equal(stage, 'mudNarrator')
  assert.equal(vars.hostPersona, 'HOST-PERSONA: speak in riddles.')
  assert.equal(vars.playerName, 'Zed')
  assert.equal(vars.recentHistory, 'Turn 1: look\nEntry scene')
  assert.equal(vars.currentLocationDescription, location.encounterDescription)
  assert.equal(vars.firstEncounterTurn, true)
  assert.equal(vars.encounterIntroNarration, 'It wakes.')
  assert.equal(vars.advantageReason, 'The blade cuts its cables.')
  assert.equal(vars.itemsSection, '')
  assert.equal(vars.corridorTraversed, true)
  assert.equal(vars.playerCharacterDescription, 'A silver-scaled lizardfolk scout')
  assert.equal(vars.availableExits, 'ONLY these directions are valid:\n- WEST → Entry')
  assert.match(vars.combatRolls, /attack: 15 \(1d20\) vs 10 HIT!/)
  assert.equal(JSON.parse(vars.gameStateJson).turn, 2)
  assert.equal(Object.keys(vars).some(key => WALLET_KEYS.test(key)), false)
})

test('narration without encounters preserves null encounter and loot/rest context', async () => {
  const f = fixture()
  const actionResult = {
    stateChanges: { itemsGained: [{ name: 'Key', type: 'key', description: 'Old' }] },
    narrationContext: { treasureAutoLooted: true, autoRest: { hpBefore: 5, hpAfter: 10, restoreAmount: 5 } }
  }
  const result = await f.narrator.narration({
    game: f.game, host: f.host, player: { ...f.player, characterDescription: '' }, theme: f.theme, assets: f.assets,
    turn: 1, location: f.game.map.level.areas.R1, hero: f.hero, action: 'look', actionResult
  })
  assert.deepEqual(result, { narration: 'Generated copy.', encounter: null })
  const { vars } = f.calls[0]
  assert.match(vars.itemsSection, /TREASURE ROOM AUTO-LOOT/)
  assert.equal(vars.treasureRoomAutoLoot, 'Key')
  assert.equal(vars.hpAfter, 10)
  assert.equal(vars.corridorTraversed, null)
  assert.equal(vars.playerCharacterDescription, null)
})

test('narration hints at hidden items until the room is explored, then lists them', async () => {
  const f = fixture()
  const location = f.game.map.level.areas.R1
  location.metadata.items = [{ id: 'key' }, { id: 'gone', taken: true }]
  const args = { game: f.game, host: f.host, player: f.player, theme: f.theme, assets: f.assets, turn: 2, location, hero: f.hero, action: 'look' }
  await f.narrator.narration({ ...args, actionResult: {} })
  assert.match(f.calls[0].vars.itemsSection, /HIDDEN CONTENT/)
  await f.narrator.narration({ ...args, actionResult: { narrationContext: { exploredRoom: true } } })
  assert.match(f.calls[1].vars.itemsSection, /ITEMS DISCOVERED[\s\S]*- Key \(key\): An old key/)
})

test('provider failures propagate unchanged', async () => {
  const f = fixture()
  const failure = Object.assign(new Error('AI provider unavailable: down'), { status: 503 })
  f.setRunStage(async () => { throw failure })
  await assert.rejects(f.narrator.invitation({ host: f.host, player: f.player, theme: f.theme }), error => error === failure)
})

test('helpers preserve exit filtering and movement parsing', () => {
  const { movementDirection } = require('../server/services/turn-narrator')
  const { getExitDirections } = require('../server/engine/map-helpers')
  assert.deepEqual(getExitDirections('R1', { navigation: { R1: { north: 'R2', secret: 'R3' } } }), ['north'])
  assert.deepEqual(getExitDirections('missing', {}), [])
  assert.deepEqual(getExitDirections('constructor', { navigation: {} }), [])
  assert.equal(movementDirection('Move EAST now'), 'east')
  assert.equal(movementDirection('attack beast'), null)
  assert.equal(movementDirection(null), null)
})
