// Disk storage for games: games/<gameId>/{metadata.json, map.json, messages/*.md, turns/turn-<n>.json,
// renders/turn-<n>.{html,png}}.
// Turn 1 is the invitation response (action) plus the opening narration; turn n is messages 2n and 2n+1.
const fs = require('fs')
const path = require('path')
const { HttpError, readJson, writeJsonAtomic, updateJson } = require('../lib/json-store')
const { applyDiscoveryState } = require('../engine/discovery-tracker')

const fsp = fs.promises

const INVITATION_MESSAGE = '000001_invitation.md'
const pad = (n) => String(n).padStart(6, '0')

// Message file for one half of turn n; turn 1's halves are the invitation response and opening narration
const messageName = (turn, kind) => {
  if (turn === 1) return kind === 'action' ? '000002_invitation_response.md' : '000003_opening_narration.md'
  return kind === 'action' ? `${pad(turn * 2)}_turn_${turn}_action.md` : `${pad(turn * 2 + 1)}_turn_${turn}_narration.md`
}

const messageNumber = (name) => parseInt(name.match(/^(\d{6})_/)?.[1] ?? '0', 10)
const turnNumberOf = (name) => parseInt(name.match(/^turn-(\d+)\.json$/)?.[1] ?? '0', 10)
const cardTurnOf = (name) => parseInt(name.match(/^turn-(\d+)\.(html|png)$/)?.[1] ?? '0', 10)

const missingDir = (err) => {
  if (err.code === 'ENOENT') return []
  throw err
}

const readText = (file) => fsp.readFile(file, 'utf8').catch(err => {
  if (err.code === 'ENOENT') return null
  throw err
})

// Start area declared on the map, else the first 'start' area, else the first area
const resolveStartArea = (map) => {
  const declared = map?.metadata?.startArea || map?.metadata?.startRoom
  if (declared) return declared
  const areas = map?.level?.areas || map?.level?.rooms
  if (!areas) return declared
  return Object.keys(areas).find(id => areas[id].type === 'start') || Object.keys(areas)[0]
}

// Copy of the game map with the discovery state of the last turn at or before `turn` applied
const mapAtTurn = (game, turn) => {
  const map = structuredClone(game.map)
  const last = game.turns.filter(t => t.turn <= turn).at(-1)
  if (last?.discoveryState) applyDiscoveryState(map, last.discoveryState)
  return map
}

const assertTurnData = (turn) => {
  if (!turn || typeof turn !== 'object') throw new HttpError(400, 'Turn data must be an object')
  if (turn.error) throw new HttpError(400, `Invalid turn data: ${turn.message || turn.error}`)
  if (!Number.isInteger(turn.turn) || turn.turn < 1) throw new HttpError(400, 'Turn number must be an integer >= 1')
  if (typeof turn.narration !== 'string' || !turn.narration.trim()) throw new HttpError(400, 'Turn data must include narration')
}

/**
 * @param {{ dirs: { gamesDir: string }, lib: { assertSafeId: Function, resolveInside: Function } }} deps
 */
const createGameRepository = ({ dirs, lib }) => {
  const gameDir = (gameId) => lib.resolveInside(dirs.gamesDir, lib.assertSafeId(gameId, 'game id'))
  const fileOf = (gameId, ...segments) => lib.resolveInside(gameDir(gameId), ...segments)
  const metadataFile = (gameId) => fileOf(gameId, 'metadata.json')
  const notFound = (gameId) => new HttpError(404, `Game not found: ${gameId}`)

  const readMetadata = async (gameId) => {
    const metadata = await readJson(metadataFile(gameId), null)
    if (!metadata) throw notFound(gameId)
    return metadata
  }

  // fn receives the metadata and returns the next metadata
  const updateMetadata = (gameId, fn) => updateJson(metadataFile(gameId), null, async (metadata) => {
    if (!metadata) throw notFound(gameId)
    const next = await fn(metadata)
    return [next, next]
  })

  const exists = async (gameId) => Boolean(await readJson(metadataFile(gameId), null))

  const create = async ({ metadata, map, invitationText }) => {
    const dir = gameDir(metadata.gameId)
    await fsp.mkdir(dirs.gamesDir, { recursive: true })
    await fsp.mkdir(dir).catch(err => {
      if (err.code === 'EEXIST') throw new HttpError(409, `Game ${metadata.gameId} already exists`)
      throw err
    })
    await fsp.mkdir(path.join(dir, 'messages'))
    await fsp.mkdir(path.join(dir, 'turns'))
    await writeJsonAtomic(path.join(dir, 'map.json'), map)
    await fsp.writeFile(path.join(dir, 'messages', INVITATION_MESSAGE), invitationText)
    await writeJsonAtomic(path.join(dir, 'metadata.json'), metadata)
    return metadata
  }

  // Metadata of every game, newest first
  const list = async () => {
    const names = await fsp.readdir(dirs.gamesDir).catch(missingDir)
    const all = await Promise.all(names
      .filter(name => name.startsWith('mud_'))
      .map(name => readJson(path.join(dirs.gamesDir, name, 'metadata.json'), null)))
    return all.filter(Boolean).sort((a, b) => new Date(b.generatedAt) - new Date(a.generatedAt))
  }

  const readTurns = async (gameId) => {
    const names = (await fsp.readdir(fileOf(gameId, 'turns')).catch(missingDir))
      .filter(name => turnNumberOf(name) > 0)
      .sort((a, b) => turnNumberOf(a) - turnNumberOf(b))
    return Promise.all(names.map(name => readJson(fileOf(gameId, 'turns', name))))
  }

  const load = async (gameId) => {
    const metadata = await readMetadata(gameId)
    const message = (name) => readText(fileOf(gameId, 'messages', name))
    const [map, invitation, response, opening, turns] = await Promise.all([
      readJson(fileOf(gameId, 'map.json')),
      message(INVITATION_MESSAGE),
      message(messageName(1, 'action')),
      message(messageName(1, 'narration')),
      readTurns(gameId)
    ])
    if (map.level?.rooms && !map.level.areas) map.level.areas = map.level.rooms
    if (map.level) delete map.level.rooms
    map.metadata = { ...map.metadata, startArea: resolveStartArea(map) }
    return {
      metadata: { ...metadata, turnCount: turns.length },
      map,
      invitation: invitation === null ? null : { text: invitation, publication: metadata.invitation?.publication ?? null },
      invitationResponse: response === null ? null : { text: response },
      openingNarration: opening === null ? null : { text: opening },
      turns
    }
  }

  const writeMessage = async (gameId, name, text) => {
    await fsp.mkdir(fileOf(gameId, 'messages'), { recursive: true })
    await fsp.writeFile(fileOf(gameId, 'messages', path.basename(name)), text)
  }

  const writeInvitation = (gameId, text) => writeMessage(gameId, INVITATION_MESSAGE, text)

  // Writes turn-<n>.json and its .md messages, then metadata (turnCount plus `patch`)
  const saveTurn = async (gameId, turn, patch = {}) => {
    assertTurnData(turn)
    await readMetadata(gameId)
    const record = { publication: null, ...turn }
    await writeJsonAtomic(fileOf(gameId, 'turns', `turn-${turn.turn}.json`), record)
    if (typeof turn.action === 'string') await writeMessage(gameId, messageName(turn.turn, 'action'), turn.action)
    await writeMessage(gameId, messageName(turn.turn, 'narration'), turn.narration)
    const turnCount = (await readTurns(gameId)).length
    await updateMetadata(gameId, (metadata) => ({ ...metadata, ...patch, turnCount }))
    return record
  }

  /**
   * Remove turns >= fromTurn (with their rendered cards) and messages numbered >= fromMessage
   * (default: the turn's own messages, 2 * fromTurn). Any removed turn clears the game's ending.
   */
  const truncate = async (gameId, { fromTurn, fromMessage = fromTurn * 2 }) => {
    await readMetadata(gameId)
    const [messages, turns, cards] = await Promise.all([
      fsp.readdir(fileOf(gameId, 'messages')).catch(missingDir),
      fsp.readdir(fileOf(gameId, 'turns')).catch(missingDir),
      fsp.readdir(fileOf(gameId, 'renders')).catch(missingDir)
    ])
    const doomedTurns = turns.filter(name => turnNumberOf(name) >= fromTurn)
    await Promise.all([
      ...messages.filter(name => messageNumber(name) >= fromMessage).map(name => fsp.rm(fileOf(gameId, 'messages', name), { force: true })),
      ...doomedTurns.map(name => fsp.rm(fileOf(gameId, 'turns', name), { force: true })),
      ...cards.filter(name => cardTurnOf(name) >= fromTurn).map(name => fsp.rm(fileOf(gameId, 'renders', name), { force: true }))
    ])
    const turnCount = (await readTurns(gameId)).length
    const ending = doomedTurns.length ? { outcome: 'incomplete', stopReason: null, summary: null } : {}
    await updateMetadata(gameId, (metadata) => ({ ...metadata, ...ending, turnCount }))
    return { success: true, deletedFrom: fromTurn, remainingTurns: turnCount }
  }

  const saveMap = (gameId, map) => writeJsonAtomic(fileOf(gameId, 'map.json'), map)

  const updateArea = async (gameId, areaId, updates = {}) => {
    await readMetadata(gameId)
    const file = fileOf(gameId, 'map.json')
    const map = await readJson(file)
    const areas = map.level?.areas
    if (!areas || !Object.hasOwn(areas, areaId)) throw new HttpError(404, `Area not found: ${areaId}`)
    const area = areas[areaId]
    if (typeof updates.description === 'string') area.description = updates.description
    if (typeof updates.name === 'string') area.name = updates.name
    if (updates.metadata && typeof updates.metadata === 'object') area.metadata = { ...area.metadata, ...updates.metadata }
    if (Array.isArray(updates.encounters)) area.metadata = { ...area.metadata, encounters: updates.encounters }
    if (Array.isArray(updates.items)) area.metadata = { ...area.metadata, items: updates.items }
    await writeJsonAtomic(file, map)
    return { success: true, areaId, area }
  }

  const remove = async (gameId) => {
    await readMetadata(gameId)
    await fsp.rm(gameDir(gameId), { recursive: true, force: true })
    return { success: true }
  }

  return {
    gameDir,
    exists,
    create,
    list,
    load,
    readMetadata,
    updateMetadata,
    writeMessage,
    writeInvitation,
    saveTurn,
    truncate,
    saveMap,
    updateArea,
    remove
  }
}

module.exports = { createGameRepository, messageName, mapAtTurn, resolveStartArea }
