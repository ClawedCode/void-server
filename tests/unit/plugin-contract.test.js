// Contract test for every in-tree plugin (plugins/void-plugin-*, found by glob): its manifest.json matches the
// schema in docs/PLUGINS.md, and the real loader initialises it into a temp data root with every external
// service stubbed. A new plugin is covered the moment its directory exists.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')
const express = require('express')
const { CAPABILITIES, loadPlugins, getLoadFailures, toPublicPlugin, normalizeBodyLimit, normalizeActions, normalizeWidgets, unloadPlugin, stopWorkers } = require('../../server/plugin-loader')
const { createToolRegistry } = require('../../server/services/mcp/tool-registry')
const { createScheduler } = require('../../server/services/scheduler')
const { createFederationMessages } = require('../../server/services/plugin-api/plugin-federation')
const { resolveServerEntry } = require('../../server/lib/plugin-manifest')
const { compareVersions } = require('../../server/lib/compare-versions')
const { tmpDir } = require('./helpers/tmp-dir')

const PLUGINS_DIR = path.join(__dirname, '..', '..', 'plugins')
const APP_VERSION = require('../../package.json').version
const SEMVER = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/
const MOUNT_PATH = /^\/[A-Za-z0-9_-]+$/
const KEBAB_ICON = /^[a-z0-9]+(-[a-z0-9]+)*$/

const pluginNames = fs.readdirSync(PLUGINS_DIR, { withFileTypes: true })
  .filter(entry => entry.name.startsWith('void-plugin-') && entry.isDirectory())
  .map(entry => entry.name)
  .sort()

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'))
const manifestOf = (name) => readJson(path.join(PLUGINS_DIR, name, 'manifest.json'))
const isFile = (file) => fs.existsSync(file) && fs.statSync(file).isFile()

const checkNavEntry = (entry, label) => {
  assert.equal(typeof entry.title, 'string', `${label} title`)
  assert.ok(entry.title.trim(), `${label} title is not empty`)
  assert.match(entry.icon, KEBAB_ICON, `${label} icon is a kebab-case lucide name`)
}

test('the glob finds the in-tree plugins', () => {
  assert.ok(pluginNames.length > 0)
})

for (const name of pluginNames) {
  const dir = path.join(PLUGINS_DIR, name)

  test(`${name}: manifest follows the documented schema`, () => {
    const manifest = manifestOf(name)
    assert.equal(manifest.name, name, 'manifest name equals the directory name')
    assert.match(manifest.version, SEMVER)
    assert.match(manifest.minServerVersion, SEMVER)
    assert.notEqual(compareVersions(APP_VERSION, manifest.minServerVersion), -1, 'minServerVersion is not newer than this server')
    assert.equal(typeof manifest.description, 'string')
    assert.ok(manifest.description.trim())

    const packagePath = path.join(dir, 'package.json')
    if (fs.existsSync(packagePath)) assert.equal(readJson(packagePath).version, manifest.version, 'package.json version matches')

    const capabilities = manifest.capabilities ?? []
    assert.ok(Array.isArray(capabilities))
    assert.deepEqual(capabilities.filter(c => !CAPABILITIES.includes(c)), [], 'only known capabilities')
    assert.equal(new Set(capabilities).size, capabilities.length, 'no duplicate capabilities')

    if (manifest.server !== undefined) {
      assert.equal(typeof manifest.server.entry, 'string')
      assert.ok(isFile(path.join(dir, manifest.server.entry)), `server entry ${manifest.server.entry} exists`)
    }
    if (manifest.client !== undefined) {
      assert.equal(typeof manifest.client.entry, 'string')
      assert.ok(isFile(path.join(dir, manifest.client.entry)), `client entry ${manifest.client.entry} exists`)
    }
    assert.ok(manifest.server || manifest.client, 'declares a server or a client entry')
    // The loader resolves the same entry the manifest declares (no silent fallback)
    const resolved = resolveServerEntry(dir, manifest)
    assert.equal(resolved.error, undefined)
    assert.equal(resolved.note, undefined)
    if (manifest.server) assert.equal(resolved.entry, path.resolve(dir, manifest.server.entry))

    assert.match(manifest.defaultMountPath, MOUNT_PATH)
    if (manifest.bodyLimit !== undefined) assert.ok(normalizeBodyLimit(manifest.bodyLimit), 'valid bodyLimit')

    assert.ok(manifest.nav && typeof manifest.nav === 'object', 'has nav')
    assert.ok(manifest.nav.section === null || typeof manifest.nav.section === 'string')
    checkNavEntry(manifest.nav, 'nav')
    for (const [i, item] of (manifest.nav.items ?? []).entries()) {
      checkNavEntry(item, `nav.items[${i}]`)
      assert.equal(typeof item.path, 'string')
      assert.ok(item.path === '' || item.path.startsWith('/'), `nav.items[${i}] path is relative to the mount path`)
    }

    assert.deepEqual(normalizeActions(manifest.actions).rejected, [], 'actions are well formed')
    assert.deepEqual(normalizeWidgets(manifest.widgets, name).rejected, [], 'widgets are well formed')
  })
}

test('every in-tree plugin loads through the real loader and registers what its manifest declares', async (t) => {
  const lines = []
  for (const method of ['log', 'warn', 'error']) t.mock.method(console, method, (...args) => lines.push(args.join(' ')))

  const dataRoot = tmpDir('plugin-contract-', t)
  const scheduler = createScheduler({ dir: path.join(dataRoot, 'scheduler'), log: () => {} })
  const toolRegistry = createToolRegistry()
  const incidents = { report: async () => {}, resolve: async () => {} }
  // Services behind capabilities are inert fakes; the loader never reaches Neo4j, a model server or IPFS.
  const features = { isEnabled: () => false, subscribe: () => () => {} }
  // Plugin messages to federation peers: a registry of its own whose federation is off and never read
  const federationMessages = createFederationMessages({ federation: () => { throw new Error('federation is not reached in the contract test') }, isEnabled: () => false })
  const core = {
    dataRoot,
    pluginDirs: [PLUGINS_DIR],
    pluginConfig: {},
    appVersion: APP_VERSION,
    express,
    browserService: {},
    ffmpegService: {},
    aiProvider: { generate: async () => ({ success: true, content: '' }) },
    scheduler,
    toolRegistry,
    features,
    incidents,
    notifications: { add: async () => null },
    secrets: { get: async () => null, set: async () => {}, delete: async () => {}, list: async () => [] },
    memory: {},
    datasets: {},
    imagegen: {},
    mediaRender: {},
    ipfs: {},
    queues: {},
    audioLibrary: {},
    checkout: { root: dataRoot, isTestCheckout: false, agents: () => [], runAgent: async () => ({ success: false }) },
    audit: { record: async () => {} },
    federationMessages
  }
  // Whatever a plugin started on load is stopped through the loader's own unload path
  t.after(async () => {
    await stopWorkers()
    for (const name of pluginNames) await unloadPlugin(name, core)
    await scheduler.stop()
  })

  const app = express()
  const loaded = await loadPlugins(app, core)

  assert.deepEqual(getLoadFailures(), [])
  assert.deepEqual(loaded.map(p => p.name).sort(), pluginNames, 'every plugin loaded')

  for (const entry of loaded) {
    const manifest = manifestOf(entry.name)
    const label = entry.name
    assert.equal(entry.status, 'active', label)
    assert.equal(entry.mountPath, manifest.defaultMountPath, label)
    assert.deepEqual(entry.capabilities, manifest.capabilities ?? [], label)
    assert.equal(entry.navSection, manifest.nav.section, label)
    assert.equal(entry.navTitle, manifest.nav.title, label)
    assert.equal(entry.navIcon, manifest.nav.icon, label)
    assert.deepEqual(entry.navItems, manifest.nav.items ?? [], label)
    assert.deepEqual(entry.widgets.map(w => w.id), (manifest.widgets ?? []).map(w => w.id), label)
    assert.deepEqual(entry.actions.map(a => a.id), (manifest.actions ?? []).map(a => a.id), label)
    assert.equal(entry.bodyLimit, manifest.bodyLimit ? normalizeBodyLimit(manifest.bodyLimit) : undefined, label)
    // The server-side data dir exists for plugins that run server code
    assert.equal(fs.existsSync(path.join(dataRoot, entry.name)), Boolean(manifest.server), `${label}: data dir only for server plugins`)
    // A "worker" plugin registers one; others never have a worker status
    assert.equal(toPublicPlugin(entry).worker !== undefined, (manifest.capabilities ?? []).includes('worker'), `${label}: worker registered iff declared`)
    assert.ok(lines.some(l => l.includes(`Loaded ${entry.name}`) && l.includes('(client only)') === !manifest.server), `${label}: client-only iff no server entry`)
  }

  // Only plugins that declare the federation capability take federation messages, under their own short name
  const declaresFederation = pluginNames.filter(n => (manifestOf(n).capabilities ?? []).includes('federation'))
  for (const { plugin, short, kinds } of federationMessages.list()) {
    assert.ok(declaresFederation.includes(plugin), `${plugin} takes federation messages without declaring the capability`)
    assert.equal(short, plugin.replace('void-plugin-', ''))
    assert.ok(kinds.length > 0 && kinds.length <= 10, plugin)
  }

  // A plugin with a server entry mounts something on the app
  const stack = app._router?.stack ?? []
  const withServer = pluginNames.filter(n => manifestOf(n).server)
  assert.ok(withServer.length === 0 || stack.length > 0, 'server plugins mounted routes')
})
