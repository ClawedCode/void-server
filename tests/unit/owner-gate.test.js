const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const express = require('express')
const { loadOrCreateKey, getKey } = require('../../server/services/owner-key-service')
const ownerPassword = require('../../server/services/owner-password-service')
const { ownerGate, isPublicRoute, openPluginRoutes, closePluginRoutes, publicRoutes } = require('../../server/middleware/owner-gate')

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'owner-gate-'))
loadOrCreateKey(dir)
ownerPassword.init(dir, { scryptParams: { N: 1024, r: 8, p: 1 } })

let server = null
let base = null
test.before(async () => {
  const app = express()
  app.use(ownerGate)
  // Catch-all stand-ins for real routes: anything that gets past the gate answers 200.
  app.all('*', (req, res) => res.json({ reached: req.path }))
  server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  base = `http://127.0.0.1:${server.address().port}`
})
test.after(() => new Promise(resolve => server.close(resolve)))

const call = (method, route, token) =>
  fetch(`${base}${route}`, { method, headers: token ? { authorization: `Bearer ${token}` } : {} }).then(r => r.status)

test('API and wallet routes need the owner, for reads and writes', async () => {
  for (const [method, route] of [
    ['GET', '/api/memories'],
    ['GET', '/api/chat/abc'],
    ['POST', '/api/plugins/install'],
    ['DELETE', '/api/prompts/x'],
    ['GET', '/wallet/api/wallet/groups'],
    ['GET', '/wallet/api/wallet/abc/seed'],
    ['POST', '/wallet/api/wallet/abc/send'],
    ['GET', '/api/mud/games'],
    ['POST', '/api/version/update'],
    ['GET', '/api']
  ]) {
    assert.equal(await call(method, route), 401, `${method} ${route} without credentials`)
    assert.equal(await call(method, route, 'not-a-key'), 401, `${method} ${route} with a bad token`)
    assert.equal(await call(method, route, getKey()), 200, `${method} ${route} with the owner key`)
  }
})

test('case and trailing-slash variants cannot slip past the gate', async () => {
  for (const route of ['/API/memories', '/Wallet/api/wallet/groups', '/api/Memories/', '/WALLET/API/WALLET/X/SEED', '/wallet/api']) {
    assert.equal(await call('GET', route), 401, route)
  }
})

test('a password session is accepted like the key', async () => {
  const { token } = ownerPassword.createSession('test device')
  assert.equal(await call('GET', '/wallet/api/wallet/groups', token), 200)
  assert.equal(await call('POST', '/api/chat', token), 200)
})

test('public routes stay open', async () => {
  for (const [method, route] of [
    ['GET', '/health'],
    ['GET', '/'],
    ['GET', '/settings'],
    ['GET', '/wallet'],
    ['GET', '/wallet/'],
    ['GET', '/assets/index.js'],
    ['GET', '/api/owner/key'],
    ['POST', '/api/owner/verify'],
    ['POST', '/api/owner/login'],
    ['GET', '/api/owner/status'],
    ['GET', '/api/federation/manifest'],
    ['POST', '/api/federation/message'],
    ['GET', '/api/version'],
    ['GET', '/api/version/']
  ]) {
    assert.equal(await call(method, route), 200, `${method} ${route}`)
  }
})

test('owner routes other than sign-in are not public', async () => {
  for (const [method, route] of [['POST', '/api/owner/rotate'], ['GET', '/api/owner/sessions'], ['PUT', '/api/owner/password']]) {
    assert.equal(isPublicRoute(method, route), false, `${method} ${route}`)
  }
  assert.equal(isPublicRoute('POST', '/api/version'), false)
  assert.equal(isPublicRoute('GET', '/api/version/check'), false)
})

test('an in-tree plugin public route opens only at its exact path and method under the mount path', async (t) => {
  t.after(() => closePluginRoutes('void-plugin-livecode'))
  assert.equal(await call('POST', '/api/livecode/audience/suggestions'), 401, 'closed until the loader opens it')

  const opened = openPluginRoutes('void-plugin-livecode', '/api/stream')
  assert.deepEqual(opened, ['GET /api/stream/audience/status', 'POST /api/stream/audience/suggestions', 'GET /api/stream/obs/state'])
  for (const [method, route] of [
    ['GET', '/api/stream/audience/status'],
    ['POST', '/api/stream/audience/suggestions'],
    ['POST', '/api/STREAM/audience/suggestions/'],
    ['GET', '/api/stream/obs/state']
  ]) {
    assert.equal(await call(method, route), 200, `${method} ${route}`)
  }
  for (const [method, route] of [
    ['GET', '/api/stream/audience/suggestions'],
    ['DELETE', '/api/stream/audience/suggestions'],
    ['POST', '/api/stream/audience/status'],
    ['GET', '/api/stream/audience/suggestions/x'],
    ['GET', '/api/stream/obs/state/x'],
    ['GET', '/api/stream/state'],
    ['GET', '/api/stream/approved'],
    ['POST', '/api/stream/session'],
    ['POST', '/api/livecode/audience/suggestions']
  ]) {
    assert.equal(await call(method, route), 401, `${method} ${route}`)
  }
  assert.ok(publicRoutes().some(([methods, pattern]) => methods.includes('POST') && pattern.test('/api/stream/audience/suggestions')))

  closePluginRoutes('void-plugin-livecode')
  assert.equal(await call('POST', '/api/stream/audience/suggestions'), 401, 'closed again')
})

test('plugins without listed public routes open nothing', () => {
  assert.deepEqual(openPluginRoutes('void-plugin-cards', '/api/cards'), [])
  assert.equal(isPublicRoute('GET', '/api/cards/templates'), false)
})
