// Builds new games: theme and players, a map (library copy or procedural), an invitation,
// then the game directory through the repository. Turns come later from the orchestrator.
const { HttpError, assertSafeId } = require('../lib/json-store')
const { resolveStartArea } = require('./game-repository')

const STARTING_WEAPON = {
  id: 'worn_keyboard',
  name: 'Worn Keyboard',
  type: 'weapon',
  damage: '1d4',
  bonus: 0,
  description: 'An old mechanical keyboard. Heavy enough to bash with.'
}

// Legacy maps stored `rooms`; games always use `areas`
const normalizeLevel = (level) => {
  const normalized = { ...level }
  if (normalized.rooms && !normalized.areas) normalized.areas = normalized.rooms
  delete normalized.rooms
  return normalized
}

const maxHpFor = (level) => 20 + (Math.max(1, level) - 1) * 5

/**
 * Starting hero for a game from a player record: full HP for its level, its stats, and its
 * weapon (or the starting weapon from the items library) in hand and inventory.
 */
const createHero = (player, items = {}) => {
  const level = Number.isInteger(player?.level) && player.level > 0 ? player.level : 1
  const libraryWeapon = Object.hasOwn(items, STARTING_WEAPON.id) ? items[STARTING_WEAPON.id] : null
  const weapon = { ...STARTING_WEAPON, ...(player?.equipment?.weapon || libraryWeapon || {}) }
  const maxHp = maxHpFor(level)
  return {
    name: player?.name || 'Adventurer',
    level,
    xp: Number.isFinite(player?.xp) ? player.xp : 0,
    hp: { current: maxHp, max: maxHp },
    stats: { strength: 10, dexterity: 10, wisdom: 10, charisma: 10, ...(player?.stats || {}) },
    equipment: {
      weapon: { id: weapon.id, name: weapon.name, damage: weapon.damage, bonus: weapon.bonus || 0 },
      armor: player?.equipment?.armor || null
    },
    inventory: [
      {
        id: weapon.id,
        name: weapon.name,
        type: weapon.type || 'weapon',
        damage: weapon.damage,
        bonus: weapon.bonus || 0,
        description: weapon.description || ''
      },
      ...(Array.isArray(player?.equipment?.items) ? player.equipment.items : [])
    ],
    activeLight: false,
    lightDuration: 0
  }
}

/**
 * Invitation for a new game: a library invitation for the theme, else one of the theme's own,
 * else one written by the narrator. Library picks count one more use.
 */
const resolveInvitation = async ({ content, narrator, theme, host, player, random = Math.random }) => {
  const library = await content.invitations.byTheme(theme.id)
  if (library.length) {
    const picked = library[Math.floor(random() * library.length)]
    await content.invitations.use(picked.id)
    return { text: picked.text, variant: picked.id, source: 'library' }
  }
  const variants = (theme.invitations || []).filter(inv => typeof inv?.text === 'string' && inv.text.trim())
  if (variants.length) {
    const variant = Math.floor(random() * variants.length)
    return { text: variants[variant].text, variant, source: 'theme' }
  }
  if (!narrator) throw new HttpError(400, `Theme ${theme.id} has no invitations`)
  const { text } = await narrator.invitation({ host, player, theme })
  if (typeof text !== 'string' || !text.trim()) throw new HttpError(502, 'AI returned an empty invitation')
  return { text, variant: null, source: 'generated' }
}

/**
 * @param {{ content: object, players: object, repo: object, narrator?: object, random?: Function, now?: Function }} deps
 */
const createGameFactory = ({ content, players, repo, narrator = null, random = Math.random, now = Date.now }) => {
  // A referenced player that doesn't exist is a bad request, not a missing game resource
  const requirePlayer = async (id, role) => {
    if (!id) throw new HttpError(400, `${role}PlayerId is required`)
    assertSafeId(id, `${role} player id`)
    return players.get(id).catch(err => {
      if (err.status === 404) throw new HttpError(400, `${role === 'host' ? 'Host' : 'Player'} player not found: ${id}`)
      throw err
    })
  }

  const libraryMap = async (mapId) => {
    const saved = await content.maps.get(assertSafeId(mapId, 'map id'))
    await content.maps.use(mapId)
    return { saved, mapId }
  }

  // Generates, enriches and stores a game-instance map in the library, returning the stored copy
  const proceduralMap = async ({ themeId, theme, gameId, seed, templateId }) => {
    const { gameMap } = await content.maps.generate({ theme: themeId, seed, templateId })
    const mapId = `${gameId}_map`
    await content.maps.save({
      mapData: {
        ...gameMap,
        id: mapId,
        name: `${theme.name || themeId} Dungeon (Game: ${gameId})`,
        theme: themeId,
        description: `Procedurally generated map for game ${gameId}`,
        tags: ['generated', 'game-instance'],
        notes: `Game instance map for ${gameId}`,
        metadata: { ...gameMap.metadata, seed, gameId }
      },
      source: 'generated',
      sourceGameId: gameId
    })
    return { saved: await content.maps.get(mapId), mapId }
  }

  /**
   * @param {{ theme: string, hostPlayerId: string, playerPlayerId: string, mapId?: string, templateId?: string, seed?: number }} options
   * @returns {Promise<object>} the new game's metadata
   */
  const create = async ({ theme: themeId, hostPlayerId, playerPlayerId, mapId = null, templateId = null, seed = null } = {}) => {
    if (!themeId) throw new HttpError(400, 'theme is required')
    const theme = await content.themes.get(assertSafeId(themeId, 'theme id'))
    const host = await requirePlayer(hostPlayerId, 'host')
    const player = await requirePlayer(playerPlayerId, 'player')
    if (templateId) assertSafeId(templateId, 'template id')

    const gameSeed = seed === null || seed === undefined || seed === '' ? now() : Number(seed)
    if (!Number.isInteger(gameSeed)) throw new HttpError(400, 'seed must be an integer')
    const gameId = assertSafeId(`mud_${themeId}_${now()}`, 'game id')
    if (await repo.exists(gameId)) throw new HttpError(409, `Game ${gameId} already exists`)

    // Before anything is stored: the invitation may need the AI
    const invitation = await resolveInvitation({ content, narrator, theme, host, player, random })
    const { saved, mapId: gameMapId } = mapId
      ? await libraryMap(mapId)
      : await proceduralMap({ themeId, theme, gameId, seed: gameSeed, templateId })

    const map = {
      metadata: { ...saved.metadata, gameId, startArea: resolveStartArea(saved) },
      level: normalizeLevel(saved.level)
    }
    const metadata = {
      gameId,
      theme: themeId,
      hostPlayerId,
      playerPlayerId,
      generatedAt: new Date().toISOString(),
      status: 'staged',
      seed: gameSeed,
      mapId: gameMapId,
      templateId: templateId || null,
      turnCount: 0,
      outcome: 'incomplete',
      stopReason: null,
      summary: null,
      resultRecorded: false,
      lastError: null,
      invitationVariant: invitation.variant,
      invitationSource: invitation.source,
      invitation: { publication: null }
    }
    return repo.create({ metadata, map, invitationText: invitation.text })
  }

  return { create }
}

module.exports = { createGameFactory, createHero, normalizeLevel, resolveInvitation, STARTING_WEAPON }
