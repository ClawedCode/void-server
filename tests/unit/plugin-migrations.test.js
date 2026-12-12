const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')
const express = require('express')
const { loadPlugins, findMigratablePlugins } = require('../../server/plugin-loader')
const { ledgerFile } = require('../../server/lib/migrations')
const { tmpDir } = require('./helpers/tmp-dir')


const quiet = (t) => {
  const lines = []
  for (const method of ['log', 'warn', 'error']) {
    t.mock.method(console, method, (...args) => lines.push(args.join(' ')))
  }
  return lines
}

const makeCore = (overrides = {}) => ({
  dataRoot: tmpDir('plugin-mig-data-'),
  pluginDirs: [],
  pluginConfig: {},
  appVersion: '1.0.0-test',
  express,
  browserService: {},
  ffmpegService: {},
  aiProvider: {},
  incidents: { report: async () => {}, resolve: async () => {} },
  ...overrides
})

// A plugin whose entry refuses to start unless its migration already wrote seeded.json.
const writePlugin = (dir, name, { manifest = {}, migrations = {}, source } = {}) => {
  const pluginDir = path.join(dir, name)
  fs.mkdirSync(pluginDir, { recursive: true })
  fs.writeFileSync(path.join(pluginDir, 'manifest.json'), JSON.stringify({ name, ...manifest }))
  fs.writeFileSync(path.join(pluginDir, 'index.js'), source || [
    "const fs = require('fs')",
    "const path = require('path')",
    'module.exports = (app, ctx) => {',
    "  if (!fs.existsSync(path.join(ctx.dataDir, 'seeded.json'))) throw new Error('entry ran before its migration')",
    "  fs.appendFileSync(path.join(ctx.dataDir, 'entry.log'), 'started\\n')",
    '}'
  ].join('\n'))
  for (const [id, body] of Object.entries(migrations)) {
    fs.mkdirSync(path.join(pluginDir, 'migrations'), { recursive: true })
    fs.writeFileSync(path.join(pluginDir, 'migrations', `${id}.js`), [
      "const fs = require('fs')",
      "const path = require('path')",
      `module.exports = { id: '${id}', description: 'plugin ${id}', up: async (ctx) => { ${body} } }`
    ].join('\n'))
  }
  return pluginDir
}

const SEED = [
  "fs.appendFileSync(path.join(ctx.dataDir, 'migration.log'), 'ran\\n')",
  "fs.writeFileSync(path.join(ctx.dataDir, 'seeded.json'), JSON.stringify({ pluginDir: ctx.pluginDir }))"
].join('; ')

const readLines = (file) => fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n') : []

test('plugin migrations run before the plugin entry, once, with namespaced ledger entries', async (t) => {
  quiet(t)
  const pluginsDir = tmpDir('plugin-mig-plugins-')
  const pluginDir = writePlugin(pluginsDir, 'void-plugin-seeded', {
    manifest: { version: '2.0.0' },
    migrations: { '001-seed': SEED }
  })
  const core = makeCore({ pluginDirs: [pluginsDir] })
  const dataDir = path.join(core.dataRoot, 'void-plugin-seeded')

  const loaded = await loadPlugins(express(), core)
  assert.deepEqual(loaded.map(p => p.name), ['void-plugin-seeded'])
  assert.equal(JSON.parse(fs.readFileSync(path.join(dataDir, 'seeded.json'), 'utf8')).pluginDir, pluginDir)

  const ledger = JSON.parse(fs.readFileSync(ledgerFile(core.dataRoot), 'utf8'))
  assert.equal(ledger.applied.length, 1)
  assert.equal(ledger.applied[0].namespace, 'void-plugin-seeded')
  assert.equal(ledger.applied[0].id, '001-seed')
  assert.equal(ledger.applied[0].pluginVersion, '2.0.0')
  assert.equal(ledger.applied[0].appVersion, '1.0.0-test')

  await loadPlugins(express(), core)
  assert.deepEqual(readLines(path.join(dataDir, 'migration.log')), ['ran'], 'not run again on the next load')
  assert.deepEqual(readLines(path.join(dataDir, 'entry.log')), ['started', 'started'])
})

test('a failing plugin migration skips that plugin only; its entry never runs', async (t) => {
  const lines = quiet(t)
  const pluginsDir = tmpDir('plugin-mig-plugins-')
  writePlugin(pluginsDir, 'void-plugin-a-broken', {
    migrations: { '001-seed': SEED, '002-explode': "throw new Error('bad data')" }
  })
  writePlugin(pluginsDir, 'void-plugin-b-fine', { migrations: { '001-seed': SEED } })
  const core = makeCore({ pluginDirs: [pluginsDir] })

  const loaded = await loadPlugins(express(), core)

  assert.deepEqual(loaded.map(p => p.name), ['void-plugin-b-fine'])
  assert.equal(fs.existsSync(path.join(core.dataRoot, 'void-plugin-a-broken', 'entry.log')), false)
  assert.ok(lines.some(l => l.includes('void-plugin-a-broken') && l.includes('002-explode') && l.includes('bad data')), lines.join('\n'))
  const ledger = JSON.parse(fs.readFileSync(ledgerFile(core.dataRoot), 'utf8'))
  assert.deepEqual(ledger.applied.map(e => `${e.namespace}:${e.id}`), ['void-plugin-a-broken:001-seed', 'void-plugin-b-fine:001-seed'])
})

test('malformed plugin migrations skip the plugin before anything runs', async (t) => {
  const lines = quiet(t)
  const pluginsDir = tmpDir('plugin-mig-plugins-')
  const pluginDir = writePlugin(pluginsDir, 'void-plugin-malformed', { migrations: { '001-seed': SEED } })
  fs.writeFileSync(path.join(pluginDir, 'migrations', 'oops.js'), 'module.exports = {}')
  const core = makeCore({ pluginDirs: [pluginsDir] })

  const loaded = await loadPlugins(express(), core)

  assert.deepEqual(loaded, [])
  assert.equal(fs.existsSync(path.join(core.dataRoot, 'void-plugin-malformed', 'seeded.json')), false)
  assert.ok(lines.some(l => l.includes('void-plugin-malformed') && l.includes('oops.js')))
})

test('a plugin without a migrations directory loads as before and writes no ledger', async (t) => {
  quiet(t)
  const pluginsDir = tmpDir('plugin-mig-plugins-')
  writePlugin(pluginsDir, 'void-plugin-plain', { source: 'module.exports = () => {}' })
  const core = makeCore({ pluginDirs: [pluginsDir] })

  const loaded = await loadPlugins(express(), core)

  assert.deepEqual(loaded.map(p => p.name), ['void-plugin-plain'])
  assert.equal(fs.existsSync(ledgerFile(core.dataRoot)), false)
})

test('a disabled plugin\'s migrations do not run', async (t) => {
  quiet(t)
  const pluginsDir = tmpDir('plugin-mig-plugins-')
  writePlugin(pluginsDir, 'void-plugin-off', { migrations: { '001-seed': SEED } })
  const core = makeCore({ pluginDirs: [pluginsDir], pluginConfig: { 'void-plugin-off': { enabled: false } } })

  await loadPlugins(express(), core)

  assert.equal(fs.existsSync(path.join(core.dataRoot, 'void-plugin-off', 'seeded.json')), false)
})

test('findMigratablePlugins lists enabled, validly named plugins that ship migrations', () => {
  const pluginsDir = tmpDir('plugin-mig-plugins-')
  writePlugin(pluginsDir, 'void-plugin-yes', { migrations: { '001-seed': SEED } })
  writePlugin(pluginsDir, 'void-plugin-none', { source: 'module.exports = () => {}' })
  writePlugin(pluginsDir, 'void-plugin-off', { migrations: { '001-seed': SEED } })
  const renamed = writePlugin(pluginsDir, 'void-plugin-renamed', { migrations: { '001-seed': SEED } })
  fs.writeFileSync(path.join(renamed, 'manifest.json'), JSON.stringify({ name: 'not-a-plugin-name' }))

  const found = findMigratablePlugins({ pluginDirs: [pluginsDir], pluginConfig: { 'void-plugin-off': { enabled: false } } })

  assert.deepEqual(found.map(p => p.pluginName), ['void-plugin-yes'])
  assert.equal(found[0].pluginPath, path.join(pluginsDir, 'void-plugin-yes'))
})

test('findMigratablePlugins skips a plugin that needs a newer server, and says so', () => {
  const pluginsDir = tmpDir('plugin-mig-plugins-')
  writePlugin(pluginsDir, 'void-plugin-old', { manifest: { minServerVersion: '1.0.0' }, migrations: { '001-seed': SEED } })
  writePlugin(pluginsDir, 'void-plugin-new', { manifest: { minServerVersion: '9.0.0' }, migrations: { '001-seed': SEED } })
  const lines = []
  const log = { info: (line) => lines.push(line) }

  const found = findMigratablePlugins({ pluginDirs: [pluginsDir], appVersion: '2.0.0', log })

  assert.deepEqual(found.map(p => p.pluginName), ['void-plugin-old'])
  assert.equal(lines.length, 1)
  assert.match(lines[0], /void-plugin-new.*Requires void-server 9\.0\.0 or later/)
  // an unknown app version never blocks
  assert.equal(findMigratablePlugins({ pluginDirs: [pluginsDir], log }).length, 2)
})
