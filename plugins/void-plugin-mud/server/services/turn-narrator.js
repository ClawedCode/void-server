// Builds the prompt variables for invitations, opening narration, player actions and DM
// narration from game state, then runs them through the injected stage runner.
// Persona text comes only from player records (`host` / `player`) and their personaPrompt.
const { getArea, getExitDirections } = require('../engine/map-helpers')
const { formatHeroStateBasic, formatGameStateEnriched } = require('../engine/state-formatter')
const { buildRecommendedActions } = require('../engine/recommendation-builder')

const persona = (record) => record?.personaPrompt || ''
const nameOf = (record, fallback) => record?.name || fallback
const hostName = (host) => nameOf(host, 'the dungeon master')
const playerName = (player) => nameOf(player, 'the adventurer')
const areaName = (area) => area?.locationName || area?.name || 'Unknown'

const movementDirection = (action) => action?.toLowerCase().match(/\b(north|south|east|west)\b/)?.[1] ?? null

const lookupAsset = (table, id) => (table && Object.hasOwn(table, id) ? table[id] : null)

// First undefeated encounter in the area, joined with its library entry
const findActiveEncounter = (area, assets) => {
  const meta = area?.metadata?.encounters?.find(e => !e.defeated)
  const data = meta && lookupAsset(assets?.encounters, meta.id)
  return data ? { meta, data } : null
}

const encounterView = ({ meta, data }) => ({
  id: data.id,
  name: data.name,
  description: data.description,
  hp: { current: meta.currentHP || data.hp, max: data.hp },
  ac: data.ac,
  attacks: data.attacks,
  attack: data.attack || { damage: data.attacks?.[0] || '1d6' },
  isBoss: data.type === 'boss'
})

const themeVars = (theme) => {
  const style = theme?.narrationStyle || {}
  const palette = style.sensoryPalette
  return {
    themeName: theme?.name || '',
    themeDescription: theme?.description || '',
    atmospherePrompt: theme?.atmospherePrompt || '',
    tone: style.tone || '',
    vocabulary: (style.vocabulary || []).join(', '),
    prohibitedWords: (style.prohibitedWords || []).join(', '),
    overusedPhrases: (style.overusedPhrases || []).join(', '),
    sensoryPalette: palette
      ? ['sounds', 'smells', 'textures', 'visuals']
          .map(key => `${key[0].toUpperCase()}${key.slice(1)}: ${(palette[key] || []).join(', ')}`).join('\n')
      : ''
  }
}

const formatExits = (directions, describe) => directions.length
  ? `ONLY these directions are valid:\n${directions.map(describe).join('\n')}`
  : 'No visible exits (you are trapped!)'

// Drop the trailing "What do you do?" menu so the model doesn't copy stale exits
const stripActionMenu = (narration) => {
  if (!narration) return narration
  const lines = narration.split('\n')
  const menuStart = lines.findIndex(line => line.trim().toLowerCase().startsWith('what do you do'))
  return menuStart === -1 ? narration : lines.slice(0, menuStart).join('\n').trim()
}

const itemList = (items) => items.map(item => `- ${item.name} (${item.type}): ${item.description}`).join('\n')

const ITEM_HANDLING = `CRITICAL ITEM HANDLING:
- The player just searched/looted the room and ALL items above are automatically ADDED TO INVENTORY
- ONLY mention these EXACT items by name - do NOT invent additional items
- Describe WHERE they were located (on a shelf, leaning against a wall, etc.)
- For potions/consumables: Player is TAKING them (adding to inventory), NOT consuming them
- Example: "You find a [[Boot Disk]] and slip it into your pack" NOT "You drink the potion"
- Only describe consumption if player explicitly uses an item in their action
- Make items IMMEDIATELY VISIBLE in your narration - these are crucial for survival!`

const discoveredItemsSection = (items) => `\n\nITEMS DISCOVERED (player searched/looted the room):\n${itemList(items)}\n\n${ITEM_HANDLING}`

const treasureItemsSection = (items) => `\n\nTREASURE ROOM AUTO-LOOT:\nThe player just entered a treasure room and automatically discovered all treasure:\n${itemList(items)}\n\nCRITICAL TREASURE ROOM NARRATION:
- This is a TREASURE ROOM - make it feel special and rewarding!
- The player IMMEDIATELY SEES the treasure as they enter (no searching needed)
- Describe the treasure dramatically - glinting, gleaming, valuable
- ALL items above are automatically ADDED TO INVENTORY
- ONLY mention these EXACT items by name - do NOT invent additional items
- Use exciting language: "you discover", "gleaming before you", "fortune favors the bold"
- Make this moment feel like a REWARD for their journey`

const HIDDEN_ITEMS_SECTION = '\n\nHIDDEN CONTENT:\nThis room contains items, but the player has NOT yet searched or examined the room. DO NOT reveal what the items are. Instead, provide subtle environmental hints that suggest the room may have something worth investigating (e.g., "dust patterns suggest recent activity", "a shelf catches your eye", "something glints in the shadows"). The player must use actions like "search", "loot", "look around", or "examine room" to discover items.'

const EMPTY_EXAMINATION_SECTION = `\n\nEMPTY EXAMINATION ATMOSPHERE:
The player just searched/examined the room but found NO items or clues. Instead of simply saying "you find nothing", ENHANCE THE ATMOSPHERE and DEEPEN THE LORE:

- Describe unsettling details about the environment (decay, abandonment, strange markings, eerie sounds)
- Build a sense of dread, isolation, or foreboding
- Hint at the history of this place or what might have happened here
- Create urgency to escape ("the only way out appears to be through")
- Make the emptiness itself feel meaningful and atmospheric

Examples:
- "The walls here are scorched black, as if something burned from within. Whatever was here is long gone—and you're glad for it."
- "Dust thick enough to choke on. No footprints but your own. How long has this place been abandoned?"
- "The air tastes of rust and ozone. Empty shelves line the walls, stripped clean by someone—or something—desperate."
- "Nothing. Just the hum of distant machinery and the weight of being watched. You need to keep moving."

DO NOT say "you find nothing" or "the room is empty" - instead, use the emptiness to build tension and lore.`

// What the narrator is told about items in the room this turn
const buildItemsSection = ({ area, hero, areaId, actionResult, assets }) => {
  const gained = actionResult.stateChanges?.itemsGained || []
  if (gained.length) {
    return actionResult.narrationContext?.treasureAutoLooted ? treasureItemsSection(gained) : discoveredItemsSection(gained)
  }
  const justExplored = actionResult.narrationContext?.exploredRoom
  const areaItems = area?.metadata?.items
  if (!areaItems) return justExplored ? EMPTY_EXAMINATION_SECTION : null

  const available = areaItems.filter(item => !item.taken)
  if (!available.length) return null
  const explored = (hero.exploredAreas || []).includes(areaId)
  if (!explored && !justExplored) return HIDDEN_ITEMS_SECTION
  const details = available.map(item => lookupAsset(assets?.items, item.id)).filter(Boolean)
  return details.length ? discoveredItemsSection(details) : null
}

const buildCluesSection = (area) => {
  const clues = area?.metadata?.clues || []
  if (!clues.length) return ''
  const list = clues.map(c => `- ${c.name}: Can examine with "${c.triggerPhrases?.[0] || `examine ${c.name}`}"`).join('\n')
  return `\n\nINSPECTABLE ELEMENTS IN THIS AREA:\n${list}\n\nWeave these elements naturally into your atmospheric description. Don't list them mechanically - describe them as part of the environment. Players can examine them with commands like "inspect [item]" or "examine [item]".`
}

const buildEncounterSection = (data) => {
  const bossText = data.type === 'boss'
    ? '\n\nBOSS ENCOUNTER: This is a BOSS fight! The door SLAMS SHUT behind you when you enter - there is NO ESCAPE. You MUST fight!'
    : `\n\nYou can attack the ${data.name} or flee back the way you came.`
  return `\n\nACTIVE ENCOUNTER:\nA ${data.name} blocks the way forward!\n${data.description}\n\nHP: ${data.hp} | AC: ${data.ac} | Attacks: ${(data.attacks || []).join(', ')}${bossText}\n\nCRITICAL: The encounter MUST be described in your narration. Describe the ${data.name} dramatically and make it clear that it's blocking progress.`
}

const formatRoll = (roll) => {
  if (!(roll.dice && roll.rolls)) return roll.formula || ''
  return roll.advantage ? `${roll.dice}(${roll.rolls.join(', ')})` : `${roll.dice}${roll.bonus ? `+${roll.bonus}` : ''}`
}

const buildCombatRolls = (actionResult) => {
  const rolls = actionResult.rolls || []
  if (!rolls.length) return ''
  let text = '\n\nCOMBAT ROLLS:\n' + rolls.map(roll => {
    const label = roll.attackName ? ` (${roll.attackName})` : ''
    const base = `- ${roll.type}${label}: ${roll.result} (${formatRoll(roll)})`
    return roll.target ? `${base} vs ${roll.target} ${roll.success ? 'HIT!' : 'MISS'}` : base
  }).join('\n')
  const { encounterDefeated, xpGained } = actionResult.stateChanges || {}
  if (encounterDefeated && xpGained) {
    text += `\n\n**ENCOUNTER DEFEATED!**\nThe ${encounterDefeated.replace(/_/g, ' ')} has been destroyed!\nXP Gained: +${xpGained}\n\nCRITICAL: You MUST celebrate this victory in your narration! Describe the enemy's final moments, the player's triumph, and mention the XP gain. The encounter is now gone - no more fighting in this area.`
  }
  return text
}

// Remove wrappers like "**[Name]**:", "@name:" or "[Name]:" and surrounding quotes
const cleanReply = (text) => {
  let cleaned = text.trim()
  if (cleaned.startsWith('"') && cleaned.endsWith('"')) cleaned = cleaned.slice(1, -1)
  return cleaned
    .replace(/^\*\*\[[\w\s]+\]\*\*:\s*/i, '')
    .replace(/^@\w+:\s*/i, '')
    .replace(/^\[[\w\s]+\]:\s*/i, '')
}

/**
 * @param {{ runStage: (stage: string, vars: object) => Promise<string> }} deps
 * Every method takes one object; `host` / `player` are player records, `assets` is
 * `{ items, encounters }` keyed by id, `theme` is a theme entry.
 */
const createTurnNarrator = ({ runStage }) => {
  const text = async (stage, vars) => (await runStage(stage, vars)).trim()

  const invitation = async ({ host, player, theme }) => ({
    text: await text('mudInvitation', {
      hostPersona: persona(host),
      hostName: hostName(host),
      playerName: playerName(player),
      ...themeVars(theme)
    })
  })

  const invitationResponse = async ({ host, player, theme, invitation: sent }) => cleanReply(
    await runStage('mudInvitationResponse', {
      playerPersona: persona(player),
      playerName: playerName(player),
      hostName: hostName(host),
      ...themeVars(theme),
      invitationText: sent?.text || ''
    })
  )

  const openingNarration = async ({ game, player, host, theme, assets }) => {
    const level = game.map.level
    const startAreaId = game.map.metadata?.startArea
    const start = level?.areas && Object.hasOwn(level.areas, startAreaId) ? level.areas[startAreaId] : null
    if (!start) throw new Error(`Start area ${startAreaId} not found in map level`)

    const found = findActiveEncounter(start, assets)
    const narration = await text('mudOpeningNarration', {
      hostPersona: persona(host),
      playerName: playerName(player),
      playerCharacterDescription: player?.characterDescription || null,
      ...themeVars(theme),
      locationName: areaName(start),
      locationDescription: start.description,
      exits: formatExits(getExitDirections(startAreaId, level), dir => `- ${dir.toUpperCase()}`),
      invitationResponseText: game.invitationResponse?.text || ''
    })
    return { narration, encounter: found ? encounterView(found) : null }
  }

  // `turn`: the turn being (re)generated; history is limited to earlier turns. Defaults to the next turn.
  const playerAction = async ({ game, host, player, theme, assets, hero, location, turn = null }) => {
    const level = game.map.level
    const history = turn !== null ? game.turns.filter(t => t.turn < turn) : game.turns
    const lastTurn = history[history.length - 1]
    const turnNumber = turn !== null ? turn : game.turns.length + 2
    const startAreaId = game.map.metadata?.startArea
    const currentAreaId = lastTurn?.areaId || startAreaId

    const visitedAreaIds = [startAreaId, ...history.map(t => t.areaId)]
    if (!visitedAreaIds.includes(currentAreaId)) visitedAreaIds.push(currentAreaId)

    const directions = getExitDirections(currentAreaId, level)
    const availableExits = directions.length
      ? directions.map(dir => {
          const destId = level.navigation[currentAreaId][dir]
          return visitedAreaIds.includes(destId)
            ? `- ${dir.toUpperCase()}: ${areaName(getArea(destId, level))}`
            : `- ${dir.toUpperCase()} [NEW]`
        }).join('\n')
      : 'No visible exits (you are trapped!)'

    const historyName = (t) => t.locationName || areaName(getArea(t.areaId, level))
    const here = areaName(location)
    const journeyPath = history.length
      ? history.map((t, i) => {
          const direction = t.action?.match(/move\s+(\w+)/i)?.[1] || 'action'
          return `${historyName(t)}${i === 0 ? ' (start)' : ''} → ${direction}`
        }).join(' → ') + ` → ${here} (current)`
      : `${here} (starting location)`
    const visited = [...new Set(history.map(historyName))]

    const hasLight = hero.inventory.some(item => item.type === 'light_source')
    const recentHistory = history.slice(-3).map(t => `Turn ${t.turn}: ${t.action}\n${t.narration}`).join('\n\n') || 'No previous actions'
    const lastNarration = turnNumber === 1
      ? game.openingNarration?.text || 'You have arrived.'
      : lastTurn?.narration || 'You have arrived.'

    const currentArea = getArea(currentAreaId, level)
    const found = findActiveEncounter(currentArea, assets)
    const activeEncounter = found && {
      id: found.data.id,
      name: found.data.name,
      description: found.data.description,
      hp: found.data.hp,
      ac: found.data.ac,
      attacks: (found.data.attacks || []).join(', ')
    }

    const recommendedActions = buildRecommendedActions({
      currentAreaId,
      level,
      lastDirection: turnNumber > 1 ? movementDirection(lastTurn?.action) : null,
      visitedAreaIds,
      activeEncounter,
      hero,
      clues: currentArea?.metadata?.clues || [],
      previousTurn: lastTurn,
      exploredAreas: hero.exploredAreas || []
    })

    return text('mudPlayer', {
      playerPersona: persona(player),
      playerName: playerName(player),
      playerCharacterDescription: player?.characterDescription || null,
      hostName: hostName(host),
      ...themeVars(theme),
      currentLocationName: here,
      currentLocationDescription: location.description,
      ...formatHeroStateBasic({ hero }, { items: assets?.items || {} }, () => hasLight),
      playerDead: hero.hp.current <= 0,
      availableExits,
      journeyPath,
      visitedLocations: visited.length ? visited.join(', ') : 'None yet',
      recentHistory,
      activeEncounter,
      lastNarration,
      recommendedActions
    })
  }

  const rewriteAction = ({ player, action, instruction }) => text('mudRewriteAction', {
    originalAction: action,
    customPrompt: instruction,
    playerPersona: persona(player)
  })

  // DM narration for `turn`. `turns` defaults to the game's turns; only turns before `turn` are used as history.
  const narration = async ({
    game, host, player, theme, assets, turn, location, hero, action,
    actionResult = {}, turns = game.turns, corridorTraversed = false
  }) => {
    const map = game.map
    const level = map.level
    const history = turns.filter(t => t.turn < turn)
    const recentHistory = history.slice(-3).map(t => `Turn ${t.turn}: ${t.action}\n${stripActionMenu(t.narration)}`).join('\n\n')

    let currentAreaId = location.areaId || location.id
    if (currentAreaId?.startsWith('loc_')) currentAreaId = `R${currentAreaId.substring(4)}`
    const area = getArea(currentAreaId, level)

    const startAreaId = map.metadata?.startArea
    const visitedAreaIds = [startAreaId, ...turns.map(t => t.areaId)].filter(Boolean)
    if (currentAreaId && !visitedAreaIds.includes(currentAreaId)) visitedAreaIds.push(currentAreaId)
    const exploredAreas = hero.exploredAreas || []

    const availableExits = formatExits(getExitDirections(currentAreaId, level), dir => {
      const destId = level.navigation[currentAreaId][dir]
      if (!visitedAreaIds.includes(destId)) return `- ${dir.toUpperCase()} (unexplored)`
      return `- ${dir.toUpperCase()} → ${areaName(getArea(destId, level))}${exploredAreas.includes(destId) ? ' [COMPLETED]' : ''}`
    })

    const found = findActiveEncounter(area, assets)
    const activeEncounter = found ? encounterView(found) : null
    // First turn in this area with the encounter: the player has only just discovered it
    const firstEncounterTurn = Boolean(found) && turn > 0 &&
      !turns.some(t => t.turn < turn && (t.areaId === currentAreaId || t.locationId === currentAreaId))
    const weaponId = hero.equipment?.weapon?.id || 'bare_hands'
    const advantageReason = found?.data.weaknesses && Object.hasOwn(found.data.weaknesses, weaponId)
      ? found.data.weaknesses[weaponId]
      : null

    const itemsSection = buildItemsSection({ area, hero, areaId: currentAreaId, actionResult, assets })
    const context = actionResult.narrationContext || {}
    const stateChanges = actionResult.stateChanges || {}
    const combat = context.combat || {}
    const rest = context.rest || null
    const autoRest = context.autoRest || null
    const gained = stateChanges.itemsGained || []

    const result = await text('mudNarrator', {
      hostPersona: persona(host),
      playerName: playerName(player),
      playerCharacterDescription: player?.characterDescription || null,
      ...themeVars(theme),
      gameStateJson: formatGameStateEnriched(
        { hero, history: Array(Math.max(0, turn - 1)).fill(null) },
        location,
        { includeTurn: true, includeEncounters: false, includeMap: false }
      ),
      playerDead: hero.hp.current <= 0,
      currentLocationName: areaName(location),
      currentLocationDescription: firstEncounterTurn && location.encounterDescription ? location.encounterDescription : location.description,
      availableExits,
      treasureRoomAutoLoot: context.treasureAutoLooted ? (gained.map(item => item.name).join(', ') || 'treasure') : null,
      itemsSection: firstEncounterTurn ? '' : (itemsSection || ''),
      cluesSection: buildCluesSection(area),
      clueRevealed: actionResult.clueRevealed || null,
      encounterSection: found ? buildEncounterSection(found.data) : '',
      activeEncounter,
      isBossEncounter: activeEncounter?.isBoss || false,
      firstEncounterTurn,
      encounterIntroNarration: (firstEncounterTurn && found.data.introNarration) || null,
      advantageReason,
      corridorTraversed: corridorTraversed || null,
      recentHistory: recentHistory || null,
      playerAction: action,
      combatRolls: buildCombatRolls(actionResult),
      encounterHP: combat.encounterNewHP !== undefined ? `\n\nENCOUNTER HP: ${combat.encounterNewHP}/${combat.encounterMaxHP}` : '',
      weaponConsumed: combat.weaponConsumed || false,
      weaponConsumedName: combat.weaponConsumedName || null,
      weaponConsumedMessage: combat.weaponConsumedMessage || null,
      playerRested: rest?.success || false,
      hpBefore: rest?.hpBefore || autoRest?.hpBefore || null,
      hpAfter: rest?.hpAfter || autoRest?.hpAfter || null,
      restoreAmount: rest?.restoreAmount || autoRest?.restoreAmount || null,
      autoRest,
      alreadyExplored: context.alreadyExplored || false,
      lootingEncounter: context.lootingEncounter || false,
      lootedEncounterName: context.lootedEncounterName || null,
      noEncounterToLoot: context.noEncounterToLoot || false,
      noCorpseToLoot: context.noCorpseToLoot || false,
      defeatDescription: combat.defeatDescription || null,
      levelUp: stateChanges.levelUp || false,
      newLevel: stateChanges.newLevel || null,
      newMaxHP: stateChanges.newMaxHP || null
    })
    return { narration: result, encounter: activeEncounter }
  }

  return { invitation, invitationResponse, openingNarration, playerAction, rewriteAction, narration }
}

module.exports = { createTurnNarrator, movementDirection }
