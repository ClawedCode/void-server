// The `worker` capability: the loader starts a registered worker after load (plugin enabled, plugin-workers
// feature on), stops it on unload, feature off and shutdown, restarts it after a crash, notifies the owner,
// and exposes its status in the plugin list and data/plugin-workers/status.json.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const express = require('express')
const { loadPlugins, unloadPlugin, toPublicPlugin, getLoadedPlugins, stopWorkers, buildPluginContext, CAPABILITIES } = require('../../server/plugin-loader')
const { createFeatureRegistry } = require('../../server/services/feature-registry')

const tmpDir = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix))
const wait = (ms = 20) => new Promise(resolve => setTimeout(resolve, ms))

const quiet = (t) => {
  const lines = []
  for (const method of ['log', 'warn', 'error']) t.mock.method(console, method, (...args) => lines.push(args.join(' ')))
  return lines
}

// A worker plugin that records its lifecycle in a global the test can read.
const WORKER_SOURCE = (key) => `
module.exports = (app, ctx) => {
  const events = global['${key}'] = global['${key}'] || []
  ctx.services.worker.register({
    start: async ({ signal, fail }) => {
      events.push('start')
      global['${key}.fail'] = fail
      signal.addEventListener('abort', () => events.push('abort'))
    },
    stop: async () => { events.push('stop') }
  })
}`

const writePlugin = (dir, name, manifest, source) => {
  const pluginDir = path.join(dir, name)
  fs.mkdirSync(pluginDir, { recursive: true })
  fs.writeFileSync(path.join(pluginDir, 'manifest.json'), JSON.stringify({ name, ...manifest }))
  fs.writeFileSync(path.join(pluginDir, 'index.js'), source)
  return pluginDir
}

const makeCore = (overrides = {}) => {
  const dataRoot = tmpDir('worker-data-')
  const notes = []
  return {
    notes,
    dataRoot,
    pluginDirs: [],
    pluginConfig: {},
    express,
    aiProvider: { generate: async () => ({ success: true, content: 'ok' }) },
    incidents: { report: async () => {}, resolve: async () => {} },
    notifications: { notify: async (item) => { notes.push(item); return item } },
    features: createFeatureRegistry({ file: path.join(dataRoot, 'config', 'features.json'), dataDir: dataRoot, log: () => {} }),
    workerBackoff: { baseMs: 10, maxMs: 10, maxRestarts: 1 },
    ...overrides
  }
}

// The status file is written in the background: poll until the plugin's entry has the expected state.
// Status writes are queued, so an earlier write in the same state (say, a first crash) can still be on disk:
// wait for the entry that matches every expected field.
const savedStatus = async (core, name, state, expected = {}) => {
  const file = path.join(core.dataRoot, 'plugin-workers', 'status.json')
  const matches = (entry) => entry?.state === state && Object.entries(expected).every(([k, v]) => entry[k] === v)
  for (let i = 0; i < 100; i++) {
    const entry = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')).workers[name] : null
    if (matches(entry)) return entry
    await wait(10)
  }
  assert.fail(`${name} never saved as ${state} ${JSON.stringify(expected)}`)
}

test('worker is a capability; ctx.services.worker exists only when declared', () => {
  assert.ok(CAPABILITIES.includes('worker'))
  assert.ok(require('../../scripts/doctor').CAPABILITIES.includes('worker'))
  const core = makeCore()
  const ctx = (manifest) => buildPluginContext({ manifest, pluginName: 'void-plugin-demo', mountPath: '/demo', core })
  assert.equal(ctx({}).services.worker, undefined)
  const worker = ctx({ capabilities: ['worker'] }).services.worker
  assert.equal(typeof worker.register, 'function')
  assert.equal(worker.status().state, 'stopped')
  assert.throws(() => worker.register({ start: () => {} }), /start and stop/)
})

test('a registered worker starts after load, shows its status, and stops on unload', async (t) => {
  quiet(t)
  const key = `worker-${Date.now()}-a`
  const pluginsDir = tmpDir('plugins-')
  writePlugin(pluginsDir, 'void-plugin-bot', { capabilities: ['worker'] }, WORKER_SOURCE(key))
  const core = makeCore({ pluginDirs: [pluginsDir] })
  await loadPlugins(express(), core)
  await wait()
  assert.deepEqual(global[key], ['start'])

  const entry = toPublicPlugin(getLoadedPlugins().find(p => p.name === 'void-plugin-bot'))
  assert.equal(entry.worker.state, 'running')
  await savedStatus(core, 'void-plugin-bot', 'running')

  await unloadPlugin('void-plugin-bot', core)
  assert.deepEqual(global[key], ['start', 'abort', 'stop'])
  assert.equal((await savedStatus(core, 'void-plugin-bot', 'stopped')).state, 'stopped')
})

test('a disabled plugin never starts its worker; the feature toggle starts and stops workers', async (t) => {
  quiet(t)
  const key = `worker-${Date.now()}-b`
  const offKey = `${key}-off`
  const pluginsDir = tmpDir('plugins-')
  writePlugin(pluginsDir, 'void-plugin-bot', { capabilities: ['worker'] }, WORKER_SOURCE(key))
  writePlugin(pluginsDir, 'void-plugin-off', { capabilities: ['worker'] }, WORKER_SOURCE(offKey))
  const core = makeCore({ pluginDirs: [pluginsDir], pluginConfig: { 'void-plugin-off': { enabled: false } } })
  await core.features.set('plugin-workers', false)

  await loadPlugins(express(), core)
  await wait()
  assert.deepEqual(global[key], [], 'feature off: not started')
  assert.equal(global[offKey], undefined, 'plugin disabled: not loaded')
  assert.equal(toPublicPlugin(getLoadedPlugins()[0]).worker.state, 'stopped')

  await core.features.set('plugin-workers', true)
  await wait()
  assert.deepEqual(global[key], ['start'])

  await core.features.set('plugin-workers', false)
  await wait()
  assert.deepEqual(global[key], ['start', 'abort', 'stop'])
  await stopWorkers()
})

test('a crash is restarted with backoff, reported to the owner, and bounded', async (t) => {
  quiet(t)
  const key = `worker-${Date.now()}-c`
  const pluginsDir = tmpDir('plugins-')
  writePlugin(pluginsDir, 'void-plugin-bot', { capabilities: ['worker'] }, WORKER_SOURCE(key))
  const core = makeCore({ pluginDirs: [pluginsDir] })
  await loadPlugins(express(), core)
  await wait()

  global[`${key}.fail`](Object.assign(new Error('token xyz rejected'), { code: 'AUTH' }))
  await wait(60)
  assert.deepEqual(global[key], ['start', 'abort', 'stop', 'start'])
  const status = toPublicPlugin(getLoadedPlugins()[0]).worker
  assert.equal(status.state, 'running')
  assert.equal(status.lastErrorCode, 'AUTH')
  assert.equal(status.restarts, 1)

  global[`${key}.fail`](new Error('again'))
  await wait(60)
  const after = toPublicPlugin(getLoadedPlugins()[0]).worker
  assert.equal(after.state, 'crashed')
  assert.equal(after.gaveUp, true)
  assert.equal((await savedStatus(core, 'void-plugin-bot', 'crashed', { gaveUp: true })).lastErrorCode, 'error')

  assert.equal(core.notes.length, 2)
  assert.equal(core.notes[0].source, 'plugin:void-plugin-bot')
  assert.equal(core.notes[0].priority, 'high')
  assert.equal(core.notes[0].dedupKey, 'void-plugin-bot:worker-crash')
  assert.match(core.notes[0].body, /AUTH/)
  assert.doesNotMatch(JSON.stringify(core.notes), /token xyz/, 'error messages never reach the notification')
  assert.match(core.notes[1].body, /gave up/i)
  await stopWorkers()
})

test('stopWorkers stops every running worker (shutdown path)', async (t) => {
  quiet(t)
  const key = `worker-${Date.now()}-d`
  const pluginsDir = tmpDir('plugins-')
  writePlugin(pluginsDir, 'void-plugin-bot', { capabilities: ['worker'] }, WORKER_SOURCE(key))
  const core = makeCore({ pluginDirs: [pluginsDir] })
  await loadPlugins(express(), core)
  await wait()
  await stopWorkers()
  assert.deepEqual(global[key], ['start', 'abort', 'stop'])
  assert.equal(toPublicPlugin(getLoadedPlugins()[0]).worker.state, 'stopped')
})

test('reloading plugins stops the previous workers first', async (t) => {
  quiet(t)
  const key = `worker-${Date.now()}-e`
  const pluginsDir = tmpDir('plugins-')
  writePlugin(pluginsDir, 'void-plugin-bot', { capabilities: ['worker'] }, WORKER_SOURCE(key))
  const core = makeCore({ pluginDirs: [pluginsDir] })
  await loadPlugins(express(), core)
  await wait()
  await loadPlugins(express(), { ...core, pluginDirs: [] })
  assert.deepEqual(global[key], ['start', 'abort', 'stop'])
})

test('a plugin whose init fails after registering a worker never starts it', async (t) => {
  quiet(t)
  const key = `worker-${Date.now()}-f`
  const pluginsDir = tmpDir('plugins-')
  writePlugin(pluginsDir, 'void-plugin-bad', { capabilities: ['worker'] },
    `${WORKER_SOURCE(key)}\nconst init = module.exports\nmodule.exports = (app, ctx) => { init(app, ctx); throw new Error('nope') }`)
  const core = makeCore({ pluginDirs: [pluginsDir] })
  await loadPlugins(express(), core)
  await wait()
  assert.deepEqual(global[key], [])
})
