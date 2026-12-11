// Staging area for generated worlds. staging/<id>/ holds:
//   meta.json    request, status (queued → running → ready | failed → promoted), summary, error
//   world.json   the staged map and its own new or changed library entries (items, NPCs, clues)
//   report.json  the world validator's report
//   backup/      written by promote(): a copy of every library file it changed, and manifest.json
// Nothing here touches the live library until promote(). It backs up every file it is about to change,
// writes them, and restores them all byte for byte if any write fails.
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const { HttpError, assertSafeId, readJson, writeJsonAtomic, withLock, updateJson } = require('../lib/json-store')
const { calculateStats, calculateDifficulty } = require('../services/content-service')
const { roomIds, roomOf, placed } = require('./world-model')

const fsp = fs.promises
const ASSET_FILES = { items: 'items.json', encounters: 'encounters.json', clues: 'clues.json' }
const SAFE_NAME = /^[A-Za-z0-9_-]{1,80}$/

// Strictly increasing millisecond stamps, so entries created in the same millisecond keep their order
let lastStamp = 0
const stamp = (now) => {
  lastStamp = Math.max(now, lastStamp + 1)
  return lastStamp
}

const summarize = (world, report) => {
  const ids = roomIds(world.map)
  const count = (kind) => ids.reduce((n, id) => n + placed(roomOf(world.map, id), kind).length, 0)
  return { rooms: ids.length, items: count('items'), encounters: count('encounters'), errors: report.counts.error, warnings: report.counts.warning }
}

const missingAsNull = (err) => {
  if (err.code === 'ENOENT') return null
  throw err
}

/**
 * @param {object} deps
 * @param {object} deps.dirs - data paths (stagingDir, mapsDir, mapsIndex, assetsDir, root)
 * @param {{ resolveInside: Function }} deps.lib
 * @param {Function} [deps.writeJson] - JSON writer used for the library files promote() changes (tests inject failures)
 */
const createStagingStore = ({ dirs, lib, writeJson = writeJsonAtomic, now = Date.now }) => {
  const dirOf = (id) => lib.resolveInside(dirs.stagingDir, assertSafeId(id, 'staging id'))
  const metaFile = (id) => path.join(dirOf(id), 'meta.json')

  const get = async (id) => {
    const meta = await readJson(metaFile(id), null)
    if (!meta) throw new HttpError(404, `Staged world not found: ${id}`)
    return meta
  }

  const list = async () => {
    const names = await fsp.readdir(dirs.stagingDir).catch(err => (err.code === 'ENOENT' ? [] : Promise.reject(err)))
    const metas = await Promise.all(names.filter(name => SAFE_NAME.test(name))
      .map(name => readJson(path.join(dirs.stagingDir, name, 'meta.json'), null)))
    return metas.filter(Boolean).sort((a, b) => a.seq - b.seq)
  }

  const update = (id, patch) => updateJson(metaFile(id), null, (meta) => {
    if (!meta) throw new HttpError(404, `Staged world not found: ${id}`)
    const next = { ...meta, ...patch, updatedAt: new Date().toISOString() }
    return [next, next]
  })

  const create = async (request) => {
    const seq = stamp(now())
    const id = `stg_${seq}_${crypto.randomBytes(3).toString('hex')}`
    const at = new Date(seq).toISOString()
    const meta = {
      id,
      seq,
      status: 'queued',
      request,
      mapId: request.replaceMapId || `map_${id}`,
      createdAt: at,
      updatedAt: at,
      startedAt: null,
      finishedAt: null,
      promotedAt: null,
      error: null,
      summary: null
    }
    await writeJsonAtomic(metaFile(id), meta)
    return meta
  }

  const saveResult = async (id, world, report) => {
    await writeJsonAtomic(path.join(dirOf(id), 'world.json'), world)
    await writeJsonAtomic(path.join(dirOf(id), 'report.json'), report)
    return update(id, { status: 'ready', finishedAt: new Date().toISOString(), error: null, summary: summarize(world, report) })
  }

  const readGenerated = (name) => async (id) => {
    const data = await readJson(path.join(dirOf(id), name), null)
    if (data === null) throw new HttpError(409, `Staged world ${id} has not been generated`)
    return data
  }
  const readWorld = readGenerated('world.json')
  const readReport = readGenerated('report.json')

  // ---- promotion ----

  const relative = (file) => path.relative(dirs.root, file).split(path.sep).join('/')
  const absolute = (rel) => lib.resolveInside(dirs.root, ...rel.split('/'))

  // Copies each target (or notes that it does not exist yet) into staging/<id>/backup/
  const backupFiles = async (id, targets) => {
    const dir = path.join(dirOf(id), 'backup')
    await fsp.rm(dir, { recursive: true, force: true })
    await fsp.mkdir(dir, { recursive: true })
    const files = []
    for (const [n, file] of targets.entries()) {
      const text = await fsp.readFile(file, 'utf8').catch(missingAsNull)
      const backup = text === null ? null : `${n}.json`
      if (backup) await fsp.writeFile(path.join(dir, backup), text)
      files.push({ file: relative(file), existed: text !== null, backup })
    }
    await writeJsonAtomic(path.join(dir, 'manifest.json'), { stagingId: id, createdAt: new Date().toISOString(), files })
    return { dir, files }
  }

  // Puts every backed-up file back exactly as it was and removes files that did not exist
  const restore = async ({ dir, files }) => {
    for (const { file, existed, backup } of files) {
      const target = absolute(file)
      if (!existed) {
        await fsp.rm(target, { force: true })
        continue
      }
      const tmp = `${target}.${process.pid}.restore.tmp`
      await fsp.writeFile(tmp, await fsp.readFile(path.join(dir, backup)))
      await fsp.rename(tmp, target)
    }
  }

  // Read-modify-write under the same per-file lock the content service uses
  const rewrite = (file, fallback, change) => withLock(`update:${file}`, async () => {
    await writeJson(file, change(await readJson(file, fallback)))
  })

  const mapRecord = ({ world, mapId, theme, request, previous }) => {
    const stats = calculateStats(world.map)
    return {
      ...world.map,
      id: mapId,
      theme,
      name: previous?.name || world.map.name || mapId,
      description: previous?.description ?? world.map.description ?? '',
      notes: previous?.notes ?? '',
      tags: previous?.tags || ['generated', 'staged'],
      source: 'staged',
      sourceGameId: null,
      seed: world.map.metadata?.seed ?? request.seed,
      stats,
      difficulty: calculateDifficulty({ stats }),
      createdAt: previous?.createdAt || new Date().toISOString(),
      timesUsed: previous?.timesUsed || 0,
      averageRating: previous?.averageRating ?? null
    }
  }

  /**
   * Writes the staged world into the library: its new or changed items/NPCs/clues, the map file and its
   * index entry (a replacement keeps the map's name, tags and counters). One promotion at a time.
   */
  const promote = (id, { acceptErrors = false } = {}) => withLock('mud:staging:promote', async () => {
    const meta = await get(id)
    if (meta.status !== 'ready') throw new HttpError(409, `Staged world ${id} is ${meta.status}, not ready`)
    const errors = meta.summary?.errors || 0
    if (errors && !acceptErrors) throw new HttpError(409, `Staged world ${id} has ${errors} validator errors; promote it anyway with acceptErrors`)

    const world = await readWorld(id)
    const mapId = assertSafeId(meta.mapId, 'map id')
    const index = await readJson(dirs.mapsIndex, { _meta: {}, maps: [] })
    const existing = (index.maps || []).find(m => m.id === mapId) || null
    if (meta.request.replaceMapId && !existing) throw new HttpError(409, `Map ${mapId} no longer exists`)
    if (!meta.request.replaceMapId && existing) throw new HttpError(409, `Map ${mapId} already exists`)
    const theme = assertSafeId(existing?.theme || meta.request.theme, 'map theme')
    const mapFile = lib.resolveInside(dirs.mapsDir, theme, `${mapId}.json`)
    const kinds = Object.keys(ASSET_FILES).filter(kind => Object.keys(world.assets?.[kind] || {}).length)
    const assetFile = (kind) => path.join(dirs.assetsDir, ASSET_FILES[kind])

    const backup = await backupFiles(id, [...kinds.map(assetFile), mapFile, dirs.mapsIndex])
    const apply = async () => {
      for (const kind of kinds) {
        await rewrite(assetFile(kind), { _meta: {} }, (data) => ({
          ...data,
          ...world.assets[kind],
          _meta: { ...data._meta, lastUpdated: new Date().toISOString() }
        }))
      }
      const previous = existing ? await readJson(mapFile, null) : null
      const record = mapRecord({ world, mapId, theme, request: meta.request, previous })
      await writeJson(mapFile, record)
      const { level, ...entry } = record
      await rewrite(dirs.mapsIndex, { _meta: {}, maps: [] }, (data) => {
        const maps = (data.maps || []).filter(m => m.id !== mapId)
        const at = (data.maps || []).findIndex(m => m.id === mapId)
        maps.splice(at === -1 ? maps.length : at, 0, { ...entry, filepath: `${theme}/${mapId}.json` })
        return { ...data, maps, _meta: { ...data._meta, lastUpdated: new Date().toISOString() } }
      })
    }
    await apply().catch(async (err) => {
      await restore(backup)
      throw new HttpError(500, `Promotion of ${id} failed and was rolled back: ${err.message}`)
    })
    return update(id, { status: 'promoted', promotedAt: new Date().toISOString() })
  })

  // Removes a staged world (and any promotion backup); a generating one must finish first
  const discard = async (id) => {
    const meta = await get(id)
    if (meta.status === 'running') throw new HttpError(409, `Staged world ${id} is generating; discard it when it has finished`)
    await fsp.rm(dirOf(id), { recursive: true, force: true })
    return meta
  }

  return { create, list, get, update, saveResult, readWorld, readReport, promote, discard }
}

module.exports = { createStagingStore }
