// /api/features (list, set and clear overrides; audited) and the feature gate that answers a turned-off
// feature's API routes with 404. Temp data dirs, a temp audit log, no live services.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const express = require('express')
const { errorHandler } = require('../../server/middleware/error-handler')
const { loadOrCreateKey, getKey } = require('../../server/services/owner-key-service')
const { createFeatureRegistry } = require('../../server/services/feature-registry')
const { createAuditLog } = require('../../server/services/audit-log')
const { createFeatureRoutes } = require('../../server/routes/features')
const { createFeatureGate } = require('../../server/middleware/feature-gate')
const { ownerGate } = require('../../server/middleware/owner-gate')

loadOrCreateKey(fs.mkdtempSync(path.join(os.tmpdir(), 'feature-routes-key-')))

const FEATURES = [
  { id: 'vault', label: 'Vault', description: 'Keys', defaultEnabled: true, routes: ['/wallet/api'], dataPaths: ['vault'] },
  { id: 'net', label: 'Net', description: 'Peers', defaultEnabled: true, routes: ['/api/net'], dataPaths: [], requiredInBootstrap: true },
  { id: 'pins', label: 'Pins', description: 'Files', defaultEnabled: true, routes: ['/api/pins', '/api/net/pins'], dataPaths: [] }
]

const startApp = async (t, { bootstrap = false } = {}) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'feature-routes-'))
  t.mock.method(console, 'log', () => {})
  const registry = createFeatureRegistry({ file: path.join(dir, 'config', 'features.json'), dataDir: dir, features: FEATURES, bootstrap, log: () => {} })
  const audit = createAuditLog({ dir: path.join(dir, 'audit') })
  const app = express()
  app.use(express.json())
  app.use(ownerGate)
  app.use(createFeatureGate(registry))
  app.use('/api/features', createFeatureRoutes({ registry, audit }))
  // stand-ins for feature routes
  app.get('/wallet/api/wallets', (req, res) => res.json({ success: true, wallets: [] }))
  app.get('/api/net/peers', (req, res) => res.json({ success: true, peers: [] }))
  app.get('/api/net/pins/list', (req, res) => res.json({ success: true, pins: [] }))
  app.get('/api/chat', (req, res) => res.json({ success: true }))
  app.use(errorHandler)
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  // One hook, in this order. A PUT's audit write is still in flight when a test ends, and removing the
  // directory under it fails (ENOTEMPTY); a throwing after hook skips the hooks registered after it, so
  // the server must be closed first or it keeps the test process alive.
  t.after(async () => {
    await new Promise(resolve => { server.closeAllConnections(); server.close(resolve) })
    await audit.flush()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  const { port } = server.address()
  const call = async (method, route, body, { owner = true } = {}) => {
    const res = await fetch(`http://127.0.0.1:${port}${route}`, {
      method,
      headers: {
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(owner ? { authorization: `Bearer ${getKey()}` } : {})
      },
      body: body === undefined ? undefined : JSON.stringify(body)
    })
    return { status: res.status, body: await res.json() }
  }
  // record() is fire-and-forget at call sites; wait for the queued writes
  const auditEvents = async () => {
    await audit.flush()
    return (await audit.list({ limit: 50 })).events.reverse()
  }
  return { call, registry, dir, auditEvents }
}

test('the features API needs the owner', async (t) => {
  const { call, registry } = await startApp(t)
  assert.equal((await call('GET', '/api/features', undefined, { owner: false })).status, 401)
  assert.equal((await call('PUT', '/api/features/vault', { enabled: false }, { owner: false })).status, 401)
  assert.equal(registry.isEnabled('vault'), true)
})

test('GET /api/features lists every feature with its state and where it came from', async (t) => {
  const { call } = await startApp(t)
  const res = await call('GET', '/api/features')
  assert.equal(res.status, 200)
  assert.equal(res.body.success, true)
  assert.deepEqual(res.body.features.map(f => [f.id, f.label, f.description, f.enabled, f.source]), [
    ['vault', 'Vault', 'Keys', true, 'default'],
    ['net', 'Net', 'Peers', true, 'default'],
    ['pins', 'Pins', 'Files', true, 'default']
  ])
  for (const f of res.body.features) {
    assert.equal(typeof f.hasData, 'boolean')
    assert.equal(typeof f.locked, 'boolean')
  }
})

test('PUT sets and clears an override, and each change is audited', async (t) => {
  const { call, auditEvents } = await startApp(t)
  let res = await call('PUT', '/api/features/vault', { enabled: false })
  assert.equal(res.status, 200)
  assert.equal(res.body.feature.enabled, false)
  assert.equal(res.body.feature.source, 'override')

  res = await call('PUT', '/api/features/vault', { enabled: true })
  assert.equal(res.body.feature.enabled, true)
  assert.equal(res.body.feature.source, 'override')

  res = await call('PUT', '/api/features/vault', { enabled: null })
  assert.equal(res.status, 200)
  assert.equal(res.body.feature.source, 'default')

  const events = await auditEvents()
  assert.deepEqual(events.map(e => [e.action, e.target]), [
    ['feature.disable', 'vault'], ['feature.enable', 'vault'], ['feature.reset', 'vault']
  ])
  assert.deepEqual(events[0].detail, { enabled: false, previous: true, source: 'override' })
  assert.deepEqual(events[2].detail, { enabled: true, previous: true, source: 'default' })
  assert.equal(events[0].actor.type, 'owner-key')
})

test('PUT validates the id and body; locked features answer 409 and nothing is audited', async (t) => {
  const { call, auditEvents } = await startApp(t, { bootstrap: true })
  assert.equal((await call('PUT', '/api/features/nope', { enabled: false })).status, 404)
  assert.equal((await call('PUT', '/api/features/vault', { enabled: 'no' })).status, 400)
  assert.equal((await call('PUT', '/api/features/vault', {})).status, 400)
  const locked = await call('PUT', '/api/features/net', { enabled: false })
  assert.equal(locked.status, 409)
  assert.equal(locked.body.success, false)
  assert.match(locked.body.error, /bootstrap/)
  assert.deepEqual(await auditEvents(), [])
})

test('a turned-off feature answers its API routes with 404 Feature disabled; others are untouched', async (t) => {
  const { call } = await startApp(t)
  assert.equal((await call('GET', '/wallet/api/wallets')).status, 200)
  await call('PUT', '/api/features/vault', { enabled: false })

  const blocked = await call('GET', '/wallet/api/wallets')
  assert.equal(blocked.status, 404)
  assert.deepEqual(blocked.body, { success: false, error: 'Feature disabled', feature: 'vault' })
  assert.equal((await call('GET', '/WALLET/API/wallets')).status, 404, 'case variants are gated too')
  assert.equal((await call('GET', '/api/chat')).status, 200)
  assert.equal((await call('GET', '/api/net/peers')).status, 200)

  await call('PUT', '/api/features/vault', { enabled: null })
  assert.equal((await call('GET', '/wallet/api/wallets')).status, 200, 'back on without a restart')
})

test('a path that needs two features is blocked when either is off', async (t) => {
  const { call } = await startApp(t)
  await call('PUT', '/api/features/pins', { enabled: false })
  assert.equal((await call('GET', '/api/net/peers')).status, 200)
  const res = await call('GET', '/api/net/pins/list')
  assert.equal(res.status, 404)
  assert.equal(res.body.feature, 'pins')
})

test('the owner check runs first: an unauthenticated caller gets 401, not a hint about features', async (t) => {
  const { call } = await startApp(t)
  await call('PUT', '/api/features/vault', { enabled: false })
  assert.equal((await call('GET', '/wallet/api/wallets', undefined, { owner: false })).status, 401)
})
