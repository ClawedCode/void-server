const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { createContentService } = require('../server/services/content-service')
const { seedIfEmpty } = require('../server/seed')
require('./support/core-lib')

const STARTER = path.join(__dirname, '..', 'starter')

const makeDirs = (root) => ({
  root,
  themesFile: path.join(root, 'themes.json'),
  templatesFile: path.join(root, 'templates.json'),
  assetsDir: path.join(root, 'assets'),
  invitationsFile: path.join(root, 'invitations.json'),
  mapsDir: path.join(root, 'maps'),
  mapsIndex: path.join(root, 'maps', 'index.json')
})

const setup = async (t, generate = async () => { throw new Error('generate not expected') }) => {
  const dirs = makeDirs(fs.mkdtempSync(path.join(os.tmpdir(), 'mud-content-')))
  await seedIfEmpty(dirs, STARTER)
  t.mock.method(console, 'log', () => {})
  return { dirs, service: createContentService({ dirs, generate }) }
}

test('CRUD round-trip for items', async (t) => {
  const { service } = await setup(t)
  const before = (await service.list('items')).length

  const created = await service.create('items', { id: 'test_lantern', name: 'Lantern', type: 'light_source' })
  assert.equal(created.theme, 'any')
  assert.equal((await service.list('items')).length, before + 1)
  assert.equal((await service.get('items', 'test_lantern')).name, 'Lantern')

  const updated = await service.update('items', 'test_lantern', { name: 'Brass Lantern', id: 'ignored' })
  assert.equal(updated.name, 'Brass Lantern')
  assert.equal(updated.id, 'test_lantern')

  await service.remove('items', 'test_lantern')
  assert.equal((await service.list('items')).length, before)
  await assert.rejects(service.get('items', 'test_lantern'), { status: 404 })
  await assert.rejects(service.create('items', { id: 'rusty_sword', name: 'dup' }), { status: 409 })
  await assert.rejects(service.get('items', '../x'), { status: 400 })
  await assert.rejects(service.create('items', { id: '_meta', name: 'x' }), { status: 409 })
})

test('generateEntries uses injected generate and saves results', async (t) => {
  const calls = []
  const reply = JSON.stringify([
    { id: 'bone_key', name: 'Bone Key', type: 'key_item', description: 'Cold.' },
    { id: 'rusty_sword', name: 'Another Sword', type: 'weapon', description: 'Dup id.' },
    { id: 'nameless', name: '  ' }
  ])
  const { service } = await setup(t, async (req) => { calls.push(req); return '```json\n' + reply + '\n```' })

  const saved = await service.generateEntries('items', { theme: 'terminal', count: 3, prompt: 'make it spooky' })
  assert.equal(calls.length, 1)
  assert.match(calls[0].prompt, /Generate 3 new item entries/)
  assert.match(calls[0].prompt, /make it spooky/)
  assert.deepEqual(saved.map(i => i.id), ['bone_key', 'rusty_sword_1'])
  assert.ok(saved.every(i => i.theme === 'terminal'))
  assert.equal((await service.get('items', 'bone_key')).name, 'Bone Key')
  assert.equal((await service.get('items', 'rusty_sword')).name, 'Rusty Sword')
})

test('generateEntries rejects garbage replies with 502 and writes nothing', async (t) => {
  const { service } = await setup(t, async () => 'not json at all')
  const before = await service.list('clues')
  await assert.rejects(service.generateEntries('clues', { count: 2 }), { status: 502 })
  assert.deepEqual(await service.list('clues'), before)
})

test('generateEntries propagates a generate failure untouched', async (t) => {
  const { service } = await setup(t, async () => { const e = new Error('down'); e.status = 503; throw e })
  await assert.rejects(service.generateEntries('encounters', {}), { status: 503 })
})

test('maps.get rejects theme "../x"', async (t) => {
  const { service, dirs } = await setup(t)
  const index = JSON.parse(fs.readFileSync(dirs.mapsIndex, 'utf8'))
  index.maps.push({ id: 'evil', name: 'Evil', theme: '../x', filepath: '../x/evil.json' })
  fs.writeFileSync(dirs.mapsIndex, JSON.stringify(index))
  await assert.rejects(service.maps.get('evil'), { status: 400 })
  await assert.rejects(service.maps.get('../evil'), { status: 400 })
  await assert.rejects(service.maps.get('missing'), { status: 404 })
  await assert.rejects(service.maps.save({ mapData: { theme: '../x', level: { areas: {} } } }), { status: 400 })
})

test('maps.generate returns {level, gameMap}', async (t) => {
  const { service } = await setup(t)
  const result = await service.maps.generate({ theme: 'terminal', seed: 42, size: 'small' })
  assert.ok(result.level.areas && Object.keys(result.level.areas).length > 1)
  assert.equal(result.gameMap.level.seed, result.level.seed)
  assert.equal(result.theme, 'terminal')
  assert.equal(result.seed, 42)

  const templated = await service.maps.generate({ theme: 'terminal', seed: 7, templateId: 'hero_journey' })
  assert.ok(templated.level.areas)

  await assert.rejects(service.maps.generate({ theme: 'nope' }), { status: 404 })
  await assert.rejects(service.maps.generate({ theme: 'terminal', templateId: 'nope' }), { status: 404 })
  await assert.rejects(service.maps.generate({ theme: 'terminal', seed: 'abc' }), { status: 400 })
  await assert.rejects(service.maps.generate({}), { status: 400 })
})

test('maps save/get/use/update/remove round-trip', async (t) => {
  const { service, dirs } = await setup(t)
  const { gameMap } = await service.maps.generate({ theme: 'terminal', seed: 5 })
  const startCount = (await service.maps.index()).length

  const saved = await service.maps.save({ mapData: { ...gameMap, theme: 'terminal', id: 'map_t12', name: 'T12' } })
  assert.equal(saved.id, 'map_t12')
  assert.ok(saved.stats.areaCount > 1)
  assert.ok(fs.existsSync(path.join(dirs.mapsDir, 'terminal', 'map_t12.json')))
  assert.equal((await service.maps.index()).length, startCount + 1)
  assert.equal((await service.maps.index()).find(m => m.id === 'map_t12').level, undefined)
  await assert.rejects(service.maps.save({ mapData: { ...gameMap, theme: 'terminal', id: 'map_t12' } }), { status: 409 })

  assert.equal((await service.maps.get('map_t12')).name, 'T12')
  assert.equal((await service.maps.use('map_t12')).timesUsed, 1)
  const updated = await service.maps.update('map_t12', { name: 'Renamed', theme: 'void', timesUsed: 99 })
  assert.equal(updated.name, 'Renamed')
  assert.equal(updated.theme, 'terminal')
  assert.equal(updated.timesUsed, 1)
  assert.equal((await service.maps.list()).find(m => m.id === 'map_t12').name, 'Renamed')

  await service.maps.remove('map_t12')
  assert.equal((await service.maps.index()).length, startCount)
  await assert.rejects(service.maps.get('map_t12'), { status: 404 })
})

test('themes CRUD and templates CRUD', async (t) => {
  const { service } = await setup(t)
  const themes = await service.themes.list()
  assert.ok(themes.find(th => th.id === 'terminal' && th.editable))
  const created = await service.themes.create({ id: 'test_theme', name: 'Test' })
  assert.equal(created.editable, true)
  await assert.rejects(service.themes.create({ id: 'test_theme' }), { status: 409 })
  await assert.rejects(service.themes.create({ id: '../bad' }), { status: 400 })
  assert.equal((await service.themes.update('test_theme', { name: 'Renamed' })).name, 'Renamed')
  await service.themes.remove('test_theme')
  await assert.rejects(service.themes.get('test_theme'), { status: 404 })

  const tpl = await service.templates.create({ id: 'my_tpl', name: 'Mine' })
  assert.equal(tpl.id, 'my_tpl')
  assert.equal((await service.templates.update('my_tpl', { name: 'Changed' })).name, 'Changed')
  assert.ok((await service.templates.list()).my_tpl)
  await service.templates.remove('my_tpl')
  await assert.rejects(service.templates.get('my_tpl'), { status: 404 })
})

test('invitations CRUD, byTheme, use, generate', async (t) => {
  const { service } = await setup(t, async () => JSON.stringify([{ text: 'Enter. Reply yes.' }, { nope: 1 }]))
  const created = await service.invitations.create({ text: 'Hello', theme: 'void' })
  assert.equal(created.timesUsed, 0)
  assert.ok((await service.invitations.byTheme('void')).some(i => i.id === created.id))
  assert.equal((await service.invitations.use(created.id)).timesUsed, 1)
  const updated = await service.invitations.update(created.id, { text: 'Changed', timesUsed: 50 })
  assert.equal(updated.text, 'Changed')
  assert.equal(updated.timesUsed, 1)
  await assert.rejects(service.invitations.create({ theme: 'void' }), { status: 400 })

  const generated = await service.invitations.generate({ theme: 'void', count: 2 })
  assert.equal(generated.length, 1)
  assert.equal(generated[0].theme, 'void')
  assert.ok((await service.invitations.get(generated[0].id)))

  await service.invitations.remove(created.id)
  await assert.rejects(service.invitations.get(created.id), { status: 404 })
})

test('enrichAffinity applies only known ids', async (t) => {
  const { service } = await setup(t, async () => JSON.stringify({
    items: [{ id: 'rusty_sword', preferredDepth: 'late' }, { id: 'ghost_item', preferredDepth: 'x' }],
    encounters: 'bad'
  }))
  const result = await service.themes.enrichAffinity('terminal')
  assert.equal(result.summary.items, 1)
  assert.equal(result.total, 1)
  assert.equal((await service.get('items', 'rusty_sword')).preferredDepth, 'late')
  await assert.rejects(service.get('items', 'ghost_item'), { status: 404 })
})

test('prototype-named ids are missing, never inherited', async (t) => {
  const { service } = await setup(t, async () => JSON.stringify({
    items: [{ id: 'constructor', preferredDepth: 'late' }, { id: '__proto__', polluted: true }, { id: 'toString' }]
  }))
  for (const id of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
    await assert.rejects(service.get('items', id), { status: 404 }, id)
    await assert.rejects(service.update('items', id, { name: 'x' }), { status: 404 }, id)
    await assert.rejects(service.remove('items', id), { status: 404 }, id)
    await assert.rejects(service.themes.get(id), { status: 404 }, id)
    await assert.rejects(service.themes.update(id, { name: 'x' }), { status: 404 }, id)
    await assert.rejects(service.templates.get(id), { status: 404 }, id)
    await assert.rejects(service.templates.update(id, { name: 'x' }), { status: 404 }, id)
  }

  const result = await service.themes.enrichAffinity(null)
  assert.equal(result.total, 0)
  assert.equal({}.polluted, undefined)

  // A prototype-named id is an ordinary new entry; __proto__ cannot be stored as a key
  assert.equal((await service.create('items', { id: 'constructor', name: 'Builder' })).name, 'Builder')
  assert.equal((await service.get('items', 'constructor')).name, 'Builder')
  await assert.rejects(service.create('items', { id: '__proto__', name: 'x' }), { status: 409 })
  await assert.rejects(service.themes.create({ id: '__proto__', name: 'x' }), { status: 400 })
  await assert.rejects(service.templates.create({ id: '__proto__', name: 'x' }), { status: 400 })
  await assert.rejects(service.maps.generate({ theme: 'constructor' }), { status: 404 })
})

test('encounter xp is clamped on create, update, generate and enrichment', async (t) => {
  let reply = JSON.stringify([{ id: 'xp_hog', name: 'XP Hog', type: 'monster', hp: 20, xp: 1e30 }])
  const { service } = await setup(t, async () => reply)

  assert.equal((await service.create('encounters', { id: 'greedy', name: 'Greedy', xp: 1e30 })).xp, 10000)
  assert.equal((await service.update('encounters', 'greedy', { xp: -50 })).xp, 0)
  assert.equal((await service.update('encounters', 'greedy', { xp: 'lots' })).xp, 0)
  assert.equal((await service.update('encounters', 'greedy', { xp: 120 })).xp, 120)
  assert.equal((await service.create('items', { id: 'xp_item', name: 'Item', xp: 1e30 })).xp, 1e30)

  const [generated] = await service.generateEntries('encounters', { count: 1 })
  assert.equal(generated.xp, 10000)

  reply = JSON.stringify({ encounters: [{ id: 'greedy', xp: 1e30 }] })
  await service.themes.enrichAffinity(null)
  assert.equal((await service.get('encounters', 'greedy')).xp, 10000)
})

test('maps.generate clamps room count, floors, loops and chances to the form ranges', async (t) => {
  const { service } = await setup(t)
  t.mock.method(console, 'warn', () => {})
  const started = Date.now()
  const result = await service.maps.generate({
    theme: 'terminal',
    seed: 11,
    size: 'xl',
    config: { roomCount: 1e9, loops: 1e9, secretChance: 1e6, difficulty: 99 }
  })
  assert.ok(Object.keys(result.level.areas).length <= 30)
  assert.equal(result.gameMap.difficulty.rating, 5)

  const layered = await service.maps.generate({
    theme: 'terminal',
    seed: 11,
    size: 'xl',
    config: { roomCount: 1e9, floors: 1e6, loops: 3, verticalConnectionChance: -5 }
  })
  assert.equal(layered.level.floorCount, 3)
  assert.ok(Object.keys(layered.level.areas).length <= 30)
  assert.ok(Date.now() - started < 10000)

  const small = await service.maps.generate({ theme: 'terminal', seed: 3, size: 'small', config: { roomCount: -4, floors: 'x', loops: -1 } })
  assert.ok(Object.keys(small.level.areas).length >= 1)
  await assert.rejects(service.maps.generate({ theme: 'terminal', seed: 3, config: { roomCount: 4, floors: 2 } }), { status: 400 })
})
