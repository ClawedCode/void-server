const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { seedIfEmpty } = require('../server/seed')
const { dataDirs } = require('../server/data-dirs')

const STARTER_DIR = path.join(__dirname, '..', 'starter')

const tmpDir = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mud-seed-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

const writeFile = (file, content) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content)
}

const fakeCtx = (dataDir) => ({
  dataDir,
  lib: { resolveInside: (base, ...segments) => path.resolve(base, ...segments) }
})

test('seedIfEmpty copies into empty dir', async (t) => {
  const starter = tmpDir(t)
  const root = tmpDir(t)
  writeFile(path.join(starter, 'themes.json'), '{"themes":{}}')
  writeFile(path.join(starter, 'maps', 'terminal', 'm1.json'), '{"id":"m1"}')

  const copied = await seedIfEmpty(dataDirs(fakeCtx(root)), starter)

  assert.deepEqual(copied.sort(), ['maps/terminal/m1.json', 'themes.json'])
  assert.equal(fs.readFileSync(path.join(root, 'themes.json'), 'utf8'), '{"themes":{}}')
  assert.equal(fs.readFileSync(path.join(root, 'maps', 'terminal', 'm1.json'), 'utf8'), '{"id":"m1"}')
})

test('seedIfEmpty never overwrites existing file', async (t) => {
  const starter = tmpDir(t)
  const root = tmpDir(t)
  writeFile(path.join(starter, 'themes.json'), '{"starter":true}')
  writeFile(path.join(starter, 'templates.json'), '{"templates":{}}')
  writeFile(path.join(root, 'themes.json'), '{"mine":true}')

  const copied = await seedIfEmpty(dataDirs(fakeCtx(root)), starter)

  assert.deepEqual(copied, ['templates.json'])
  assert.equal(fs.readFileSync(path.join(root, 'themes.json'), 'utf8'), '{"mine":true}')
  assert.deepEqual(await seedIfEmpty(dataDirs(fakeCtx(root)), starter), [])
})

test('dataDirs keeps every path under ctx.dataDir', () => {
  const root = path.resolve('/data/void-plugin-mud')
  const dirs = dataDirs(fakeCtx(root))
  assert.equal(dirs.root, root)
  assert.equal(dirs.invitationsFile, path.join(root, 'invitations.json'))
  assert.equal(dirs.mapsIndex, path.join(root, 'maps', 'index.json'))
  for (const value of Object.values(dirs)) assert.ok(value === root || value.startsWith(root + path.sep), value)
})

test('starter content seeds the shipped library', async (t) => {
  const root = tmpDir(t)
  const copied = await seedIfEmpty(dataDirs(fakeCtx(root)), STARTER_DIR)
  for (const file of [
    'themes.json', 'templates.json', 'invitations.json', 'maps/index.json',
    'assets/items.json', 'assets/encounters.json', 'assets/locations.json', 'assets/clues.json',
    'themes/css/shared.css', 'themes/css/terminal.css', 'themes/css/lovecraftian.css',
    'themes/animations/shared.js', 'themes/animations/terminal.js',
    'players/narrator.json', 'players/adventurer.json'
  ]) assert.ok(copied.includes(file), `missing ${file}`)

  const themes = JSON.parse(fs.readFileSync(path.join(root, 'themes.json'), 'utf8')).themes
  assert.deepEqual(Object.keys(themes).sort(), ['backrooms', 'glitch', 'lovecraftian', 'terminal', 'void'])

  const index = JSON.parse(fs.readFileSync(path.join(root, 'maps', 'index.json'), 'utf8'))
  assert.equal(index.maps.length, 2)
  for (const entry of index.maps) {
    const map = JSON.parse(fs.readFileSync(path.join(root, 'maps', entry.filepath), 'utf8'))
    assert.equal(map.id, entry.id)
  }
})

test('starter content is scrubbed (usage reset, source marked)', () => {
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry =>
    entry.isDirectory() ? walk(path.join(dir, entry.name)) : [path.join(dir, entry.name)])
  const visit = (value, file) => {
    if (Array.isArray(value)) return value.forEach(v => visit(v, file))
    if (!value || typeof value !== 'object') return
    for (const [key, child] of Object.entries(value)) {
      if (key === 'timesUsed' && typeof child === 'number') assert.equal(child, 0, `${file} timesUsed`)
      // Schema docs describe the field in prose ("string - ..."); data values are single words
      if (key === 'source' && typeof child === 'string' && !child.includes(' ')) assert.equal(child, 'starter', `${file} source`)
      visit(child, file)
    }
  }
  for (const file of walk(STARTER_DIR).filter(f => f.endsWith('.json'))) {
    visit(JSON.parse(fs.readFileSync(file, 'utf8')), path.relative(STARTER_DIR, file))
  }
})
