// /api/plugins (server/routes/plugins.js): owner gating, response shapes, bootstrap stub and config saves.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
// Before any server module loads: PUT /connections/context saves settings under the data folder
process.env.VOID_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-routes-data-'))
const express = require('express')
const { loadOrCreateKey, getKey } = require('../../server/services/owner-key-service')
const { ownerGate } = require('../../server/middleware/owner-gate')
const { createPluginRoutes, RESERVED_MOUNT_SEGMENTS } = require('../../server/routes/plugins')
const { setIO, OWNER_ROOM } = require('../../server/utils/broadcast')

loadOrCreateKey(fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-routes-')))

const fakeManager = (overrides = {}) => {
  let config = {}
  return {
    listInstalledPlugins: () => [{ name: 'void-plugin-a', mountPath: '/a' }, { name: 'void-plugin-b', mountPath: '/b' }],
    listAvailablePlugins: () => [{ name: 'void-plugin-c' }],
    loadManifest: () => ({ version: 1, plugins: {} }),
    installPlugin: async (source) => ({ success: true, plugin: 'void-plugin-c', message: `installed ${source}` }),
    validatePluginName: () => ({ valid: true }),
    uninstallPlugin: (name) => ({ success: true, message: `removed ${name}` }),
    setPluginEnabled: (name, enabled) => ({ success: true, plugin: name, enabled, requiresRestart: true, message: 'Restart required.' }),
    checkAllPluginUpdates: async () => [{ name: 'void-plugin-a', hasUpdate: false }],
    checkPluginUpdate: async (name) => ({ name, hasUpdate: false }),
    updatePlugin: async (name) => ({ success: true, plugin: name }),
    loadConfig: () => structuredClone(config),
    saveConfig: (next) => { config = structuredClone(next) },
    savedConfig: () => config,
    ...overrides
  }
}

const loadedPlugin = () => ({ name: 'void-plugin-a', mountPath: '/a', status: 'active', navSection: 'Plugins', navTitle: 'A', navIcon: 'box', walkthroughsDir: '/x' })

const startApp = async (t, deps = {}) => {
  const pluginManager = 'pluginManager' in deps ? deps.pluginManager : fakeManager()
  const plugins = [loadedPlugin()]
  const app = express()
  app.use(express.json())
  app.use(ownerGate)
  app.use('/api/plugins', createPluginRoutes({
    pluginManager,
    versionService: { isDocker: () => false, rebuildClient: async () => {} },
    scheduler: null,
    getPlugins: () => plugins,
    ...deps
  }))
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve) }))
  t.mock.method(console, 'log', () => {})
  const { port } = server.address()
  const call = async (method, route, body, { owner = true } = {}) => {
    const res = await fetch(`http://127.0.0.1:${port}/api/plugins${route}`, {
      method,
      headers: {
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(owner ? { authorization: `Bearer ${getKey()}` } : {})
      },
      body: body === undefined ? undefined : JSON.stringify(body)
    })
    return { status: res.status, body: await res.json() }
  }
  return { call, pluginManager, plugins }
}

const ROUTES = [
  ['GET', ''], ['GET', '/manifest'], ['POST', '/install', { plugin: 'void-plugin-c' }], ['DELETE', '/void-plugin-a'],
  ['PUT', '/void-plugin-a/enable', { enabled: false }], ['PUT', '/void-plugin-a/config', { navTitle: 'X' }],
  ['GET', '/updates'], ['GET', '/void-plugin-a/check-update'], ['POST', '/void-plugin-a/update', {}],
  ['GET', '/directory'], ['POST', '/directory/reviews', {}], ['POST', '/directory/listings', {}],
  ['POST', '/directory/retract/bafkreia', {}], ['POST', '/directory/refresh', {}], ['POST', '/directory/install', {}],
  ['POST', '/directory/pins', {}], ['POST', '/directory/remote-pins/bafkreia', {}], ['POST', '/directory/remote-pins/bafkreia/check', {}], ['PUT', '/directory/pins/settings', { autoRemote: true }],
  ['GET', '/connections'], ['PUT', '/connections/context', { enabled: false }],
  ['PUT', '/connections/federation', { plugins: { 'void-plugin-a': false } }]
]

test('every plugin route needs the owner', async (t) => {
  const { call } = await startApp(t)
  for (const [method, route, body] of ROUTES) {
    const res = await call(method, route, body, { owner: false })
    assert.equal(res.status, 401, `${method} ${route}`)
  }
})

test('changes name requireOwner themselves, not only the app-wide gate', () => {
  const router = createPluginRoutes({ pluginManager: fakeManager(), versionService: {}, scheduler: null })
  const guarded = router.stack
    .filter(layer => layer.route)
    .filter(layer => layer.route.stack.some(s => s.name === 'requireOwner'))
    .map(layer => `${Object.keys(layer.route.methods)[0].toUpperCase()} ${layer.route.path}`)
  assert.deepEqual(guarded.sort(), ['DELETE /:name', 'POST /:name/update', 'POST /directory/install', 'POST /directory/listings', 'POST /directory/pins', 'POST /directory/refresh', 'POST /directory/remote-pins/:cid', 'POST /directory/remote-pins/:cid/check', 'POST /directory/retract/:cid', 'POST /directory/reviews', 'POST /install', 'PUT /:name/config', 'PUT /:name/enable', 'PUT /connections/context', 'PUT /connections/federation', 'PUT /directory/pins/settings'])
})

test('GET /api/plugins merges runtime status and hides loader internals', async (t) => {
  const { call } = await startApp(t)
  const res = await call('GET', '')
  assert.equal(res.status, 200)
  assert.deepEqual(res.body.installed.map(p => [p.name, p.loaded, p.status]), [['void-plugin-a', true, 'active'], ['void-plugin-b', false, 'stopped']])
  assert.deepEqual(res.body.available, [{ name: 'void-plugin-c' }])
  assert.equal(res.body.loadedPlugins[0].name, 'void-plugin-a')
  assert.equal('walkthroughsDir' in res.body.loadedPlugins[0], false)
})

test('bootstrap mode serves an empty plugin list', async (t) => {
  const { call } = await startApp(t, { pluginManager: null })
  const res = await call('GET', '')
  assert.deepEqual(res.body, { installed: [], available: [], loadedPlugins: [], bootstrapMode: true })
})

test('install, enable and uninstall validate input and answer as before', async (t) => {
  const { call } = await startApp(t)
  assert.deepEqual((await call('POST', '/install', {})).body, { error: 'Plugin name or gitUrl required' })
  const installed = await call('POST', '/install', { plugin: 'void-plugin-c' })
  assert.equal(installed.status, 200)
  assert.equal(installed.body.plugin, 'void-plugin-c')
  assert.equal(installed.body.rebuilding, undefined)

  assert.equal((await call('PUT', '/void-plugin-a/enable', { enabled: 'yes' })).status, 400)
  const enabled = await call('PUT', '/void-plugin-a/enable', { enabled: true })
  assert.deepEqual(enabled.body, { success: true, plugin: 'void-plugin-a', enabled: true, requiresRestart: true, message: 'Restart required.' })

  assert.deepEqual((await call('DELETE', '/void-plugin-a')).body, { success: true, message: 'removed void-plugin-a' })
})

test('config saves nav settings through the plugin manager and updates the loaded plugin', async (t) => {
  const { call, pluginManager, plugins } = await startApp(t)
  assert.equal((await call('PUT', '/void-plugin-x/config', { navTitle: 'X' })).status, 404)

  const res = await call('PUT', '/void-plugin-a/config', { navSection: null, navTitle: 'Renamed', navIcon: 'star' })
  assert.equal(res.status, 200)
  assert.equal(res.body.requiresRestart, undefined)
  assert.equal(res.body.message, 'Configuration saved.')
  assert.deepEqual(pluginManager.savedConfig(), { 'void-plugin-a': { mountPath: '/a', navConfig: { navSection: null, navTitle: 'Renamed', navIcon: 'star' } } })
  assert.equal(plugins[0].navTitle, 'Renamed')
})

// Records io.to(room).emit(event, data) calls
const fakeIO = (t) => {
  const events = []
  setIO({ to: room => ({ emit: (event, data) => events.push([room, event, data]) }) })
  t.after(() => setIO(null))
  return events
}

const rebuildOutcome = (outcome) => {
  let settle
  const done = new Promise(resolve => { settle = resolve })
  return {
    done,
    versionService: {
      isDocker: () => true,
      rebuildClient: () => {
        const run = outcome === 'ok' ? Promise.resolve() : Promise.reject(new Error('vite failed'))
        run.then(() => setImmediate(settle), () => setImmediate(settle))
        return run
      }
    }
  }
}

test('installing in Docker rebuilds the client and tells owner sockets only', async (t) => {
  const events = fakeIO(t)
  t.mock.method(console, 'error', () => {})
  const ok = rebuildOutcome('ok')
  const { call } = await startApp(t, { versionService: ok.versionService })
  const res = await call('POST', '/install', { plugin: 'void-plugin-c' })
  assert.equal(res.body.rebuilding, true)
  await ok.done
  assert.deepEqual(events, [[OWNER_ROOM, 'plugin:rebuild:complete', { plugin: 'void-plugin-c' }]])

  events.length = 0
  const failed = rebuildOutcome('fail')
  const second = await startApp(t, { versionService: failed.versionService })
  await second.call('POST', '/install', { plugin: 'void-plugin-c' })
  await failed.done
  assert.deepEqual(events, [[OWNER_ROOM, 'plugin:rebuild:failed', { plugin: 'void-plugin-c', error: 'vite failed' }]])
})

test('enabling or disabling never rebuilds the client, even in Docker', async (t) => {
  const events = fakeIO(t)
  let rebuilds = 0
  const { call } = await startApp(t, { versionService: { isDocker: () => true, rebuildClient: async () => { rebuilds++ } } })
  for (const enabled of [false, true]) {
    const res = await call('PUT', '/void-plugin-a/enable', { enabled })
    assert.equal(res.body.rebuilding, undefined)
    assert.equal(res.body.requiresRestart, true)
  }
  assert.equal(rebuilds, 0)
  assert.deepEqual(events, [])
})

test('a changed mountPath must be one free segment outside the core routes', async (t) => {
  const { call, pluginManager } = await startApp(t)
  const refused = [
    ['a/b', /one segment/], ['/a/b', /one segment/], ['/', /one segment/], ['/../x', /one segment/], ['/a b', /one segment/],
    [`/${'x'.repeat(65)}`, /one segment/], [42, /one segment/], [{ path: '/x' }, /one segment/],
    ['/api', /void-server itself/], ['/Settings', /void-server itself/], ['/owner', /void-server itself/], ['/assets', /void-server itself/],
    ['/B', /already used by void-plugin-b/]
  ]
  for (const [mountPath, message] of refused) {
    const res = await call('PUT', '/void-plugin-a/config', { mountPath })
    assert.equal(res.status, 400, JSON.stringify(mountPath))
    assert.match(res.body.error, message, JSON.stringify(mountPath))
  }
  assert.deepEqual(pluginManager.savedConfig(), {})

  const unchanged = await call('PUT', '/void-plugin-a/config', { mountPath: '/a' })
  assert.equal(unchanged.status, 200)
  assert.equal(unchanged.body.requiresRestart, false)

  const moved = await call('PUT', '/void-plugin-a/config', { mountPath: '/my_plugin-2' })
  assert.equal(moved.status, 200)
  assert.equal(moved.body.requiresRestart, true)
  assert.equal(pluginManager.savedConfig()['void-plugin-a'].mountPath, '/my_plugin-2')
})

test('reserved mount segments cover every core API prefix, client page and public path', () => {
  const root = path.join(__dirname, '../..')
  const read = (file) => fs.readFileSync(path.join(root, file), 'utf8')
  const apiPrefixes = [...read('server/index.js').matchAll(/app\.(?:use|get|post|put|patch|delete)\(\s*'\/api\/([^/']+)/g)].map(m => m[1])
  const pages = [...read('client/src/App.jsx').matchAll(/path="\/?([^/":*]+)/g)].map(m => m[1])
  const publicPaths = fs.readdirSync(path.join(root, 'client/public')).filter(name => !name.includes('.'))
  assert.ok(apiPrefixes.length > 10 && pages.length > 10)
  const missing = [...new Set([...apiPrefixes, ...pages, ...publicPaths])].filter(s => !RESERVED_MOUNT_SEGMENTS.has(s.toLowerCase()))
  assert.deepEqual(missing, [])
})

test('connections: providers with the owner switch, the bus snapshot, and validated context settings', async (t) => {
  const { createChatContextRegistry } = require('../../server/services/plugin-api/plugin-chat-context')
  const { createPluginBus } = require('../../server/services/plugin-api/plugin-bus')
  const chatContext = createChatContextRegistry()
  chatContext.forPlugin('void-plugin-a', { inTree: true }).register({ id: 'now', description: 'Now', provide: () => 'x' })
  chatContext.forPlugin('void-plugin-b', { inTree: false }).register({ id: 'peek', description: 'Peek', provide: () => 'y' })
  const bus = createPluginBus({ log: () => {} })
  bus.register('void-plugin-a', { provides: {}, emits: {}, requests: ['b.thing'], subscribes: [] })
  const { call } = await startApp(t, { chatContext, bus })

  const res = await call('GET', '/connections')
  assert.equal(res.status, 200)
  assert.deepEqual(res.body.context.providers.map(p => [p.plugin, p.id, p.allowed, p.lastRun]),
    [['void-plugin-a', 'now', true, null], ['void-plugin-b', 'peek', false, null]])
  assert.equal(res.body.context.providers[0].provide, undefined)
  assert.deepEqual(res.body.bus.links.map(l => [l.kind, l.source, l.target, l.name, l.declared]), [['request', 'void-plugin-a', 'void-plugin-b', 'thing', false]])

  const bad = await call('PUT', '/connections/context', { budgetTokens: 1 })
  assert.equal(bad.status, 400)
  const saved = await call('PUT', '/connections/context', { plugins: { 'void-plugin-b': true }, timeoutMs: 900 })
  assert.equal(saved.status, 200)
  assert.equal(saved.body.context.settings.timeoutMs, 900)
  assert.equal(saved.body.context.providers.find(p => p.plugin === 'void-plugin-b').allowed, true)
})

test('connections: plugins that message federation peers, built-ins allowed and installed ones only once switched on', async (t) => {
  const { createFederationMessages } = require('../../server/services/plugin-api/plugin-federation')
  const { isFederationAllowed } = require('../../server/services/plugin-federation-settings')
  const federationMessages = createFederationMessages({ federation: () => { throw new Error('not reached') }, isEnabled: () => true, isAllowed: isFederationAllowed, log: () => {} })
  federationMessages.forPlugin('void-plugin-chat', { inTree: true }).onMessage('message', () => {})
  const installed = federationMessages.forPlugin('void-plugin-other', { inTree: false })
  installed.onMessage('ping', () => {})
  const { call } = await startApp(t, { federationMessages })

  const res = await call('GET', '/connections')
  assert.deepEqual(res.body.federation.plugins.map(p => [p.plugin, p.inTree, p.allowed, p.kinds]),
    [['void-plugin-chat', true, true, ['message']], ['void-plugin-other', false, false, ['ping']]])
  assert.equal(installed.enabled(), false)
  assert.deepEqual(installed.peers(), [])
  assert.equal((await installed.send('void-x', 'ping', {})).code, 'not-allowed')

  for (const body of [{}, { plugins: { other: true } }, { plugins: { 'void-plugin-other': 'yes' } }, { plugins: {}, extra: 1 }]) {
    assert.equal((await call('PUT', '/connections/federation', body)).status, 400, JSON.stringify(body))
  }
  const saved = await call('PUT', '/connections/federation', { plugins: { 'void-plugin-other': true, 'void-plugin-chat': false } })
  assert.equal(saved.status, 200)
  assert.deepEqual(saved.body.federation.plugins.map(p => [p.plugin, p.allowed]), [['void-plugin-chat', false], ['void-plugin-other', true]])
  assert.equal(installed.enabled(), true)
  // A plugin switched off takes no messages, and says no more than a missing handler would
  const answer = await federationMessages.dispatch({ plugin: 'chat', kind: 'message', payload: {} }, { serverId: 'void-x', trustLevel: 'verified' })
  assert.equal(answer.code, 'not-accepted')
})
