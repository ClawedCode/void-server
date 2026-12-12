// GET /api/system/exposure and the Tailscale HTTPS routes: owner-only, errors keep their status,
// enable/disable are audited.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')

const dataDir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'exposure-routes-')), 'data')
process.env.VOID_DATA_DIR = dataDir

require('../../server/lib/async-routes') // async handler rejections reach the router's error handler, as in server/index.js
const express = require('express')
const { loadOrCreateKey, getKey } = require('../../server/services/owner-key-service')
const { isPublicRoute } = require('../../server/middleware/owner-gate')
const { createSystemRoutes } = require('../../server/routes/system')
const { HttpError } = require('../../server/lib/http-error')
const audit = require('../../server/services/audit-log')

loadOrCreateKey(dataDir)
test.after(() => fs.rmSync(path.dirname(dataDir), { recursive: true, force: true }))

const ON = { state: 'on', url: 'https://void-box.tail1234.ts.net', hostname: 'void-box.tail1234.ts.net', port: 4455, changed: true }
const OFF = { state: 'off', url: null, hostname: 'void-box.tail1234.ts.net', port: 4455, changed: true }

const startApp = async (t, tailscale) => {
  const exposure = { report: async () => ({ bind: { address: '0.0.0.0', port: 4455, allInterfaces: true }, warnings: [] }) }
  const health = { check: async () => ({}), dismiss: async () => ({}), restore: async () => ({}) }
  const app = express()
  app.use(express.json())
  app.use('/api/system', createSystemRoutes({ health, exposure, tailscale }))
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  t.after(() => new Promise(resolve => server.close(resolve)))
  const { port } = server.address()
  return async (method, route, { owner = true } = {}) => {
    const res = await fetch(`http://127.0.0.1:${port}/api/system${route}`, {
      method,
      headers: owner ? { authorization: `Bearer ${getKey()}` } : {}
    })
    return { status: res.status, body: await res.json() }
  }
}

const tailscaleStub = (overrides = {}) => ({
  status: async () => OFF,
  enable: async () => ON,
  disable: async () => OFF,
  ...overrides
})

test('the new routes are not public', () => {
  assert.equal(isPublicRoute('GET', '/api/system/exposure'), false)
  assert.equal(isPublicRoute('GET', '/api/system/tailscale'), false)
  assert.equal(isPublicRoute('POST', '/api/system/tailscale/serve'), false)
  assert.equal(isPublicRoute('DELETE', '/api/system/tailscale/serve'), false)
})

test('every route needs the owner', async (t) => {
  const call = await startApp(t, tailscaleStub())
  for (const [method, route] of [['GET', '/exposure'], ['GET', '/tailscale'], ['POST', '/tailscale/serve'], ['DELETE', '/tailscale/serve']]) {
    assert.equal((await call(method, route, { owner: false })).status, 401, `${method} ${route}`)
  }
})

test('GET /exposure and GET /tailscale return the reports', async (t) => {
  const call = await startApp(t, tailscaleStub())
  const exposure = await call('GET', '/exposure')
  assert.equal(exposure.status, 200)
  assert.equal(exposure.body.success, true)
  assert.equal(exposure.body.bind.port, 4455)
  const ts = await call('GET', '/tailscale')
  assert.equal(ts.status, 200)
  assert.equal(ts.body.status.state, 'off')
})

test('POST and DELETE /tailscale/serve switch HTTPS and are audited', async (t) => {
  const call = await startApp(t, tailscaleStub())
  const on = await call('POST', '/tailscale/serve')
  assert.equal(on.status, 200)
  assert.equal(on.body.status.url, 'https://void-box.tail1234.ts.net')
  const off = await call('DELETE', '/tailscale/serve')
  assert.equal(off.status, 200)
  assert.equal(off.body.status.state, 'off')

  await audit.flush()
  const events = (await audit.list({ action: 'tailscale.' })).events
  assert.deepEqual(events.map(e => [e.action, e.target, e.detail.port, e.detail.changed, e.actor.type]), [
    ['tailscale.serve.disable', 'void-box.tail1234.ts.net', 4455, true, 'owner-key'],
    ['tailscale.serve.enable', 'void-box.tail1234.ts.net', 4455, true, 'owner-key']
  ])
})

test('refusals and failures keep their status and message, and are audited as failures', async (t) => {
  const call = await startApp(t, tailscaleStub({
    enable: async () => { throw new HttpError(409, 'HTTPS certificates are not enabled for this tailnet') },
    disable: async () => { throw new HttpError(504, 'tailscale serve did not finish within 20 s') }
  }))
  const refused = await call('POST', '/tailscale/serve')
  assert.equal(refused.status, 409)
  assert.equal(refused.body.success, false)
  assert.match(refused.body.error, /HTTPS certificates/)
  const timedOut = await call('DELETE', '/tailscale/serve')
  assert.equal(timedOut.status, 504)

  await audit.flush()
  const [latest, before] = (await audit.list({ action: 'tailscale.' })).events
  assert.deepEqual([latest.action, latest.detail.success], ['tailscale.serve.disable', false])
  assert.deepEqual([before.action, before.detail.success], ['tailscale.serve.enable', false])
})

test('an unexpected error is a 500 without internals', async (t) => {
  const call = await startApp(t, tailscaleStub({ status: async () => { throw new Error('/secret/path exploded') } }))
  const res = await call('GET', '/tailscale')
  assert.equal(res.status, 500)
  assert.doesNotMatch(res.body.error, /secret/)
})
