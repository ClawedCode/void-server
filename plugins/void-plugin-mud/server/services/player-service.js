// Players: host/player personas stored as one JSON file each, with uploaded avatars.
// Avatars only ever arrive as base64 in a request body; nothing is fetched from a URL.
const fs = require('fs')
const path = require('path')
const { HttpError, assertSafeId, readJson, updateJson } = require('../lib/json-store')

const fsp = fs.promises

const MAX_AVATAR_BYTES = 2 * 1024 * 1024
const EXT_BY_MIME = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' }
const MIME_BY_EXT = Object.fromEntries(Object.entries(EXT_BY_MIME).map(([mime, ext]) => [ext, mime]))
const BASE64_PATTERN = /^[A-Za-z0-9+/]*={0,2}$/

// Image type from the leading bytes, or null when not a supported image
const sniffMime = (buf) => {
  if (buf.length >= 4 && buf.readUInt32BE(0) === 0x89504e47) return 'image/png'
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg'
  if (buf.length >= 12 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'image/webp'
  return null
}

const DEFAULT_STATS = { strength: 10, dexterity: 12, wisdom: 12, charisma: 10, constitution: 10, intelligence: 12 }
const EDITABLE = ['name', 'handle', 'personaPrompt', 'characterDescription', 'level', 'xp', 'stats', 'equipment']

const asText = (value, fallback = '') => (typeof value === 'string' ? value : fallback)
// Bounds match the players form; they also keep level-up arithmetic small
const MAX_LEVEL = 99
const MAX_XP = 1000000
const XP_PER_LEVEL = 100

// Non-negative integer clamped to [min, max]; fallback when value is not a finite non-negative number
const asCount = (value, fallback, min = 0, max = Number.MAX_SAFE_INTEGER) =>
  (Number.isFinite(value) && value >= 0 ? Math.min(max, Math.max(min, Math.floor(value))) : fallback)
const asLevel = (value, fallback) => asCount(value, fallback, 1, MAX_LEVEL)
const asXp = (value, fallback) => asCount(value, fallback, 0, MAX_XP)

const createPlayerService = ({ dirs }) => {
  const playerFile = (id) => path.join(dirs.playersDir, `${assertSafeId(id, 'player id')}.json`)
  const avatarFile = (name) => path.join(dirs.avatarsDir, path.basename(name))
  const notFound = (id) => new HttpError(404, `Player not found: ${id}`)

  const load = async (id) => {
    const player = await readJson(playerFile(id), null)
    if (!player) throw notFound(id)
    return player
  }

  // Copy of base with the editable fields of patch applied
  const applyPatch = (patch, base) => {
    const next = { ...base }
    for (const key of EDITABLE) {
      if (!Object.hasOwn(patch, key)) continue
      const value = patch[key]
      if (key === 'name') {
        if (typeof value !== 'string' || !value.trim()) throw new HttpError(400, 'name is required')
        next.name = value.trim()
      } else if (key === 'handle') next.handle = value ? asText(value) : null
      else if (key === 'level') next.level = asLevel(value, base.level)
      else if (key === 'xp') next.xp = asXp(value, base.xp)
      else if (key === 'stats' || key === 'equipment') {
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpError(400, `${key} must be an object`)
        next[key] = value
      } else next[key] = asText(value)
    }
    return next
  }

  const list = async () => {
    const names = await fsp.readdir(dirs.playersDir).catch(err => {
      if (err.code === 'ENOENT') return []
      throw err
    })
    const players = await Promise.all(names.filter(n => n.endsWith('.json')).map(n => readJson(path.join(dirs.playersDir, n))))
    return players.sort((a, b) => a.name.localeCompare(b.name))
  }

  const get = (id) => load(id)

  const create = async (body = {}) => {
    if (!asText(body.name).trim()) throw new HttpError(400, 'name is required')
    const id = assertSafeId(body.id || `player_${Date.now().toString(36)}`, 'player id')
    const now = new Date().toISOString()
    const player = applyPatch(body, {
      id,
      name: '',
      handle: null,
      personaPrompt: '',
      characterDescription: '',
      level: 1,
      xp: 0,
      stats: { ...DEFAULT_STATS },
      equipment: { weapon: null, armor: null, items: [] },
      record: { gamesPlayed: 0, victories: 0, deaths: 0, lastPlayed: null },
      avatar: null,
      createdAt: now,
      updatedAt: now
    })
    return updateJson(playerFile(id), null, (existing) => {
      if (existing) throw new HttpError(409, `Player ${id} already exists`)
      return [player, player]
    })
  }

  const update = (id, patch = {}) => updateJson(playerFile(id), null, (existing) => {
    if (!existing) throw notFound(id)
    const next = { ...applyPatch(patch, existing), updatedAt: new Date().toISOString() }
    return [next, next]
  })

  const remove = async (id) => {
    const player = await load(id)
    if (player.avatar) await fsp.rm(avatarFile(player.avatar), { force: true })
    await fsp.rm(playerFile(id), { force: true })
    return { success: true }
  }

  const setAvatar = async (id, { dataBase64, mimeType } = {}) => {
    await load(id)
    if (typeof dataBase64 !== 'string' || !BASE64_PATTERN.test(dataBase64)) throw new HttpError(400, 'dataBase64 must be a base64 string')
    if (Math.floor(dataBase64.length * 3 / 4) > MAX_AVATAR_BYTES + 3) throw new HttpError(400, 'Avatar exceeds 2 MB')
    const buf = Buffer.from(dataBase64, 'base64')
    if (buf.length > MAX_AVATAR_BYTES) throw new HttpError(400, 'Avatar exceeds 2 MB')
    const detected = sniffMime(buf)
    if (!detected) throw new HttpError(400, 'Avatar must be a PNG, JPEG or WebP image')
    if (detected !== mimeType) throw new HttpError(400, 'mimeType does not match the image data')

    const name = `${id}.${EXT_BY_MIME[detected]}`
    return updateJson(playerFile(id), null, async (existing) => {
      if (!existing) throw notFound(id)
      await fsp.mkdir(dirs.avatarsDir, { recursive: true })
      await fsp.writeFile(avatarFile(name), buf)
      if (existing.avatar && existing.avatar !== name) await fsp.rm(avatarFile(existing.avatar), { force: true })
      const next = { ...existing, avatar: name, updatedAt: new Date().toISOString() }
      return [next, next]
    })
  }

  // Stored avatar as { file, mimeType }, or null when the player has none
  const avatarInfo = async (id) => {
    const { avatar } = await load(id)
    const ext = avatar ? path.extname(avatar).slice(1) : ''
    if (!Object.hasOwn(MIME_BY_EXT, ext)) return null
    return { file: avatarFile(avatar), mimeType: MIME_BY_EXT[ext] }
  }

  const avatarDataUri = async (id) => {
    const info = await avatarInfo(id)
    if (!info) return null
    const buf = await fsp.readFile(info.file).catch(err => {
      if (err.code === 'ENOENT') return null
      throw err
    })
    return buf && `data:${info.mimeType};base64,${buf.toString('base64')}`
  }

  // outcome: { victory: boolean, xp?: number }; a victory adds xp and may level up
  const recordResult = (id, outcome = {}) => updateJson(playerFile(id), null, (existing) => {
    if (!existing) throw notFound(id)
    const next = { ...existing, record: { ...existing.record }, stats: { ...existing.stats } }
    next.record.gamesPlayed += 1
    next.record.lastPlayed = new Date().toISOString()
    if (outcome.victory) {
      next.record.victories += 1
      // Clamped so a huge reward (or a hand-edited file) cannot spin the level-up loop
      next.level = asLevel(existing.level, 1)
      next.xp = Math.min(MAX_XP, asXp(existing.xp, 0) + asXp(outcome.xp, 0))
      while (next.level < MAX_LEVEL && next.xp >= next.level * XP_PER_LEVEL) {
        next.xp -= next.level * XP_PER_LEVEL
        next.level += 1
        if (next.stats.strength >= 12) next.stats.strength += 1
        if (next.stats.wisdom >= 14) next.stats.wisdom += 1
        if (next.level % 2 === 0) next.stats.dexterity += 1
        if (next.level % 3 === 0) next.stats.charisma += 1
      }
    } else {
      next.record.deaths += 1
    }
    next.updatedAt = new Date().toISOString()
    return [next, next]
  })

  return { list, get, create, update, remove, setAvatar, avatarInfo, avatarDataUri, recordResult }
}

module.exports = { createPlayerService, MAX_AVATAR_BYTES, MAX_LEVEL, MAX_XP }
