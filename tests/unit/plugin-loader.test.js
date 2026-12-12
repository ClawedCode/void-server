const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')
const express = require('express')
const { setIO, OWNER_ROOM } = require('../../server/utils/broadcast')
const { buildPluginContext, loadPlugins, getLoadedPlugins, getLoadFailures, toPublicPlugin, createJsonBodyParser, normalizeBodyLimit, unloadPluginJobs } = require('../../server/plugin-loader')
const { createScheduler } = require('../../server/services/scheduler')
const { createToolRegistry } = require('../../server/services/mcp/tool-registry')
const { tmpDir } = require('./helpers/tmp-dir')


const makeCore = (overrides = {}) => ({
  dataRoot: tmpDir('plugin-data-'),
  pluginDirs: [],
  pluginConfig: {},
  express,
  browserService: { name: 'browser' },
  ffmpegService: { name: 'ffmpeg' },
  aiProvider: { generate: async () => ({ success: true, content: 'ok' }) },
  // Load failures would otherwise open incidents in the shared store under data/
  incidents: { report: async () => {}, resolve: async () => {} },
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
  assert.equal(ctx.services.schedule, undefined)
  assert.equal(ctx.services.express, express)
  assert.deepEqual(ctx.services.browserService, { name: 'browser' })
  assert.deepEqual(ctx.services.ffmpegService, { name: 'ffmpeg' })
  assert.equal(typeof ctx.guards.requireOwner, 'function')
  for (const fn of ['assertSafeId', 'isSafeId', 'resolveInside', 'asyncRoute', 'HttpError', 'createErrorHandler', 'rateLimit', 'readJson', 'writeJsonAtomic', 'writeFileAtomic', 'updateJson', 'withLock']) {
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

test('lib.asyncRoute forwards a rejection or a synchronous throw to next', async () => {
  const { asyncRoute } = contextFor({}).lib
  for (const handler of [async () => { throw new Error('async') }, () => { throw new Error('sync') }]) {
    let got
    await asyncRoute(handler)({}, {}, e => { got = e })
    assert.ok(got instanceof Error)
  }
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
  const prefixedEvil = path.join(pluginsDir, 'void-plugin-evil2')
  fs.mkdirSync(prefixedEvil)
  fs.writeFileSync(path.join(prefixedEvil, 'manifest.json'), JSON.stringify({ name: 'void-plugin-x/../../escape2' }))
  fs.writeFileSync(path.join(prefixedEvil, 'index.js'), 'module.exports = () => {}')
  const core = makeCore({ pluginDirs: [pluginsDir], pluginConfig: { 'void-plugin-off': { enabled: false } } })

  const loaded = await loadPlugins(express(), core)

  assert.deepEqual(loaded, [])
  assert.equal(fs.existsSync(path.join(core.dataRoot, '..', 'escape')), false)
  assert.equal(fs.existsSync(path.join(core.dataRoot, '..', 'escape2')), false)
})

test('loadPlugins skips manifest names without the void-plugin- prefix', async (t) => {
  const lines = quiet(t)
  const pluginsDir = tmpDir('plugins-')
  const core = makeCore({ pluginDirs: [pluginsDir] })
  const impostor = path.join(pluginsDir, 'void-plugin-impostor')
  fs.mkdirSync(impostor)
  fs.writeFileSync(path.join(impostor, 'manifest.json'), JSON.stringify({ name: 'walkthroughs' }))
  fs.writeFileSync(path.join(impostor, 'index.js'), 'module.exports = () => {}')

  const loaded = await loadPlugins(express(), core)

  assert.deepEqual(loaded, [])
  assert.equal(fs.existsSync(path.join(core.dataRoot, 'walkthroughs')), false)
  assert.ok(lines.some(l => l.includes('"walkthroughs"') && l.includes('void-plugin-')))
})

test('a malformed manifest.json skips that plugin only', async (t) => {
  const lines = quiet(t)
  const pluginsDir = tmpDir('plugins-')
  const broken = path.join(pluginsDir, 'void-plugin-aaa-broken')
  fs.mkdirSync(broken)
  fs.writeFileSync(path.join(broken, 'manifest.json'), '{ not json')
  fs.writeFileSync(path.join(broken, 'index.js'), 'module.exports = () => {}')
  writePlugin(pluginsDir, 'void-plugin-zzz-after', {}, 'module.exports = () => {}')

  const loaded = await loadPlugins(express(), makeCore({ pluginDirs: [pluginsDir] }))

  assert.deepEqual(loaded.map(p => p.name), ['void-plugin-zzz-after'])
  assert.ok(lines.some(l => l.includes('void-plugin-aaa-broken')))
})

test('normalizeBodyLimit accepts kb/mb up to 16 MB', () => {
  assert.equal(normalizeBodyLimit('4mb'), '4mb')
  assert.equal(normalizeBodyLimit(' 512KB '), '512kb')
  assert.equal(normalizeBodyLimit('16mb'), '16mb')
  for (const bad of ['17mb', '0kb', '4gb', '4 mb', 4096, null, undefined, '1e3kb']) {
    assert.equal(normalizeBodyLimit(bad), null, String(bad))
  }
})

test('JSON parser: a plugin bodyLimit lifts the cap under its apiPath only', async (t) => {
  const lines = quiet(t)
  const pluginsDir = tmpDir('plugins-')
  const echo = `module.exports = (app, ctx) => {
    const router = ctx.services.express.Router()
    router.post('/echo', (req, res) => res.json({ length: req.body.data.length }))
    app.use(ctx.apiPath, router)
  }`
  writePlugin(pluginsDir, 'void-plugin-big', { bodyLimit: '1mb' }, echo)
  writePlugin(pluginsDir, 'void-plugin-small', {}, echo)
  writePlugin(pluginsDir, 'void-plugin-bogus', { bodyLimit: '99gb' }, echo)

  const app = express()
  app.use(createJsonBodyParser(express))
  app.post('/api/core/echo', (req, res) => res.json({ length: req.body.data.length }))
  app.post('/api/imagegen/generate', (req, res) => res.json({ length: req.body.data.length }))
  const loaded = await loadPlugins(app, makeCore({ pluginDirs: [pluginsDir] }))
  app.use((err, req, res, next) => res.status(err.status || 500).json({ error: err.message }))
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  t.after(() => server.close())

  assert.equal(loaded.find(p => p.name === 'void-plugin-big').bodyLimit, '1mb')
  assert.equal(loaded.find(p => p.name === 'void-plugin-bogus').bodyLimit, undefined)
  assert.ok(lines.some(l => l.includes('void-plugin-bogus') && l.includes('bodyLimit')))

  const data = 'x'.repeat(200 * 1024)
  const post = (route) => fetch(`http://127.0.0.1:${server.address().port}${route}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ data })
  }).then(async res => ({ status: res.status, body: await res.json() }))

  assert.deepEqual(await post('/api/big/echo'), { status: 200, body: { length: data.length } })
  assert.deepEqual(await post('/API/Big/echo'), { status: 200, body: { length: data.length } })
  assert.equal((await post('/api/core/echo')).status, 413)
  assert.deepEqual(await post('/api/imagegen/generate'), { status: 200, body: { length: data.length } }, 'a core route with a raised limit')
  assert.equal((await post('/api/small/echo')).status, 413)
  assert.equal((await post('/api/bogus/echo')).status, 413)
  assert.equal((await post('/api/core/echo')).body.error, 'request entity too large')
})

test('loadPlugins records each failed plugin with its reason; disabled plugins are not failures', async (t) => {
  quiet(t)
  const pluginsDir = tmpDir('plugins-')
  writePlugin(pluginsDir, 'void-plugin-fine', {}, 'module.exports = () => {}')
  writePlugin(pluginsDir, 'void-plugin-off', {}, 'module.exports = () => {}')
  writePlugin(pluginsDir, 'void-plugin-init', {}, `module.exports = async () => { throw new Error('init exploded') }`)
  writePlugin(pluginsDir, 'void-plugin-syntax', {}, 'module.exports = (')
  writePlugin(pluginsDir, 'void-plugin-object', {}, 'module.exports = {}')
  const badJson = path.join(pluginsDir, 'void-plugin-json')
  fs.mkdirSync(badJson)
  fs.writeFileSync(path.join(badJson, 'manifest.json'), '{ nope')
  fs.writeFileSync(path.join(badJson, 'index.js'), 'module.exports = () => {}')
  const misnamed = path.join(pluginsDir, 'void-plugin-misnamed')
  fs.mkdirSync(misnamed)
  fs.writeFileSync(path.join(misnamed, 'manifest.json'), JSON.stringify({ name: 'misnamed' }))
  fs.writeFileSync(path.join(misnamed, 'index.js'), 'module.exports = () => {}')
  const core = makeCore({ pluginDirs: [pluginsDir], pluginConfig: { 'void-plugin-off': { enabled: false } } })

  await loadPlugins(express(), core)

  const failures = Object.fromEntries(getLoadFailures().map(f => [f.name, f.reason]))
  assert.deepEqual(Object.keys(failures).sort(), ['misnamed', 'void-plugin-init', 'void-plugin-json', 'void-plugin-object', 'void-plugin-syntax'])
  assert.match(failures['void-plugin-init'], /init exploded/)
  assert.match(failures['void-plugin-object'], /does not export a function/)
  assert.match(failures.misnamed, /void-plugin-/)
  for (const f of getLoadFailures()) assert.equal(JSON.stringify(f).includes(pluginsDir), false, 'no absolute paths')

  // A reload starts a fresh list.
  await loadPlugins(express(), makeCore({ pluginDirs: [] }))
  assert.deepEqual(getLoadFailures(), [])
})

const makeScheduler = async (t) => {
  const scheduler = createScheduler({ dir: tmpDir('plugin-scheduler-'), log: () => {} })
  await scheduler.start()
  t.after(() => scheduler.stop())
  return scheduler
}

test('schedule capability exposes ctx.services.schedule bound to the plugin', async (t) => {
  const scheduler = await makeScheduler(t)
  const core = makeCore({ scheduler })
  assert.equal(contextFor({}, core).services.schedule, undefined)
  assert.equal(contextFor({ capabilities: ['ai'] }, core).services.schedule, undefined)

  const ctx = contextFor({ capabilities: ['schedule'] }, core)
  for (const fn of ['register', 'unregister', 'list', 'runNow']) {
    assert.equal(typeof ctx.services.schedule[fn], 'function', fn)
  }
  const job = ctx.services.schedule.register({ id: 'tick', name: 'Tick', schedule: 'every 1h', run: () => {} })
  assert.equal(job.id, 'void-plugin-demo:tick')
  assert.equal(job.owner, 'void-plugin-demo')
})

test('a plugin whose init fails, or that is unloaded, loses its scheduled jobs', async (t) => {
  quiet(t)
  const scheduler = await makeScheduler(t)
  const pluginsDir = tmpDir('plugins-')
  writePlugin(pluginsDir, 'void-plugin-cron', { capabilities: ['schedule'] },
    `module.exports = (app, ctx) => { ctx.services.schedule.register({ id: 'tick', schedule: 'every 1h', run: () => {} }) }`)
  writePlugin(pluginsDir, 'void-plugin-halfway', { capabilities: ['schedule'] },
    `module.exports = async (app, ctx) => {
       ctx.services.schedule.register({ id: 'tick', schedule: 'every 1h', run: () => {} })
       throw new Error('later step failed')
     }`)
  const core = makeCore({ pluginDirs: [pluginsDir], scheduler })

  const loaded = await loadPlugins(express(), core)
  assert.deepEqual(loaded.map(p => p.name), ['void-plugin-cron'])
  assert.deepEqual(loaded[0].capabilities, ['schedule'])
  assert.deepEqual(scheduler.list().map(j => j.id), ['void-plugin-cron:tick'])

  assert.equal(unloadPluginJobs('void-plugin-cron', core), 1)
  assert.deepEqual(scheduler.list(), [])
})

test('reloading plugins drops the jobs of the previous load first', async (t) => {
  quiet(t)
  const scheduler = await makeScheduler(t)
  const pluginsDir = tmpDir('plugins-')
  const dir = writePlugin(pluginsDir, 'void-plugin-cron', { capabilities: ['schedule'] },
    `module.exports = (app, ctx) => { ctx.services.schedule.register({ id: 'first', schedule: 'every 1h', run: () => {} }) }`)
  const core = makeCore({ pluginDirs: [pluginsDir], scheduler })
  await loadPlugins(express(), core)
  assert.deepEqual(scheduler.list().map(j => j.id), ['void-plugin-cron:first'])
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ name: 'void-plugin-cron', capabilities: [] }))
  delete require.cache[require.resolve(dir)]
  await loadPlugins(express(), core)
  assert.deepEqual(scheduler.list(), [])
})

test('unloadPlugin (disable, uninstall) removes the plugin\'s scheduled jobs as well as its tools', async (t) => {
  quiet(t)
  const scheduler = await makeScheduler(t)
  const pluginsDir = tmpDir('plugins-')
  writePlugin(pluginsDir, 'void-plugin-cron', { capabilities: ['schedule'] },
    `module.exports = (app, ctx) => { ctx.services.schedule.register({ id: 'tick', schedule: 'every 1h', run: () => {} }) }`)
  const core = makeCore({ pluginDirs: [pluginsDir], scheduler })
  await loadPlugins(express(), core)
  assert.deepEqual(scheduler.list().map(j => j.id), ['void-plugin-cron:tick'])
  require('../../server/plugin-loader').unloadPlugin('void-plugin-cron', core)
  assert.deepEqual(scheduler.list(), [])
})

// Writes a plugin directory from { relative path: contents } (objects are written as JSON)
const writePluginFiles = (dir, name, files) => {
  const pluginDir = path.join(dir, name)
  for (const [file, contents] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(pluginDir, file)), { recursive: true })
    fs.writeFileSync(path.join(pluginDir, file), typeof contents === 'string' ? contents : JSON.stringify(contents))
  }
  return pluginDir
}

// A server entry that records it ran, as data/<name>/ran
const marker = (label) => `module.exports = (app, ctx) => require('fs').writeFileSync(require('path').join(ctx.dataDir, 'ran'), '${label}')`
const ran = (core, name) => {
  const file = path.join(core.dataRoot, name, 'ran')
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null
}

test('the server entry: manifest server.entry first, then package.json main or index.js, else client only', async (t) => {
  const lines = quiet(t)
  const pluginsDir = tmpDir('plugins-')
  writePluginFiles(pluginsDir, 'void-plugin-declared', {
    'manifest.json': { name: 'void-plugin-declared', server: { entry: 'server/entry.js' } },
    'package.json': { main: 'legacy.js' },
    'legacy.js': marker('main'),
    'server/entry.js': marker('server.entry')
  })
  writePluginFiles(pluginsDir, 'void-plugin-main', {
    'manifest.json': { name: 'void-plugin-main' },
    'package.json': { main: 'server/index.js' },
    'server/index.js': marker('main')
  })
  writePluginFiles(pluginsDir, 'void-plugin-root', { 'manifest.json': { name: 'void-plugin-root' }, 'index.js': marker('index.js') })
  // Written for an older server: fields it no longer reads, and a server.entry that was never checked
  writePluginFiles(pluginsDir, 'void-plugin-legacy', {
    'manifest.json': {
      name: 'void-plugin-legacy',
      server: { entry: 'server/missing.js' },
      client: { entry: 'client/index.jsx', routes: [{ path: '', component: 'LegacyPage', title: 'Legacy' }] },
      dependencies: { runtime: ['lucide-react'], devDependencies: [] }
    },
    'package.json': { main: 'server/index.js' },
    'server/index.js': marker('main')
  })
  writePluginFiles(pluginsDir, 'void-plugin-pages', {
    'manifest.json': { name: 'void-plugin-pages', client: { entry: 'client/index.jsx' }, nav: { title: 'Pages', icon: 'file' } },
    'client/index.jsx': 'export const routes = []'
  })
  const core = makeCore({ pluginDirs: [pluginsDir] })

  const loaded = await loadPlugins(express(), core)
  const byName = Object.fromEntries(loaded.map(p => [p.name, p]))

  assert.deepEqual(Object.keys(byName).sort(), ['void-plugin-declared', 'void-plugin-legacy', 'void-plugin-main', 'void-plugin-pages', 'void-plugin-root'])
  assert.deepEqual(getLoadFailures(), [])
  assert.equal(ran(core, 'void-plugin-declared'), 'server.entry')
  assert.equal(ran(core, 'void-plugin-main'), 'main')
  assert.equal(ran(core, 'void-plugin-root'), 'index.js')
  assert.equal(ran(core, 'void-plugin-legacy'), 'main')
  assert.ok(lines.some(l => l.includes('void-plugin-legacy') && l.includes('server/missing.js')))
  assert.equal(byName['void-plugin-pages'].status, 'active')
  assert.equal(byName['void-plugin-pages'].navTitle, 'Pages')
  assert.equal(fs.existsSync(path.join(core.dataRoot, 'void-plugin-pages')), false, 'a client-only plugin gets no ctx')
  assert.ok(lines.some(l => l.includes('void-plugin-pages') && l.includes('client only')))
  for (const field of ['clientRoutes', 'clientEntry', 'configurable']) {
    assert.equal(field in byName['void-plugin-legacy'], false, field)
  }
})

test('a server entry that cannot be found is a load failure', async (t) => {
  quiet(t)
  const pluginsDir = tmpDir('plugins-')
  writePluginFiles(pluginsDir, 'void-plugin-gone', { 'manifest.json': { name: 'void-plugin-gone', server: { entry: 'server/index.js' } } })
  writePluginFiles(pluginsDir, 'void-plugin-escape', {
    'manifest.json': { name: 'void-plugin-escape', server: { entry: '../void-plugin-ok/index.js' } },
    'index.js': 'module.exports = () => {}'
  })
  writePluginFiles(pluginsDir, 'void-plugin-badmain', { 'manifest.json': { name: 'void-plugin-badmain' }, 'package.json': { main: 'server/index.js' } })
  writePluginFiles(pluginsDir, 'void-plugin-ok', { 'manifest.json': { name: 'void-plugin-ok' }, 'index.js': 'module.exports = () => {}' })

  const loaded = await loadPlugins(express(), makeCore({ pluginDirs: [pluginsDir] }))

  assert.deepEqual(loaded.map(p => p.name), ['void-plugin-ok'])
  const failures = Object.fromEntries(getLoadFailures().map(f => [f.name, f.reason]))
  assert.match(failures['void-plugin-gone'], /server\.entry "server\/index\.js" not found/)
  assert.match(failures['void-plugin-escape'], /outside the plugin directory/)
  assert.match(failures['void-plugin-badmain'], /"main" "server\/index\.js" not found/)
  for (const f of getLoadFailures()) assert.equal(f.reason.includes(pluginsDir), false, 'no absolute paths')
})

test('minServerVersion newer than the running server skips the plugin with a load failure', async (t) => {
  const lines = quiet(t)
  const pluginsDir = tmpDir('plugins-')
  const plugin = (name, manifest) => writePluginFiles(pluginsDir, name, { 'manifest.json': { name, ...manifest }, 'index.js': marker(name) })
  plugin('void-plugin-future', { minServerVersion: '0.19.0' })
  plugin('void-plugin-same', { minServerVersion: '0.18.0' })
  plugin('void-plugin-older', { minServerVersion: 'v0.9.12' })
  plugin('void-plugin-any', {})
  plugin('void-plugin-garbled', { minServerVersion: 'soon' })
  const core = makeCore({ pluginDirs: [pluginsDir], appVersion: '0.18.0' })

  const loaded = await loadPlugins(express(), core)

  assert.deepEqual(loaded.map(p => p.name).sort(), ['void-plugin-any', 'void-plugin-garbled', 'void-plugin-older', 'void-plugin-same'])
  assert.deepEqual(getLoadFailures(), [{ name: 'void-plugin-future', reason: getLoadFailures()[0].reason }])
  assert.match(getLoadFailures()[0].reason, /Requires void-server 0\.19\.0 or later \(this is 0\.18\.0\)/)
  assert.equal(ran(core, 'void-plugin-future'), null, 'its code never ran')
  assert.ok(lines.some(l => l.includes('Skipping void-plugin-future')))

  // Without a known app version nothing is skipped
  const unknown = await loadPlugins(express(), makeCore({ pluginDirs: [pluginsDir] }))
  assert.equal(unknown.length, 5)
})

test('the in-tree ascii and verify plugins load (verify without a server entry, ascii with its text tools)', async (t) => {
  quiet(t)
  const pluginsDir = tmpDir('plugins-')
  for (const name of ['void-plugin-ascii', 'void-plugin-verify']) {
    fs.symlinkSync(path.join(__dirname, '..', '..', 'plugins', name), path.join(pluginsDir, name), 'dir')
  }
  const pkg = require('../../package.json')
  const toolRegistry = createToolRegistry()

  const loaded = await loadPlugins(express(), makeCore({ pluginDirs: [pluginsDir], appVersion: pkg.version, toolRegistry }))

  assert.deepEqual(getLoadFailures(), [])
  assert.deepEqual(loaded.map(p => [p.name, p.mountPath, p.status]), [
    ['void-plugin-ascii', '/ascii', 'active'],
    ['void-plugin-verify', '/verify', 'active']
  ])
  assert.deepEqual(toolRegistry.inlineTools().map(t => t.name), ['ascii.banner', 'ascii.box', 'ascii.decorate', 'ascii.chart'])
})

test('the in-tree livecode plugin opens its listed public routes at its mount path; a user copy opens none', async (t) => {
  quiet(t)
  const { isPublicRoute } = require('../../server/middleware/owner-gate')
  const { unloadPlugin } = require('../../server/plugin-loader')
  const pkg = require('../../package.json')
  const inTree = tmpDir('plugins-')
  fs.symlinkSync(path.join(__dirname, '..', '..', 'plugins', 'void-plugin-livecode'), path.join(inTree, 'void-plugin-livecode'), 'dir')
  const core = makeCore({ pluginDirs: [inTree], appVersion: pkg.version, queues: {}, pluginConfig: { 'void-plugin-livecode': { mountPath: '/onair' } } })
  t.after(() => unloadPlugin('void-plugin-livecode', core))

  await loadPlugins(express(), core)
  assert.deepEqual(getLoadFailures(), [])
  assert.equal(isPublicRoute('POST', '/api/onair/audience/suggestions'), true)
  assert.equal(isPublicRoute('GET', '/api/onair/obs/state'), true)
  assert.equal(isPublicRoute('POST', '/api/livecode/audience/suggestions'), false, 'only at the configured mount path')
  assert.equal(isPublicRoute('GET', '/api/onair/state'), false)

  await unloadPlugin('void-plugin-livecode', core)
  assert.equal(isPublicRoute('POST', '/api/onair/audience/suggestions'), false, 'disabling closes them at once')

  // The same name installed by the user (a copy outside plugins/) gets no public routes
  const userDir = tmpDir('user-plugins-')
  fs.cpSync(path.join(__dirname, '..', '..', 'plugins', 'void-plugin-livecode'), path.join(userDir, 'void-plugin-livecode'), { recursive: true })
  await loadPlugins(express(), makeCore({ pluginDirs: [userDir], appVersion: pkg.version, queues: {} }))
  assert.deepEqual(getLoadedPlugins().map(p => p.name), ['void-plugin-livecode'])
  assert.equal(isPublicRoute('POST', '/api/livecode/audience/suggestions'), false)
})
