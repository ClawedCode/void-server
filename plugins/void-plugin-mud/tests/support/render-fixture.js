// Seeded data dir plus one game on the library test map, for turn-card tests.
// Real content, player and repository services; turns are written straight through the repo.
const fs = require('fs')
const os = require('os')
const path = require('path')
const lib = require('../../../../server/lib/safe-path')
const { createContentService } = require('../../server/services/content-service')
const { createPlayerService } = require('../../server/services/player-service')
const { createGameRepository } = require('../../server/services/game-repository')
const { createGameFactory, createHero } = require('../../server/services/game-factory')
const { seedIfEmpty } = require('../../server/seed')

const LIBRARY_MAP = 'map_test_dungeon_template'

// Smallest valid PNG (1x1 transparent)
const TINY_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='

const dataDirs = (root) => ({
  root,
  themesFile: path.join(root, 'themes.json'),
  templatesFile: path.join(root, 'templates.json'),
  assetsDir: path.join(root, 'assets'),
  invitationsFile: path.join(root, 'invitations.json'),
  mapsDir: path.join(root, 'maps'),
  mapsIndex: path.join(root, 'maps', 'index.json'),
  themeCssDir: path.join(root, 'themes', 'css'),
  themeAnimDir: path.join(root, 'themes', 'animations'),
  playersDir: path.join(root, 'players'),
  avatarsDir: path.join(root, 'avatars'),
  gamesDir: path.join(root, 'games')
})

const createFixture = async (t, { playerName } = {}) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mud-render-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const dirs = dataDirs(root)
  await seedIfEmpty(dirs, path.join(__dirname, '..', '..', 'starter'))

  const content = createContentService({ dirs, generate: async () => { throw new Error('no generation in render tests') } })
  const players = createPlayerService({ dirs })
  const repo = createGameRepository({ dirs, lib })
  if (playerName) await players.update('adventurer', { name: playerName })

  const narrator = { invitation: async () => ({ text: 'Come inside.' }) }
  const factory = createGameFactory({ content, players, repo, narrator })
  const { gameId } = await factory.create({ theme: 'terminal', hostPlayerId: 'narrator', playerPlayerId: 'adventurer', mapId: LIBRARY_MAP })

  const items = Object.fromEntries((await content.list('items')).map(item => [item.id, item]))
  const hero = createHero(await players.get('adventurer'), items)

  // Writes turn n with sensible defaults; `extra` overrides any field
  const saveTurn = (n, extra = {}, patch = {}) => repo.saveTurn(gameId, {
    turn: n,
    location: 'Entrance Hall',
    areaId: 'R1',
    action: n === 1 ? 'Count me in.' : 'look around the room',
    narration: 'You stand in the entrance hall. A passage leads east.',
    rolls: [],
    stateChanges: { hpChange: 0, xpGained: 0, itemsGained: [], itemsUsed: [] },
    heroState: structuredClone(hero),
    heroStateAfter: structuredClone(hero),
    discoveryState: null,
    encounter: null,
    ...extra
  }, patch)

  return { root, dirs, content, players, repo, gameId, hero, saveTurn }
}

module.exports = { createFixture, TINY_PNG, LIBRARY_MAP }
