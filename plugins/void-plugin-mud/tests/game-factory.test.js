const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const lib = require('../../../server/lib/safe-path')
const { HttpError } = require('../server/lib/json-store')
const { createGameFactory, createHero, normalizeLevel, resolveInvitation } = require('../server/services/game-factory')
const { createGameRepository } = require('../server/services/game-repository')
const { createContentService } = require('../server/services/content-service')
const { createPlayerService } = require('../server/services/player-service')
const { seedIfEmpty } = require('../server/seed')

const NOW = 1765400000000

const sampleTheme = (extra = {}) => ({ id: 'liminal', name: 'Liminal', invitations: [{ text: 'come in' }], ...extra })

const playerRecord = (id, extra = {}) => ({
  id,
  name: id === 'host' ? 'Host' : 'Hero',
  personaPrompt: '',
  level: 1,
  xp: 0,
  stats: { strength: 11 },
  equipment: { weapon: null, armor: null, items: [] },
  ...extra
})

const stubPlayers = (records = { host: playerRecord('host'), hero: playerRecord('hero') }) => ({
  get: async (id) => {
    if (!Object.hasOwn(records, id)) throw new HttpError(404, `Player not found: ${id}`)
    return records[id]
  }
})

const stubContent = ({ library = [], theme = sampleTheme(), map } = {}) => {
  const calls = { used: [], mapUses: [], saved: [] }
  return {
    calls,
    themes: {
      get: async (id) => {
        if (id !== theme.id) throw new HttpError(404, `Theme not found: ${id}`)
        return theme
      }
    },
    invitations: {
      byTheme: async () => library,
      use: async (id) => { calls.used.push(id) }
    },
    maps: {
      get: async (id) => {
        if (!map || id !== map.id) throw new HttpError(404, `Map not found: ${id}`)
        return map
      },
      use: async (id) => { calls.mapUses.push(id) }
    }
  }
}

const libraryMap = () => ({
  id: 'catacombs',
  name: 'Catacombs',
  tags: ['saved'],
  metadata: {},
  level: { rooms: { R1: { type: 'start' }, R2: {} } }
})

const tmpRepo = (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mud-factory-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const dirs = { gamesDir: path.join(root, 'games') }
  return { root, dirs, repo: createGameRepository({ dirs, lib }) }
}

test('normalizeLevel migrates legacy rooms to areas', () => {
  assert.deepEqual(normalizeLevel({ rooms: { R1: {} } }), { areas: { R1: {} } })
  // An explicit areas map wins and the legacy key is dropped
  assert.deepEqual(normalizeLevel({ areas: { A1: {} }, rooms: { R1: {} } }), { areas: { A1: {} } })
})

test('createHero seeds the hero from the player record', () => {
  const hero = createHero(playerRecord('hero', {
    name: 'Zed',
    level: 3,
    xp: 120,
    equipment: { weapon: { id: 'rusty_sword', name: 'Rusty Sword', type: 'weapon', damage: '1d6' }, armor: null, items: [{ id: 'torch', name: 'Torch' }] }
  }))
  assert.equal(hero.name, 'Zed')
  assert.equal(hero.level, 3)
  assert.equal(hero.xp, 120)
  assert.deepEqual(hero.hp, { current: 30, max: 30 })
  assert.equal(hero.stats.strength, 11)
  assert.equal(hero.equipment.weapon.id, 'rusty_sword')
  assert.deepEqual(hero.inventory.map(item => item.id), ['rusty_sword', 'torch'])
})

test('createHero falls back to the library starting weapon', () => {
  const hero = createHero(playerRecord('hero'), {
    worn_keyboard: { id: 'worn_keyboard', name: 'Heavy Keyboard', type: 'weapon', damage: '1d8', bonus: 2 }
  })
  assert.deepEqual(hero.equipment.weapon, { id: 'worn_keyboard', name: 'Heavy Keyboard', damage: '1d8', bonus: 2 })
  assert.deepEqual(hero.hp, { current: 20, max: 20 })
  assert.equal(createHero(null).equipment.weapon.damage, '1d4')
})

test('resolveInvitation prefers a library invitation for the theme and counts its use', async () => {
  const content = stubContent({ library: [{ id: 'inv_1', text: 'enter', theme: 'liminal' }] })
  const result = await resolveInvitation({ content, theme: sampleTheme(), random: () => 0 })
  assert.deepEqual(result, { text: 'enter', variant: 'inv_1', source: 'library' })
  assert.deepEqual(content.calls.used, ['inv_1'])
})

test('resolveInvitation falls back to a theme variant', async () => {
  const result = await resolveInvitation({ content: stubContent(), theme: sampleTheme(), random: () => 0 })
  assert.deepEqual(result, { text: 'come in', variant: 0, source: 'theme' })
})

test('resolveInvitation asks the narrator when the theme has no invitations', async () => {
  const theme = sampleTheme({ invitations: [] })
  const narrator = { invitation: async ({ theme: t }) => ({ text: `welcome to ${t.name}` }) }
  const result = await resolveInvitation({ content: stubContent({ theme }), narrator, theme })
  assert.deepEqual(result, { text: 'welcome to Liminal', variant: null, source: 'generated' })

  await assert.rejects(resolveInvitation({ content: stubContent({ theme }), theme }), { status: 400 })
  await assert.rejects(
    resolveInvitation({ content: stubContent({ theme }), narrator: { invitation: async () => ({ text: '' }) }, theme }),
    { status: 502 })
})

test('create stages a game copied from a library map', async (t) => {
  const { repo } = tmpRepo(t)
  const content = stubContent({ map: libraryMap() })
  const factory = createGameFactory({ content, players: stubPlayers(), repo, random: () => 0, now: () => NOW })

  const metadata = await factory.create({ theme: 'liminal', hostPlayerId: 'host', playerPlayerId: 'hero', mapId: 'catacombs', seed: 777 })
  assert.equal(metadata.gameId, `mud_liminal_${NOW}`)
  assert.equal(metadata.hostPlayerId, 'host')
  assert.equal(metadata.playerPlayerId, 'hero')
  assert.equal(metadata.seed, 777)
  assert.equal(metadata.mapId, 'catacombs')
  assert.equal(metadata.invitationSource, 'theme')
  assert.deepEqual(metadata.invitation, { publication: null })
  assert.equal(metadata.outcome, 'incomplete')
  for (const dropped of ['depositRequirement', 'treasureReward', 'hostAccount', 'playerAccount']) {
    assert.equal(Object.hasOwn(metadata, dropped), false, dropped)
  }
  assert.deepEqual(content.calls.mapUses, ['catacombs'])

  const game = await repo.load(metadata.gameId)
  assert.equal(game.invitation.text, 'come in')
  assert.equal(game.map.metadata.startArea, 'R1')
  assert.equal(game.map.metadata.gameId, metadata.gameId)
  assert.deepEqual(Object.keys(game.map.level), ['areas'])
  assert.deepEqual(game.turns, [])
})

test('create rejects unknown themes and missing or unknown players before writing anything', async (t) => {
  const { repo, dirs } = tmpRepo(t)
  const factory = createGameFactory({ content: stubContent({ map: libraryMap() }), players: stubPlayers(), repo })
  const base = { theme: 'liminal', hostPlayerId: 'host', playerPlayerId: 'hero', mapId: 'catacombs' }

  await assert.rejects(factory.create({ ...base, theme: 'ghost' }), { status: 404, message: /Theme not found: ghost/ })
  await assert.rejects(factory.create({ ...base, theme: undefined }), { status: 400 })
  await assert.rejects(factory.create({ ...base, hostPlayerId: undefined }), { status: 400, message: /hostPlayerId is required/ })
  await assert.rejects(factory.create({ ...base, hostPlayerId: 'nobody' }), { status: 400, message: /Host player not found/ })
  await assert.rejects(factory.create({ ...base, playerPlayerId: 'nobody' }), { status: 400, message: /Player player not found/ })
  await assert.rejects(factory.create({ ...base, playerPlayerId: '../x' }), { status: 400 })
  await assert.rejects(factory.create({ ...base, mapId: 'nowhere' }), { status: 404 })
  await assert.rejects(factory.create({ ...base, seed: 'abc' }), { status: 400 })
  assert.equal(fs.existsSync(dirs.gamesDir) && fs.readdirSync(dirs.gamesDir).length, false)
})

test('create generates a procedural map stored in the library as a game instance', async (t) => {
  const { root, repo } = tmpRepo(t)
  t.mock.method(console, 'log', () => {})
  const dirs = {
    root,
    themesFile: path.join(root, 'themes.json'),
    templatesFile: path.join(root, 'templates.json'),
    assetsDir: path.join(root, 'assets'),
    invitationsFile: path.join(root, 'invitations.json'),
    mapsDir: path.join(root, 'maps'),
    mapsIndex: path.join(root, 'maps', 'index.json'),
    playersDir: path.join(root, 'players'),
    avatarsDir: path.join(root, 'avatars')
  }
  await seedIfEmpty(dirs, path.join(__dirname, '..', 'starter'))
  const content = createContentService({ dirs, generate: async () => { throw new Error('no AI in this test') } })
  const factory = createGameFactory({ content, players: createPlayerService({ dirs }), repo, now: () => NOW })

  const metadata = await factory.create({ theme: 'void', hostPlayerId: 'narrator', playerPlayerId: 'adventurer', seed: 42 })
  assert.equal(metadata.mapId, `mud_void_${NOW}_map`)
  assert.equal(metadata.seed, 42)

  const saved = await content.maps.get(metadata.mapId)
  assert.ok(saved.tags.includes('game-instance'))
  assert.equal(saved.sourceGameId, metadata.gameId)

  const game = await repo.load(metadata.gameId)
  const areaIds = Object.keys(game.map.level.areas)
  assert.ok(areaIds.length > 1)
  assert.ok(areaIds.includes(game.map.metadata.startArea))
})
