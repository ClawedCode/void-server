// Core notices: the coreNotice helper and each core producer wired to it (backup and snapshot failures,
// federation peers awaiting trust, plugin updates, client rebuilds and newly opened incidents).
// Every producer runs against fakes: Neo4j, the peer store, npm and the notification store.
process.env.NEO4J_URI = 'bolt://127.0.0.1:9'

const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')
const { EventEmitter } = require('events')
const childProcess = require('child_process')

// npm is never run: version-service takes spawn at require time, so the fake goes in first.
let spawnCalls = []
let spawnExit = 0
childProcess.spawn = (command, args) => {
  spawnCalls.push([command, ...args])
  const child = new EventEmitter()
  child.stdout = new EventEmitter()
  child.stderr = new EventEmitter()
  setImmediate(() => {
    if (spawnExit !== 0) child.stderr.emit('data', Buffer.from('vite: build exploded'))
    child.emit('close', spawnExit)
  })
  return child
}

// The federation service copies peers to Neo4j through peer-service; a fake stands in for it.
const peerServicePath = require.resolve('../../server/services/federation/peer-service')
const mirrored = []
require.cache[peerServicePath] = {
  id: peerServicePath,
  filename: peerServicePath,
  loaded: true,
  exports: { getPeerService: () => ({ mirror: async (federation, serverId) => { mirrored.push(serverId); return true } }) }
}

const { coreNotice, setNoticeStore, NOTICES } = require('../../server/services/core-notices')
const { createNotificationStore, isInAppLink } = require('../../server/services/notifications')
const BackupService = require('../../server/services/backup-service')
const { Neo4jService } = require('../../server/services/neo4j-service')
const { FederationService } = require('../../server/services/federation/federation-service')
const versionService = require('../../server/services/version-service')
const { createIncidentStore } = require('../../server/services/incident-service')
const { makeDataDir } = require('./helpers/snapshot-fixture')
const { tmpDir } = require('./helpers/tmp-dir')

const tmp = (prefix) => tmpDir(prefix)

// A recording store: what each producer asked for, in order.
const recorder = () => {
  const calls = []
  return { calls, notify: async (input) => { calls.push(input); return input } }
}

// coreNotice is fire-and-forget; let its promise chain run.
const settle = () => new Promise(resolve => setImmediate(resolve))

const useRecorder = (t) => {
  const rec = recorder()
  const previous = setNoticeStore(rec)
  t.after(() => setNoticeStore(previous))
  return rec
}

const quiet = (t) => {
  for (const method of ['log', 'warn', 'error']) t.mock.method(console, method, () => {})
}

test('every core notice builds a valid notification with a core source and an in-app link', async (t) => {
  const samples = {
    'backup-failed': { error: 'Neo4j is not available' },
    'snapshot-failed': { error: 'disk full', scheduled: true },
    'peer-trust': { serverId: 'void-1234abcd', endpoint: 'https://peer.example', trustLevel: 'unknown' },
    'peer-key-change': { serverId: 'void-1234abcd', endpoint: 'relay://void-1234abcd', accepted: false },
    'peer-id-mismatch': { serverId: 'void-1234abcd', stored: false },
    'plugin-update': { name: 'void-plugin-demo', currentVersion: '1.0.0', latestVersion: '1.1.0' },
    'rebuild-done': {},
    'rebuild-failed': { error: 'vite exploded' },
    'incident-opened': { id: 'inc_0123456789ab', source: 'backup', errorClass: 'Error', message: 'disk full' }
  }
  assert.deepEqual(Object.keys(NOTICES).sort(), Object.keys(samples).sort())
  const store = createNotificationStore({ file: path.join(tmp('core-notices-'), 'n.json'), emit: () => {}, log: () => {} })
  const previous = setNoticeStore(store)
  t.after(() => setNoticeStore(previous))
  for (const [kind, details] of Object.entries(samples)) {
    const item = await coreNotice(kind, details)
    assert.ok(item, kind)
    assert.match(item.source, /^core:/, kind)
    assert.ok(item.link === null || isInAppLink(item.link), kind)
  }
  const { items } = await store.list({ limit: 50 })
  const byKind = (title) => items.find(i => i.title.includes(title))
  assert.equal(byKind('Neo4j backup failed').priority, 'high')
  assert.equal(byKind('Scheduled backup failed').link, '/settings/jobs')
  assert.equal(byKind('awaiting trust').priority, 'normal')
  assert.equal(byKind('awaiting trust').link, '/federation?tab=network')
  assert.equal(byKind('Plugin update').priority, 'low')
  assert.equal(byKind('rebuild finished').priority, 'low')
  assert.equal(byKind('rebuild failed').priority, 'high')
  assert.equal(byKind('Incident opened').priority, 'high')
  assert.equal(byKind('Incident opened').link, '/logs?tab=incidents')
})

test('coreNotice never rejects: unknown kinds and store failures are logged', async (t) => {
  const lines = []
  t.mock.method(console, 'log', (line) => lines.push(line))
  const previous = setNoticeStore({ notify: async () => { throw new Error('disk gone') } })
  t.after(() => setNoticeStore(previous))
  assert.equal(await coreNotice('backup-failed', { error: 'x' }), null)
  assert.equal(await coreNotice('no-such-kind', {}), null)
  assert.match(lines.join('\n'), /disk gone/)
  assert.match(lines.join('\n'), /no-such-kind/)
})

test('a plugin update is announced once per version', async (t) => {
  const rec = useRecorder(t)
  const update = { name: 'void-plugin-once', currentVersion: '1.0.0', latestVersion: '2.0.0' }
  await coreNotice('plugin-update', update)
  await coreNotice('plugin-update', update)
  await coreNotice('plugin-update', { ...update, latestVersion: '2.1.0' })
  assert.deepEqual(rec.calls.map(c => c.body), ['void-plugin-once 1.0.0 → 2.0.0', 'void-plugin-once 1.0.0 → 2.1.0'])
  assert.equal(rec.calls[0].dedupKey, 'plugin-update:void-plugin-once')
})

test('the plugin update check route notifies for plugins with an update', async (t) => {
  const rec = useRecorder(t)
  const express = require('express')
  const { createPluginRoutes } = require('../../server/routes/plugins')
  const updates = [
    { name: 'void-plugin-new', hasUpdate: true, currentVersion: '1.0.0', latestVersion: '1.2.0' },
    { name: 'void-plugin-current', hasUpdate: false, currentVersion: '2.0.0', latestVersion: '2.0.0' }
  ]
  const app = express()
  app.use('/api/plugins', createPluginRoutes({ pluginManager: { checkAllPluginUpdates: async () => updates }, versionService: {}, scheduler: null }))
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve) }))
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/plugins/updates`)
  assert.deepEqual(await res.json(), { success: true, hasUpdates: true, plugins: updates })
  await settle()
  assert.equal(rec.calls.length, 1)
  assert.equal(rec.calls[0].dedupKey, 'plugin-update:void-plugin-new')
})

// ---- backup and snapshot ----

const fakeScheduler = () => ({
  get: () => null,
  register: (def) => ({ id: def.id, enabled: def.enabled, nextRun: null }),
  unregister: () => true
})

const makeBackup = async (t) => {
  quiet(t)
  const { dataDir } = makeDataDir()
  const service = new BackupService({ dataDir, scheduler: fakeScheduler() })
  await service.initialize()
  t.mock.method(Neo4jService.prototype, 'isAvailable', async () => false)
  return service
}

test('a failed Neo4j backup notifies (high, linked to the backups view)', async (t) => {
  const rec = useRecorder(t)
  const service = await makeBackup(t)
  const result = await service.runBackup()
  assert.equal(result.success, false)
  await settle()
  assert.equal(rec.calls.length, 1)
  assert.equal(rec.calls[0].priority, 'high')
  assert.equal(rec.calls[0].source, 'core:backup')
  assert.equal(rec.calls[0].link, '/memories/maintenance')
  assert.match(rec.calls[0].body, /Neo4j is not available/)
})

test('a snapshot with Neo4j down succeeds and does not notify; a failed snapshot does', async (t) => {
  const rec = useRecorder(t)
  const service = await makeBackup(t)
  const ok = await service.runSnapshot()
  assert.equal(ok.success, true)
  await settle()
  assert.deepEqual(rec.calls, [], 'the skipped Neo4j export inside a snapshot is not a failure')

  service.snapshotSteps = async () => { throw new Error('No space left on device') }
  assert.equal((await service.runSnapshot()).success, false)
  assert.equal((await service.runSnapshot({ reason: 'scheduled', fromJob: true })).success, false)
  await settle()
  assert.equal(rec.calls.length, 2)
  assert.deepEqual(rec.calls.map(c => [c.priority, c.link]), [['high', '/memories/maintenance'], ['high', '/settings/jobs']])
  assert.match(rec.calls[0].body, /No space left on device/)
})

test('a snapshot refused as busy does not notify', async (t) => {
  const rec = useRecorder(t)
  const service = await makeBackup(t)
  service.isRunning = true
  assert.equal((await service.runSnapshot()).busy, true)
  await settle()
  assert.deepEqual(rec.calls, [])
})

// ---- federation ----

test('a new federation peer that is not yet trusted (and not a built-in node) notifies once (normal, linked to Federation)', async (t) => {
  quiet(t)
  const rec = useRecorder(t)
  const service = new FederationService()
  service.savePeers = () => {}
  const manifest = { serverId: 'void-1234abcd', publicKey: 'pk', version: '0.18.0', capabilities: [] }
  service.addPeer(manifest, 'https://peer.example:4420')
  service.addPeer(manifest, 'https://peer.example:4420') // known peer: an update, no notice
  // Trust and protection come from local bootstrap config (the third argument), never from a manifest
  service.addPeer({ ...manifest, serverId: 'void-trusted1' }, 'https://trusted.example', { trustLevel: 'trusted' })
  service.addPeer({ ...manifest, serverId: 'void-builtin1' }, 'https://bootstrap.example', { isProtected: true }) // built-in node
  await settle()
  assert.equal(rec.calls.length, 1)
  assert.equal(rec.calls[0].priority, 'normal')
  assert.equal(rec.calls[0].link, '/federation?tab=network')
  assert.equal(rec.calls[0].source, 'core:federation')
  assert.match(rec.calls[0].body, /void-1234abcd/)
  assert.ok(mirrored.includes('void-1234abcd'), 'the peer store fake was used')
})

// ---- client rebuild ----

test('a finished client rebuild notifies low; a failed one notifies high and still rejects', async (t) => {
  quiet(t)
  const rec = useRecorder(t)
  spawnCalls = []
  spawnExit = 0
  await versionService.rebuildClient()
  assert.deepEqual(spawnCalls, [['npm', 'run', 'build']])
  spawnExit = 1
  await assert.rejects(versionService.rebuildClient(), /build exploded/)
  await settle()
  assert.deepEqual(rec.calls.map(c => [c.title, c.priority]), [['Client rebuild finished', 'low'], ['Client rebuild failed', 'high']])
  assert.match(rec.calls[1].body, /build exploded/)
})

// ---- incidents ----

test('a newly opened incident notifies (high, linked to Logs > Incidents); repeats do not', async (t) => {
  const rec = useRecorder(t)
  const store = createIncidentStore({ file: path.join(tmp('incident-notice-'), 'incidents.json'), notify: () => {}, log: () => {} })
  const { incident } = await store.report('backup', new Error('disk full'))
  await store.report('backup', new Error('disk full'))
  await settle()
  assert.equal(rec.calls.length, 1)
  assert.equal(rec.calls[0].priority, 'high')
  assert.equal(rec.calls[0].link, '/logs?tab=incidents')
  assert.equal(rec.calls[0].dedupKey, `incident:${incident.id}`)
  assert.match(rec.calls[0].body, /disk full/)
})
