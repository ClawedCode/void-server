const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const express = require('express')
const { setIO, OWNER_ROOM } = require('../../server/utils/broadcast')
const { buildPluginContext, loadPlugins, getLoadedPlugins, toPublicPlugin } = require('../../server/plugin-loader')

const tmpDir = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix))

const makeCore = (overrides = {}) => ({
  dataRoot: tmpDir('plugin-data-'),
  pluginDirs: [],
  pluginConfig: {},
  express,
  browserService: { name: 'browser' },
  ffmpegService: { name: 'ffmpeg' },
  aiProvider: { generate: async () => ({ success: true, content: 'ok' }) },
  ...overrides
})

const contextFor = (manifest, core = makeCore()) =>
  buildPluginContext({ manifest, pluginName: 'void-plugin-demo', mountPath: '/demo', app: express(), core })

// Silences loader logs so test output stays clean; returns captured lines.
const quiet = (t) => {
  const lines = []
  for (const method of ['log', 'warn', 'error']) {
    t.mock.method(console, method, (...args) => lines.push(args.join(' ')))
  }
  return lines
}

test('undeclared capabilities are undefined', () => {
  const ctx = contextFor({ name: 'void-plugin-demo' })
  assert.equal(ctx.services.ai, undefined)
  assert.equal(ctx.services.render, undefined)
  assert.equal(ctx.services.broadcast, undefined)
  assert.equal(ctx.services.walkthrough, undefined)
  assert.equal(ctx.services.express, express)
  assert.deepEqual(ctx.services.browserService, { name: 'browser' })
  assert.deepEqual(ctx.services.ffmpegService, { name: 'ffmpeg' })
  assert.equal(typeof ctx.guards.requireOwner, 'function')
  for (const fn of ['assertSafeId', 'isSafeId', 'resolveInside', 'asyncRoute', 'HttpError', 'rateLimit']) {
    assert.equal(typeof ctx.lib[fn], 'function', fn)
  }
})

test('declared capabilities expose their services', async () => {
  const ctx = contextFor({ capabilities: ['ai', 'render', 'broadcast', 'walkthrough'] })
  assert.equal(await ctx.services.ai.generate('hi'), 'ok')
  assert.equal(typeof ctx.services.render.htmlToPng, 'function')
  assert.equal(typeof ctx.services.broadcast, 'function')
  assert.equal(ctx.services.walkthrough, undefined)
})

test('dataDir is data/<name> and exists', () => {
  const core = makeCore()
  const ctx = contextFor({}, core)
  assert.equal(ctx.dataDir, path.join(core.dataRoot, 'void-plugin-demo'))
  assert.equal(fs.statSync(ctx.dataDir).isDirectory(), true)
})

test('lib.rateLimit returns middleware', () => {
  const ctx = contextFor({})
  const limiter = ctx.lib.rateLimit({ windowMs: 60_000, limit: 30 })
  assert.equal(typeof limiter, 'function')
  assert.equal(limiter.length, 3)
})

test('broadcast prefixes event and targets owner room', (t) => {
  const emitted = []
  setIO({ to: (room) => ({ emit: (event, payload) => emitted.push({ room, event, payload }) }) })
  t.after(() => setIO(null))

  const ctx = contextFor({ capabilities: ['broadcast'] })
  ctx.services.broadcast('turn', { n: 1 })

  assert.deepEqual(emitted, [{ room: OWNER_ROOM, event: 'demo:turn', payload: { n: 1 } }])
})

test('apiPath derives from mountPath', () => {
  const ctx = contextFor({})
  assert.equal(ctx.mountPath, '/demo')
  assert.equal(ctx.apiPath, '/api/demo')
})

test('log prefixes plugin short name', (t) => {
  const lines = quiet(t)
  const ctx = contextFor({})
  ctx.log.info('hello')
  ctx.log.warn('careful')
  ctx.log.error('boom')
  assert.deepEqual(lines, ['[demo] hello', '[demo] careful', '[demo] boom'])
})

// Writes a plugin directory with a manifest and an index.js body.
const writePlugin = (dir, name, manifest, source) => {
  const pluginDir = path.join(dir, name)
  fs.mkdirSync(pluginDir, { recursive: true })
  fs.writeFileSync(path.join(pluginDir, 'manifest.json'), JSON.stringify({ name, ...manifest }))
  fs.writeFileSync(path.join(pluginDir, 'index.js'), source)
  return pluginDir
}

test('loadPlugins awaits async init and skips plugins whose init rejects', async (t) => {
  const lines = quiet(t)
  const pluginsDir = tmpDir('plugins-')
  writePlugin(pluginsDir, 'void-plugin-slow', { nav: { title: 'Slow', icon: 'clock', items: [{ title: 'Home', path: '', icon: 'home' }] } },
    `module.exports = async (app, ctx) => {
       await new Promise(r => setTimeout(r, 20))
       require('fs').writeFileSync(require('path').join(ctx.dataDir, 'seeded'), 'yes')
     }`)
  writePlugin(pluginsDir, 'void-plugin-broken', {},
    `module.exports = async () => { throw new Error('seed failed') }`)
  writePlugin(pluginsDir, 'void-plugin-sync-broken', {},
    `module.exports = () => { throw new Error('sync failed') }`)
  const core = makeCore({ pluginDirs: [pluginsDir, path.join(pluginsDir, 'missing')] })

  const loaded = await loadPlugins(express(), core)

  assert.deepEqual(loaded.map(p => p.name), ['void-plugin-slow'])
  assert.equal(getLoadedPlugins(), loaded)
  assert.equal(fs.readFileSync(path.join(core.dataRoot, 'void-plugin-slow', 'seeded'), 'utf8'), 'yes')
  assert.deepEqual(loaded[0].navItems, [{ title: 'Home', path: '', icon: 'home' }])
  assert.equal(loaded[0].navTitle, 'Slow')
  assert.deepEqual(loaded[0].capabilities, [])
  assert.ok(lines.some(l => l.includes('void-plugin-broken') && l.includes('seed failed')))
  assert.ok(lines.some(l => l.includes('void-plugin-sync-broken') && l.includes('sync failed')))
})

test('loadPlugins records walkthroughsDir only for walkthrough-capable plugins', async (t) => {
  quiet(t)
  const pluginsDir = tmpDir('plugins-')
  const capable = writePlugin(pluginsDir, 'void-plugin-tour', { capabilities: ['walkthrough', 'bogus'] }, 'module.exports = () => {}')
  fs.mkdirSync(path.join(capable, 'walkthroughs'))
  const undeclared = writePlugin(pluginsDir, 'void-plugin-quiet', {}, 'module.exports = () => {}')
  fs.mkdirSync(path.join(undeclared, 'walkthroughs'))
  writePlugin(pluginsDir, 'void-plugin-nodir', { capabilities: ['walkthrough'] }, 'module.exports = () => {}')

  const loaded = await loadPlugins(express(), makeCore({ pluginDirs: [pluginsDir] }))
  const byName = Object.fromEntries(loaded.map(p => [p.name, p]))

  assert.equal(byName['void-plugin-tour'].walkthroughsDir, path.join(fs.realpathSync(capable), 'walkthroughs'))
  assert.deepEqual(byName['void-plugin-tour'].capabilities, ['walkthrough'])
  assert.equal(byName['void-plugin-quiet'].walkthroughsDir, undefined)
  assert.equal(byName['void-plugin-nodir'].walkthroughsDir, undefined)
  assert.equal('walkthroughsDir' in toPublicPlugin(byName['void-plugin-tour']), false)
})

test('loadPlugins skips disabled plugins and unsafe manifest names', async (t) => {
  quiet(t)
  const pluginsDir = tmpDir('plugins-')
  writePlugin(pluginsDir, 'void-plugin-off', {}, 'module.exports = () => {}')
  const evil = path.join(pluginsDir, 'void-plugin-evil')
  fs.mkdirSync(evil)
  fs.writeFileSync(path.join(evil, 'manifest.json'), JSON.stringify({ name: '../escape' }))
  fs.writeFileSync(path.join(evil, 'index.js'), 'module.exports = () => {}')
  const core = makeCore({ pluginDirs: [pluginsDir], pluginConfig: { 'void-plugin-off': { enabled: false } } })

  const loaded = await loadPlugins(express(), core)

  assert.deepEqual(loaded, [])
  assert.equal(fs.existsSync(path.join(core.dataRoot, '..', 'escape')), false)
})
