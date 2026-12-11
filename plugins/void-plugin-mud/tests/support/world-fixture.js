// Small synthetic worlds for the world validator, progression analysis and play-through tests,
// plus a seeded data directory (starter library) for the staging, batch and route tests.
const fs = require('fs')
const os = require('os')
const path = require('path')
const { seedIfEmpty } = require('../../server/seed')

const STARTER_DIR = path.join(__dirname, '..', '..', 'starter')
const LIBRARY_MAP = 'map_test_dungeon_template'

const ITEMS = {
  torch: { id: 'torch', name: 'Torch', type: 'light_source', effect: 'light', duration: 10, description: 'A pitch-soaked torch.' },
  potion: { id: 'potion', name: 'Potion', type: 'consumable', effect: 'heal', healing: 8, description: 'A small red vial.' },
  coins: { id: 'coins', name: 'Coins', type: 'currency', quantity: 5, description: 'A handful of coins.' }
}

const ENCOUNTERS = {
  rat: { id: 'rat', name: 'Rat', type: 'monster', hp: 3, ac: 5, damage: '1d2', attacks: ['Bite', 'Scratch'], xp: 10, description: 'A large grey rat.' },
  grue: { id: 'grue', name: 'Grue', type: 'monster', hp: 3, ac: 5, damage: '1d2', attacks: ['Claw'], xp: 20, vulnerableToLight: true, description: 'Something in the dark.' },
  lord: { id: 'lord', name: 'Lord', type: 'boss', hp: 4, ac: 5, damage: '1d2', attacks: ['Slam'], xp: 50, description: 'The lord of the hall.' }
}

// A room: plain name and description, no contents; `items` / `encounters` are id lists
const room = (id, { items = [], encounters = [], ...extra } = {}) => ({
  id,
  name: `Room ${id}`,
  description: `A plain stone room called ${id}.`,
  type: 'normal',
  metadata: {
    items: items.map(itemId => ({ id: itemId, taken: false })),
    encounters: encounters.map(encId => ({ id: encId, defeated: false })),
    clues: []
  },
  ...extra
})

const makeWorld = ({ rooms, nav, start = 'R1', items = ITEMS, encounters = ENCOUNTERS, clues = {} }) => ({
  map: {
    id: 'map_fixture',
    name: 'Fixture',
    theme: 'terminal',
    metadata: { startArea: start },
    level: { areas: Object.fromEntries(rooms.map(r => [r.id, r])), navigation: nav }
  },
  assets: { items: structuredClone(items), encounters: structuredClone(encounters), clues: structuredClone(clues) }
})

// Two-way east/west corridor R1..Rn; R1 is the start, Rn the exit
const corridor = (n, contents = {}) => {
  const ids = Array.from({ length: n }, (_, i) => `R${i + 1}`)
  const rooms = ids.map((id, i) => room(id, {
    ...contents[id],
    type: i === 0 ? 'start' : i === n - 1 ? 'exit' : 'normal'
  }))
  const nav = Object.fromEntries(ids.map((id, i) => [id, {
    ...(i > 0 ? { west: ids[i - 1] } : {}),
    ...(i < n - 1 ? { east: ids[i + 1] } : {})
  }]))
  return { rooms, nav }
}

const codes = (report) => report.issues.map(issue => issue.code)

// Temp data directory with the starter library seeded; removed after the test
const seededDirs = async (t, prefix = 'mud-world-') => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const at = (...segments) => path.join(root, ...segments)
  const dirs = {
    root,
    themesFile: at('themes.json'),
    templatesFile: at('templates.json'),
    assetsDir: at('assets'),
    invitationsFile: at('invitations.json'),
    mapsDir: at('maps'),
    mapsIndex: at('maps', 'index.json'),
    themeCssDir: at('themes', 'css'),
    themeAnimDir: at('themes', 'animations'),
    playersDir: at('players'),
    avatarsDir: at('avatars'),
    gamesDir: at('games'),
    stagingDir: at('staging'),
    balanceDir: at('balance')
  }
  await seedIfEmpty(dirs, STARTER_DIR)
  return dirs
}

// Every file under dir as { relativePath: contents }
const snapshot = (dir) => Object.fromEntries(fs.readdirSync(dir, { recursive: true })
  .map(name => path.join(dir, name))
  .filter(file => fs.statSync(file).isFile())
  .map(file => [path.relative(dir, file), fs.readFileSync(file, 'utf8')]))

module.exports = { ITEMS, ENCOUNTERS, LIBRARY_MAP, room, makeWorld, corridor, codes, seededDirs, snapshot }
