// Steps games forward: invitation response and opening narration (turn 1), then one player
// action + DM narration per turn, validation, endings and the adventure summary. Every
// game-scoped operation holds an exclusive per-game lock, so a second caller gets 409.
// AI output is checked before anything is written: an empty reply leaves the game untouched.
const actionProcessor = require('../engine/action-processor')
const { getArea } = require('../engine/map-helpers')
const { extractDiscoveryState } = require('../engine/discovery-tracker')
const { HttpError, assertSafeId, withLock, isLocked } = require('../lib/json-store')
const { mapAtTurn, messageName } = require('./game-repository')
const { createHero } = require('./game-factory')
const { movementDirection } = require('./turn-narrator')

const REFINE_INSTRUCTIONS = 'Maximum length: 280 characters. Remove any persona names or formatting markers.'
const EMPTY_CHANGES = Object.freeze({
  hpChange: 0,
  xpGained: 0,
  levelUp: false,
  itemsGained: [],
  itemsUsed: [],
  encounterDefeated: null,
  encounterFled: false,
  movedTo: null,
  encounterDamage: 0
})
const ASSET_KINDS = ['items', 'encounters', 'locations', 'clues']
const NO_RENDERER = { saveTurn: async () => null }

const busy = () => new HttpError(409, 'Game is busy')

const requireText = (text, what) => {
  if (typeof text !== 'string' || !text.trim()) throw new HttpError(502, `AI returned an empty ${what}`)
  return text.trim()
}

const requireBodyText = (text, field) => {
  if (typeof text !== 'string' || !text.trim()) throw new HttpError(400, `${field} is required`)
  return text
}

const turnNumber = (value, label = 'turn') => {
  const n = typeof value === 'string' ? Number(value) : value
  if (!Number.isInteger(n) || n < 1) throw new HttpError(400, `${label} must be an integer >= 1`)
  return n
}

const errorsOf = (validation) => validation.issues.filter(issue => issue.type === 'error').map(issue => issue.message).join('; ')
const stripQuotes = (text) => (text.length > 1 && text.startsWith('"') && text.endsWith('"') ? text.slice(1, -1) : text)
const findTurn = (game, n) => game.turns.find(t => t.turn === n) || null
const lastTurnNumber = (game) => game.turns.at(-1)?.turn ?? 0
const heroAfter = (turn) => structuredClone(turn.heroStateAfter || turn.heroState)
const totalXp = (turns) => turns.reduce((sum, t) => sum + (t.stateChanges?.xpGained || 0), 0)
const keyedById = (entries) => Object.fromEntries(entries.filter(e => e && e.id).map(e => [e.id, e]))

const assertPlaying = (game) => {
  if (game.metadata.outcome && game.metadata.outcome !== 'incomplete') {
    throw new HttpError(409, `Game is over (${game.metadata.outcome})`)
  }
}

/**
 * @param {object} deps
 * @param {object} deps.repo - game repository
 * @param {object} deps.narrator - turn narrator
 * @param {object} deps.validator - rule/LLM validator
 * @param {{ saveTurn: (gameId: string, n: number) => Promise<unknown> }} [deps.renderer] - turn-card renderer; no-op by default
 * @param {(event: string, payload: object) => void} [deps.broadcast]
 * @param {object} deps.content - content service (themes, assets, maps)
 * @param {object} deps.players - player service
 * @param {(stage: string, vars: object) => Promise<string|object>} deps.runStage
 * @param {object} [deps.actions] - action processor
 * @param {{ info: Function, warn: Function, error: Function }} [deps.log]
 */
const createOrchestrator = ({
  repo,
  narrator,
  validator,
  renderer = NO_RENDERER,
  broadcast = () => {},
  content,
  players,
  runStage,
  actions = actionProcessor,
  log = console
}) => {
  const progress = (gameId, stage, turn = null) => broadcast('game:progress', { gameId, stage, turn })

  // Runs fn while holding the game's lock; a held lock rejects with 409 instead of queueing
  const gameLock = (gameId) => `mud:game:${gameId}`
  const exclusive = (gameId, fn) => withLock(gameLock(assertSafeId(gameId, 'game id')), fn, { exclusive: true })

  // Generation that fails is announced (payload stays small: the caller gets the error itself)
  const tracked = (gameId, fn) => exclusive(gameId, () => fn().catch(err => {
    progress(gameId, 'failed')
    throw err
  }))

  const optionalPlayer = (id) => (id
    ? players.get(id).catch(err => {
      if (err.status === 404) return null
      throw err
    })
    : null)

  const loadAssets = async () => {
    const lists = await Promise.all(ASSET_KINDS.map(kind => content.list(kind)))
    return Object.fromEntries(ASSET_KINDS.map((kind, i) => [kind, keyedById(lists[i])]))
  }

  const loadTheme = (id) => content.themes.get(id).catch(err => {
    if (err.status === 404) return { id, name: id }
    throw err
  })

  const loadContext = async (gameId) => {
    const game = await repo.load(gameId)
    const [theme, assets, host, player] = await Promise.all([
      loadTheme(game.metadata.theme),
      loadAssets(),
      optionalPlayer(game.metadata.hostPlayerId),
      optionalPlayer(game.metadata.playerPlayerId)
    ])
    return { gameId, game, theme, assets, host, player }
  }

  const render = (gameId, n) => Promise.resolve()
    .then(() => renderer.saveTurn(gameId, n))
    .catch(err => log.warn(`Render of ${gameId} turn ${n} failed: ${err.message}`))

  // ===== composing AI text (nothing is written here) =====

  // Invitation response, refined once through mudRefine when it breaks a rule
  const composeInvitationResponse = async ({ game, host, player, theme }) => {
    const first = requireText(await narrator.invitationResponse({ game, host, player, theme, invitation: game.invitation }), 'invitation response')
    const validation = validator.validateInvitationResponse(first)
    if (validation.passed) return { text: first, validation }
    const refined = await runStage('mudRefine', { originalContent: first, issue: errorsOf(validation), instructions: REFINE_INSTRUCTIONS })
    const text = stripQuotes(requireText(refined, 'refined invitation response'))
    return { text, validation: validator.validateInvitationResponse(text) }
  }

  const composeOpeningNarration = async ({ game, host, player, theme, assets }, responseText) => {
    const withResponse = responseText ? { ...game, invitationResponse: { text: responseText } } : game
    const { narration, encounter } = await narrator.openingNarration({ game: withResponse, host, player, theme, assets })
    const text = requireText(narration, 'opening narration')
    const startAreaId = game.map.metadata.startArea
    const validation = validator.validateNarration(
      text, startAreaId, game.map, validator.hasActiveEncounter(startAreaId, game.map, null), null, null, { isOpeningNarration: true })
    return { text, encounter: encounter || null, validation }
  }

  // State the player sees before acting on turn n (n >= 2)
  const prepareTurn = ({ game }, n) => {
    const previous = findTurn(game, n - 1)
    if (!previous) throw new HttpError(409, `Turn ${n - 1} must exist before turn ${n}`)
    const map = mapAtTurn(game, n - 1)
    const areaId = previous.areaId || map.metadata.startArea
    const location = getArea(areaId, map.level)
    if (!location) throw new HttpError(409, `Area ${areaId} not found in map level`)
    return { n, previous, map, areaId, location, hero: heroAfter(previous), history: game.turns.filter(t => t.turn < n) }
  }

  const inventAction = async ({ game, host, player, theme, assets }, prep) => requireText(await narrator.playerAction({
    game: { ...game, map: prep.map, turns: prep.history },
    host,
    player,
    theme,
    assets,
    hero: structuredClone(prep.hero),
    location: prep.location,
    turn: prep.n
  }), 'player action')

  // Applies the action to the map and hero, then narrates the destination
  const resolveTurn = async ({ game, host, player, theme, assets }, prep, action) => {
    const { n, previous, map, areaId, hero, history } = prep
    const acting = structuredClone(hero)
    const lastEnemyAttack = previous.rolls?.find(r => r.attackName)?.attackName || null
    const result = actions.processAction(action, { hero: acting, currentAreaId: areaId, lastEnemyAttack }, map, assets)
    const newAreaId = result.newAreaId || areaId
    const destination = getArea(newAreaId, map.level)
    if (!destination) throw new HttpError(409, `Destination area ${newAreaId} not found in map level`)

    const { narration, encounter } = await narrator.narration({
      game: { ...game, map },
      host,
      player,
      theme,
      assets,
      turn: n,
      location: destination,
      hero: structuredClone(hero),
      action,
      actionResult: result,
      turns: history,
      corridorTraversed: result.corridorTraversed || false
    })
    const text = requireText(narration, 'narration')
    actions.applyStateChanges(acting, result.stateChanges)

    return {
      turn: n,
      location: destination.name,
      locationName: destination.locationName || destination.name,
      locationId: destination.id || newAreaId,
      areaId: newAreaId,
      action,
      narration: text,
      rolls: result.rolls || [],
      stateChanges: result.stateChanges,
      heroState: hero,
      heroStateAfter: acting,
      discoveryState: extractDiscoveryState(map),
      encounter: encounter || null,
      publication: null
    }
  }

  // Turn 1: the invitation response (action) and opening narration at the start area
  const turnOne = ({ game, player, assets }, { action, narration, encounter }) => {
    const existing = findTurn(game, 1)
    if (existing) return { ...existing, action, narration, encounter: encounter === undefined ? existing.encounter : encounter }
    const startAreaId = game.map.metadata.startArea
    const start = getArea(startAreaId, game.map.level)
    const hero = createHero(player, assets.items)
    return {
      turn: 1,
      location: start?.name || 'Unknown',
      locationName: start?.locationName || start?.name || 'Unknown',
      locationId: start?.id || startAreaId,
      areaId: startAreaId,
      action,
      narration,
      rolls: [],
      stateChanges: { ...EMPTY_CHANGES },
      heroState: hero,
      heroStateAfter: structuredClone(hero),
      encounter: encounter ?? null,
      discoveryState: extractDiscoveryState(game.map),
      publication: null
    }
  }

  // ===== endings =====

  const endingOf = (turn, map) => {
    const after = turn.heroStateAfter || turn.heroState
    if (after?.hp?.current <= 0) return { outcome: 'death', stopReason: 'Hero died' }
    if (turn.stateChanges?.adventureComplete) return { outcome: 'victory', stopReason: 'Adventure complete - Victory!' }
    const area = getArea(turn.areaId, map.level)
    if (area?.type === 'exit') return { outcome: 'victory', stopReason: 'Reached exit - Victory!' }
    if (area?.type === 'boss' && !validator.hasActiveEncounter(turn.areaId, map, turn.discoveryState)) {
      return { outcome: 'victory', stopReason: 'Defeated boss - Victory!' }
    }
    return null
  }

  const summarize = async ({ host, player, theme, assets }, turns, map) => {
    const finalTurn = turns.at(-1)
    const finalHero = finalTurn.heroStateAfter || finalTurn.heroState || {}
    const startingLevel = turns[0]?.heroState?.level ?? 1
    const finalLevel = finalHero.level ?? startingLevel
    const defeated = turns.map(t => t.stateChanges?.encounterDefeated).filter(Boolean)
    const boss = defeated
      .map(id => (Object.hasOwn(assets.encounters, id) ? assets.encounters[id] : null))
      .find(encounter => encounter?.type === 'boss')
    const areas = map.level?.areas || {}
    const visited = [...new Set(turns.map(t => t.areaId).filter(Boolean))]
    const items = turns.flatMap(t => t.stateChanges?.itemsGained || []).map(item => item?.name).filter(Boolean)
    const totalAreas = Object.keys(areas).length
    const summary = await runStage('mudAdventureSummary', {
      hostPersona: host?.personaPrompt || '',
      playerName: player?.name || finalHero.name || 'the adventurer',
      themeName: theme.name || theme.id,
      atmospherePrompt: theme.atmospherePrompt || '',
      tone: theme.narrationStyle?.tone || '',
      totalTurns: turns.length,
      finalLevel,
      startingLevel,
      totalXp: totalXp(turns),
      encountersDefeated: defeated.length,
      areasExplored: visited.length,
      totalAreas,
      leveledUp: finalLevel > startingLevel,
      bossDefeated: Boolean(boss),
      bossName: boss?.name || '',
      treasureFound: visited.some(id => Object.hasOwn(areas, id) && areas[id].type === 'treasure'),
      fullClear: totalAreas > 0 && visited.length >= totalAreas,
      itemsCollected: items.length ? items.map(name => `- ${name}`).join('\n') : 'None',
      adventureSummary: turns.map(t => `Turn ${t.turn}: ${t.action}\n${(t.narration || '').slice(0, 400)}`).join('\n\n')
    })
    return requireText(summary, 'adventure summary')
  }

  /**
   * Saves a turn and renders it. When it is the latest turn its ending decides the game's
   * outcome; a victory gets the adventure summary (written before anything is saved) and the
   * player's record counts the game once.
   */
  const commitTurn = async (ctx, turn) => {
    const { gameId, game, player } = ctx
    const isLatest = turn.turn >= lastTurnNumber(game)
    const turns = [...game.turns.filter(t => t.turn < turn.turn), turn]
    const map = mapAtTurn({ map: game.map, turns: [turn] }, turn.turn)
    const ending = isLatest ? endingOf(turn, map) : null
    const patch = !isLatest ? {} : ending
      ? { ...ending, summary: ending.outcome === 'victory' ? await summarize(ctx, turns, map) : null }
      : { outcome: 'incomplete', stopReason: null, summary: null }
    const recordFor = ending && player && !game.metadata.resultRecorded ? player.id : null
    if (recordFor) patch.resultRecorded = true

    const saved = await repo.saveTurn(gameId, turn, patch)
    if (recordFor) await players.recordResult(recordFor, { victory: ending.outcome === 'victory', xp: totalXp(turns) })
    progress(gameId, 'turn-saved', turn.turn)
    if (ending) progress(gameId, 'complete', turn.turn)
    await render(gameId, turn.turn)
    return { turn: saved, ending }
  }

  // Stores invitation response and/or opening narration; once both exist they form turn 1
  const savePrelude = async (ctx, { response, opening, encounter }) => {
    const { gameId, game } = ctx
    const action = response ?? game.invitationResponse?.text ?? null
    const narration = opening ?? game.openingNarration?.text ?? null
    if (action !== null && narration !== null) return (await commitTurn(ctx, turnOne(ctx, { action, narration, encounter }))).turn
    if (response != null) await repo.writeMessage(gameId, messageName(1, 'action'), response)
    if (opening != null) await repo.writeMessage(gameId, messageName(1, 'narration'), opening)
    return null
  }

  // ===== automatic play =====

  // Turn 1 from whatever prelude text exists, composing (and validating) the rest
  const playPrelude = async (ctx) => {
    const { gameId, game } = ctx
    progress(gameId, 'invitation-response', 1)
    const response = game.invitationResponse
      ? { text: game.invitationResponse.text, validation: null }
      : await composeInvitationResponse(ctx)
    if (response.validation && !response.validation.passed) {
      throw new HttpError(502, `Invitation response validation failed: ${errorsOf(response.validation)}`)
    }
    progress(gameId, 'opening-narration', 1)
    const opening = game.openingNarration
      ? { text: game.openingNarration.text, encounter: undefined, validation: null }
      : await composeOpeningNarration(ctx, response.text)
    if (opening.validation && !opening.validation.passed) {
      throw new HttpError(502, `Opening narration validation failed: ${errorsOf(opening.validation)}`)
    }
    const turn = await savePrelude(ctx, { response: response.text, opening: opening.text, encounter: opening.encounter })
    return { gameId, turn, validation: { action: response.validation, narration: opening.validation }, outcome: 'incomplete', stopReason: null }
  }

  // One automatic step: turn 1 when missing, else a generated and validated next turn
  const step = async (gameId) => {
    const ctx = await loadContext(gameId)
    assertPlaying(ctx.game)
    if (!findTurn(ctx.game, 1)) return playPrelude(ctx)

    const n = lastTurnNumber(ctx.game) + 1
    const prep = prepareTurn(ctx, n)
    progress(gameId, 'action', n)
    const action = await inventAction(ctx, prep)
    const actionValidation = await validator.validatePlayerAction(
      action, prep.areaId, prep.map,
      validator.hasActiveEncounter(prep.areaId, prep.map, prep.previous.discoveryState),
      prep.hero.hp.current)
    if (!actionValidation.passed) throw new HttpError(502, `Turn ${n} action validation failed: ${errorsOf(actionValidation)}`)

    progress(gameId, 'narration', n)
    const turn = await resolveTurn(ctx, prep, action)
    const turnMap = mapAtTurn({ map: ctx.game.map, turns: [turn] }, n)
    const encounterAfter = validator.hasActiveEncounter(turn.areaId, turnMap, turn.discoveryState)
    const narrationValidation = validator.validateNarration(
      turn.narration, turn.areaId, turnMap, encounterAfter, movementDirection(action), turn.stateChanges)
    // Advisory: saved either way, reported to the caller
    const defeated = Boolean(turn.stateChanges?.encounterDefeated)
    const completeValidation = await validator.validateCompleteTurn(
      { playerAction: action, narration: turn.narration },
      prep.history.slice(-3).map(t => ({ playerAction: t.action })),
      {
        playerHP: prep.hero.hp.current,
        playerMaxHP: prep.hero.hp.max,
        currentLocation: turn.areaId,
        recentCombat: defeated,
        lootAvailable: defeated && Boolean(getArea(turn.areaId, turnMap.level)?.metadata?.items?.length)
      })

    const { turn: saved, ending } = await commitTurn(ctx, turn)
    return {
      gameId,
      turn: saved,
      validation: { action: actionValidation, narration: narrationValidation, complete: completeValidation },
      outcome: ending?.outcome || 'incomplete',
      stopReason: ending?.stopReason || null
    }
  }

  const nextTurn = (gameId) => tracked(gameId, () => step(gameId))

  // Steps until an ending, a failed narration check or maxTurns turns exist
  const playUntilStop = async (gameId, maxTurns) => {
    const metadata = await repo.readMetadata(gameId)
    if (metadata.outcome !== 'incomplete') {
      progress(gameId, 'stopped', metadata.turnCount)
      return { gameId, turnCount: metadata.turnCount, stopReason: metadata.stopReason }
    }
    let turnCount = metadata.turnCount
    while (turnCount < maxTurns) {
      const result = await step(gameId)
      turnCount = result.turn.turn
      if (result.stopReason) return { gameId, turnCount, stopReason: result.stopReason }
      if (result.validation.narration && !result.validation.narration.passed) {
        const stopReason = `Turn ${turnCount} narration validation failed: ${errorsOf(result.validation.narration)}`
        await repo.updateMetadata(gameId, m => ({ ...m, lastError: stopReason }))
        progress(gameId, 'stopped', turnCount)
        return { gameId, turnCount, stopReason }
      }
    }
    progress(gameId, 'stopped', turnCount)
    return { gameId, turnCount, stopReason: 'Turn limit reached' }
  }

  const resume = async (gameId, { maxTurns = 20 } = {}) => {
    const limit = Math.min(Math.max(Number.parseInt(maxTurns, 10) || 20, 1), 200)
    return tracked(gameId, async () => {
      await repo.updateMetadata(gameId, m => ({ ...m, lastError: null }))
      return playUntilStop(gameId, limit).catch(async err => {
        await repo.updateMetadata(gameId, m => ({ ...m, lastError: err.message }))
        throw err
      })
    })
  }

  // Background resume: answers at once (404 / 409 first), progress arrives as events
  const startResume = async (gameId, options = {}) => {
    await repo.readMetadata(gameId)
    if (isLocked(gameLock(gameId))) throw busy()
    resume(gameId, options).catch(err => log.error(`Generation for ${gameId} stopped: ${err.message}`))
    return { gameId, status: 'generating' }
  }

  // ===== interactive builder =====

  // Turn n regenerated (or the next turn generated) from the state before it
  const regenerate = async (ctx, n, playerAction, rolls) => {
    const { gameId, game } = ctx
    if (playerAction !== undefined && playerAction !== null && typeof playerAction !== 'string') {
      throw new HttpError(400, 'playerAction must be a string')
    }
    const existing = findTurn(game, n)
    if (!existing) assertPlaying(game)
    const given = playerAction?.trim() || null
    progress(gameId, 'narration', n)

    if (n === 1) {
      const response = given ?? (playerAction === '' ? null : game.invitationResponse?.text) ??
        (await composeInvitationResponse(ctx)).text
      const opening = await composeOpeningNarration(ctx, response)
      return savePrelude(ctx, { response, opening: opening.text, encounter: opening.encounter })
    }

    const prep = prepareTurn(ctx, n)
    const action = given ?? (playerAction === '' ? null : existing?.action) ?? await inventAction(ctx, prep)
    const turn = await resolveTurn(ctx, prep, action)
    if (Array.isArray(rolls) && rolls.length) turn.rolls = rolls
    return (await commitTurn(ctx, turn)).turn
  }

  const nextTurnNumber = (game, requested) => {
    const next = lastTurnNumber(game) + 1
    if (requested === undefined || requested === null) return next
    const n = turnNumber(requested)
    if (n > next) throw new HttpError(400, `Turn ${n} would leave a gap after turn ${next - 1}`)
    return n
  }

  const generateAction = (gameId, { turn } = {}) => exclusive(gameId, async () => {
    const ctx = await loadContext(gameId)
    const n = nextTurnNumber(ctx.game, turn)
    if (!findTurn(ctx.game, n)) assertPlaying(ctx.game)
    if (n === 1) {
      const { text, validation } = await composeInvitationResponse(ctx)
      const startAreaId = ctx.game.map.metadata.startArea
      return { turn: 1, action: text, validation, areaId: startAreaId, location: getArea(startAreaId, ctx.game.map.level)?.name || null }
    }
    const prep = prepareTurn(ctx, n)
    const action = await inventAction(ctx, prep)
    return { turn: n, action, areaId: prep.areaId, location: prep.location.name }
  })

  const rewriteAction = async (gameId, { action, instruction } = {}) => {
    requireBodyText(action, 'action')
    requireBodyText(instruction, 'instruction')
    return exclusive(gameId, async () => {
      const metadata = await repo.readMetadata(gameId)
      const player = await optionalPlayer(metadata.playerPlayerId)
      return { action: requireText(await narrator.rewriteAction({ player, action, instruction }), 'rewritten action') }
    })
  }

  const generateNarration = (gameId, { playerAction, turn } = {}) => tracked(gameId, async () => {
    const ctx = await loadContext(gameId)
    return regenerate(ctx, nextTurnNumber(ctx.game, turn), playerAction)
  })

  const regenerateNarration = async (gameId, { turn, rolls } = {}) => {
    const n = turnNumber(turn)
    return tracked(gameId, async () => {
      const ctx = await loadContext(gameId)
      if (!findTurn(ctx.game, n)) throw new HttpError(404, `Turn ${n} not found`)
      return regenerate(ctx, n, undefined, rolls)
    })
  }

  // Owner edits to a turn; the hero after the turn is recomputed when its inputs change
  const saveTurn = async (gameId, turn, data) => {
    const n = turnNumber(turn)
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new HttpError(400, 'Turn data must be an object')
    return exclusive(gameId, async () => {
      const ctx = await loadContext(gameId)
      nextTurnNumber(ctx.game, n)
      const edits = Object.fromEntries(Object.entries(data).filter(([key]) => !key.startsWith('_')))
      const existing = findTurn(ctx.game, n)
      const merged = { ...(existing || {}), ...edits, turn: n }
      if (!merged.heroState) {
        const previous = findTurn(ctx.game, n - 1)
        merged.heroState = previous ? heroAfter(previous) : createHero(ctx.player, ctx.assets.items)
      }
      const inputsChanged = !existing || Object.hasOwn(edits, 'heroState') || Object.hasOwn(edits, 'stateChanges')
      if (inputsChanged && !Object.hasOwn(edits, 'heroStateAfter')) {
        merged.heroStateAfter = structuredClone(merged.heroState)
        actions.applyStateChanges(merged.heroStateAfter, structuredClone(merged.stateChanges || {}))
      }
      return (await commitTurn(ctx, merged)).turn
    })
  }

  const truncate = (gameId, range, stage) => exclusive(gameId, async () => {
    const result = await repo.truncate(gameId, range)
    progress(gameId, stage, range.fromTurn)
    return result
  })

  // Rewind: turn n and everything after it is removed
  const deleteTurns = async (gameId, turn) => truncate(gameId, { fromTurn: turnNumber(turn) }, 'turns-deleted')

  const updateArea = async (gameId, areaId, updates) => {
    assertSafeId(areaId, 'area id')
    return exclusive(gameId, async () => {
      const result = await repo.updateArea(gameId, areaId, updates || {})
      progress(gameId, 'updated')
      return result
    })
  }

  const setInvitation = async (gameId, text) => {
    requireBodyText(text, 'text')
    return exclusive(gameId, async () => {
      await repo.readMetadata(gameId)
      await repo.writeInvitation(gameId, text)
      progress(gameId, 'updated')
      return { success: true }
    })
  }

  const generateInvitationResponse = (gameId) => tracked(gameId, async () => {
    const ctx = await loadContext(gameId)
    progress(gameId, 'invitation-response', 1)
    const { text, validation } = await composeInvitationResponse(ctx)
    await savePrelude(ctx, { response: text })
    return { text, validation }
  })

  const setInvitationResponse = async (gameId, text) => {
    requireBodyText(text, 'text')
    return exclusive(gameId, async () => {
      await savePrelude(await loadContext(gameId), { response: text })
      progress(gameId, 'updated', 1)
      return { success: true }
    })
  }

  // The response and everything after it (turn 1 included)
  const deleteInvitationResponse = (gameId) => truncate(gameId, { fromTurn: 1, fromMessage: 2 }, 'turns-deleted')

  const generateOpeningNarration = (gameId) => tracked(gameId, async () => {
    const ctx = await loadContext(gameId)
    progress(gameId, 'opening-narration', 1)
    const { text, encounter, validation } = await composeOpeningNarration(ctx, ctx.game.invitationResponse?.text)
    await savePrelude(ctx, { opening: text, encounter })
    return { text, validation }
  })

  const setOpeningNarration = async (gameId, text) => {
    requireBodyText(text, 'text')
    return exclusive(gameId, async () => {
      await savePrelude(await loadContext(gameId), { opening: text })
      progress(gameId, 'updated', 1)
      return { success: true }
    })
  }

  // The opening narration and every turn; the invitation response stays
  const deleteOpeningNarration = (gameId) => truncate(gameId, { fromTurn: 1, fromMessage: 3 }, 'turns-deleted')

  // Removes the game and the library map that was generated for it
  const deleteGame = (gameId) => exclusive(gameId, async () => {
    const metadata = await repo.readMetadata(gameId)
    if (metadata.mapId) {
      const map = await content.maps.get(metadata.mapId).catch(err => {
        if (err.status === 404) return null
        throw err
      })
      if (map?.tags?.includes('game-instance') && map.sourceGameId === gameId) await content.maps.remove(metadata.mapId)
    }
    await repo.remove(gameId)
    progress(gameId, 'deleted')
    return { success: true }
  })

  return {
    // True while a generation or edit holds the game (a background resume holds it for the whole run)
    isBusy: (gameId) => isLocked(gameLock(gameId)),
    nextTurn,
    resume,
    startResume,
    generateAction,
    rewriteAction,
    generateNarration,
    regenerateNarration,
    saveTurn,
    deleteTurns,
    updateArea,
    setInvitation,
    generateInvitationResponse,
    setInvitationResponse,
    deleteInvitationResponse,
    generateOpeningNarration,
    setOpeningNarration,
    deleteOpeningNarration,
    deleteGame
  }
}

module.exports = { createOrchestrator }
