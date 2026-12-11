const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')
const lib = require('../../../server/lib/safe-path')
const { writeJsonAtomic } = require('../server/lib/json-store')
const { createContentService } = require('../server/services/content-service')
const { createStagingStore } = require('../server/world/staging-store')
const { diffWorld } = require('../server/world/world-diff')
const { createWorldSource } = require('../server/world/world-source')
const { seededDirs, snapshot, LIBRARY_MAP, ENCOUNTERS } = require('./support/world-fixture')

const REQUEST = { theme: 'terminal', size: 'small', seed: 5, roomCount: 5, replaceMapId: null }

// Library state outside the staging directory, for before/after comparisons
const library = (dirs) => Object.fromEntries(Object.entries(snapshot(dirs.root)).filter(([file]) => !file.startsWith('staging')))

const setup = async (t, deps = {}) => {
  t.mock.method(console, 'log', () => {})
  const dirs = await seededDirs(t, 'mud-staging-')
  const content = createContentService({ dirs, generate: async () => { throw new Error('no AI here') } })
  const store = createStagingStore({ dirs, lib, ...deps })
  const source = createWorldSource({ content, staging: store })
  return { dirs, content, store, source }
}

// A staged replacement of the starter dungeon: R2 reworded, R7 dropped, a new room R8, one new NPC
// and a changed copy of a library NPC
const stagedReplacement = async (content) => {
  const map = structuredClone(await content.maps.get(LIBRARY_MAP))
  map.level.areas.R2.description = 'Rewritten by the model.'
  delete map.level.areas.R7
  delete map.level.navigation.R7
  map.level.navigation.R6 = { south: 'R5', east: 'R8' }
  map.level.areas.R8 = { id: 'R8', name: 'Annex', description: 'A new annex.', type: 'exit', metadata: { items: [], encounters: [{ id: 'rat', defeated: false }], clues: [] } }
  map.level.navigation.R8 = { west: 'R6' }
  const rogue = await content.get('encounters', 'rogue_bot')
  return {
    map,
    assets: { items: {}, encounters: { rat: { ...ENCOUNTERS.rat, theme: 'terminal' }, rogue_bot: { ...rogue, hp: rogue.hp + 5 } }, clues: {} }
  }
}

const newWorld = async (content, mapId) => {
  const map = structuredClone(await content.maps.get(LIBRARY_MAP))
  return { map: { ...map, id: mapId, name: 'Staged dungeon' }, assets: { items: {}, encounters: { rat: { ...ENCOUNTERS.rat, theme: 'terminal' } }, clues: {} } }
}

const readyEntry = async (store, world, request = REQUEST) => {
  const entry = await store.create(request)
  await store.saveResult(entry.id, world, { passed: true, counts: { error: 0, warning: 0 }, issues: [] })
  return store.get(entry.id)
}

test('staging store: entries are created queued, listed oldest first, updated and read back', async (t) => {
  const { store } = await setup(t)
  const a = await store.create(REQUEST)
  const b = await store.create({ ...REQUEST, seed: 6 })
  assert.match(a.id, /^stg_\d+_[0-9a-f]{6}$/)
  assert.equal(a.status, 'queued')
  assert.equal(a.mapId, `map_${a.id}`)
  assert.deepEqual((await store.list()).map(e => e.id), [a.id, b.id])
  assert.equal((await store.update(a.id, { status: 'running' })).status, 'running')
  assert.equal((await store.get(a.id)).status, 'running')
  await assert.rejects(store.get('stg_missing'), { status: 404 })
  await assert.rejects(store.get('../x'), { status: 400 })
})

test('diffWorld: a new map is all additions; a replacement lists added, removed and changed rooms, exits and NPCs', async (t) => {
  const { content, source } = await setup(t)
  const current = await source.load({ source: 'map', id: LIBRARY_MAP })
  const assets = current.assets

  const fresh = diffWorld({ map: null, assets }, await newWorld(content, 'map_new'))
  assert.equal(fresh.target.replaces, false)
  assert.equal(fresh.rooms.added.length, 7)
  assert.equal(fresh.exits.added.length, 12)
  assert.deepEqual(fresh.encounters.added.map(e => e.id), ['rat'])
  assert.deepEqual(fresh.encounters.changed, [])

  const replacement = diffWorld(current, await stagedReplacement(content))
  assert.equal(replacement.target.replaces, true)
  assert.deepEqual(replacement.rooms.added.map(r => r.id), ['R8'])
  assert.deepEqual(replacement.rooms.removed.map(r => r.id), ['R7'])
  assert.deepEqual(replacement.rooms.changed, [{ id: 'R2', name: 'Memory Banks', fields: ['description'] }])
  assert.deepEqual(replacement.exits.added, [{ room: 'R8', direction: 'west', to: 'R6' }])
  assert.deepEqual(replacement.exits.removed, [{ room: 'R7', direction: 'west', to: 'R6' }])
  assert.deepEqual(replacement.exits.changed, [{ room: 'R6', direction: 'east', from: 'R7', to: 'R8' }])
  assert.deepEqual(replacement.encounters.added.map(e => e.id), ['rat'])
  assert.deepEqual(replacement.encounters.changed, [{ id: 'rogue_bot', name: 'Rogue Maintenance Bot', fields: ['hp'] }])
  assert.deepEqual(replacement.counts, { added: 3, removed: 2, changed: 3 })
})

test('staging store: promoting a new map adds it and its NPCs to the library, with a backup manifest', async (t) => {
  const { dirs, content, store } = await setup(t)
  const entry = await readyEntry(store, await newWorld(content, 'ignored'))
  const result = await store.promote(entry.id)
  assert.equal(result.status, 'promoted')
  assert.equal(result.mapId, entry.mapId)

  const saved = await content.maps.get(entry.mapId)
  assert.equal(saved.source, 'staged')
  assert.equal(Object.keys(saved.level.areas).length, 7)
  assert.equal(saved.stats.areaCount, 7)
  assert.ok((await content.maps.index()).some(m => m.id === entry.mapId && m.filepath === `terminal/${entry.mapId}.json`))
  assert.equal((await content.get('encounters', 'rat')).name, 'Rat')

  const manifest = JSON.parse(fs.readFileSync(path.join(dirs.stagingDir, entry.id, 'backup', 'manifest.json'), 'utf8'))
  const byFile = Object.fromEntries(manifest.files.map(f => [f.file, f.existed]))
  assert.deepEqual(byFile, { 'assets/encounters.json': true, [`maps/terminal/${entry.mapId}.json`]: false, 'maps/index.json': true })
})

test('staging store: promoting a replacement swaps the level, keeps the map record and backs up the old file', async (t) => {
  const { dirs, content, store } = await setup(t)
  const before = fs.readFileSync(path.join(dirs.mapsDir, 'terminal', `${LIBRARY_MAP}.json`), 'utf8')
  const oldRecord = await content.maps.get(LIBRARY_MAP)
  const oldRogueHp = (await content.get('encounters', 'rogue_bot')).hp
  const entry = await readyEntry(store, await stagedReplacement(content), { ...REQUEST, replaceMapId: LIBRARY_MAP })
  assert.equal(entry.mapId, LIBRARY_MAP)

  await store.promote(entry.id)
  const saved = await content.maps.get(LIBRARY_MAP)
  assert.equal(saved.level.areas.R2.description, 'Rewritten by the model.')
  assert.equal(saved.name, oldRecord.name)
  assert.equal(saved.createdAt, oldRecord.createdAt)
  assert.equal((await content.maps.index()).filter(m => m.id === LIBRARY_MAP).length, 1)
  assert.equal((await content.get('encounters', 'rogue_bot')).hp, oldRogueHp + 5)

  const manifest = JSON.parse(fs.readFileSync(path.join(dirs.stagingDir, entry.id, 'backup', 'manifest.json'), 'utf8'))
  const mapBackup = manifest.files.find(f => f.file === `maps/terminal/${LIBRARY_MAP}.json`)
  assert.equal(fs.readFileSync(path.join(dirs.stagingDir, entry.id, 'backup', mapBackup.backup), 'utf8'), before)
})

test('staging store: a failed promotion is rolled back byte for byte and the entry stays ready', async (t) => {
  const failing = async (file, data) => {
    if (file.endsWith(`${path.sep}index.json`)) throw new Error('disk full')
    return writeJsonAtomic(file, data)
  }
  const { dirs, content, store } = await setup(t, { writeJson: failing })
  const entry = await readyEntry(store, await stagedReplacement(content), { ...REQUEST, replaceMapId: LIBRARY_MAP })
  const before = library(dirs)

  await assert.rejects(store.promote(entry.id), (err) => {
    assert.equal(err.status, 500)
    assert.match(err.message, /rolled back.*disk full/)
    return true
  })
  assert.deepEqual(library(dirs), before)
  assert.equal((await store.get(entry.id)).status, 'ready')
})

test('staging store: promote needs a ready entry and refuses validator errors unless accepted', async (t) => {
  const { content, store } = await setup(t)
  const queued = await store.create(REQUEST)
  await assert.rejects(store.promote(queued.id), { status: 409 })

  const entry = await store.create(REQUEST)
  await store.saveResult(entry.id, await newWorld(content, 'x'), { passed: false, counts: { error: 2, warning: 0 }, issues: [] })
  await assert.rejects(store.promote(entry.id), /2 validator errors/)
  assert.equal((await store.promote(entry.id, { acceptErrors: true })).status, 'promoted')
  await assert.rejects(store.promote(entry.id), { status: 409 })
})

test('staging store: discard removes the entry and its files, except while it is generating', async (t) => {
  const { dirs, content, store } = await setup(t)
  const entry = await readyEntry(store, await newWorld(content, 'x'))
  const before = library(dirs)
  assert.equal((await store.discard(entry.id)).status, 'ready')
  assert.equal(fs.existsSync(path.join(dirs.stagingDir, entry.id)), false)
  await assert.rejects(store.get(entry.id), { status: 404 })
  assert.deepEqual(library(dirs), before)

  const busy = await store.create(REQUEST)
  await store.update(busy.id, { status: 'running' })
  await assert.rejects(store.discard(busy.id), { status: 409 })
})

test('world source: a staged world is played with the library assets plus its own', async (t) => {
  const { content, store, source } = await setup(t)
  const entry = await readyEntry(store, await stagedReplacement(content))
  const world = await source.load({ source: 'staging', id: entry.id })
  assert.ok(world.map.level.areas.R8)
  assert.equal(world.assets.encounters.rat.name, 'Rat')
  assert.ok(world.assets.items.health_potion, 'library items are included')
  await assert.rejects(source.load({ source: 'disk', id: 'x' }), { status: 400 })
  const queued = await store.create(REQUEST)
  await assert.rejects(source.load({ source: 'staging', id: queued.id }), { status: 409 })
})
