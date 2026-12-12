// GET /api/system/health and the dismiss/restore routes, plus the route graph and OpenAPI document:
// owner-only, JSON in and out.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const express = require('express')
const { errorHandler } = require('../../server/middleware/error-handler')
const { loadOrCreateKey, getKey } = require('../../server/services/owner-key-service')
const { isPublicRoute } = require('../../server/middleware/owner-gate')
const { createSystemRoutes } = require('../../server/routes/system')
const { createHealthService } = require('../../server/services/health-service')
const { createApiCatalog } = require('../../server/services/api-catalog')

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'system-routes-'))
loadOrCreateKey(dir)
test.after(() => fs.rmSync(dir, { recursive: true, force: true }))

const catalog = createApiCatalog({ getPlugins: () => [], docs: [], info: { title: 'test', version: '1.0.0' } })

const startApp = async (t, probes) => {
  const health = createHealthService({
    probes,
    timeoutMs: 100,
    dismissedFile: path.join(fs.mkdtempSync(path.join(dir, 'h-')), 'health', 'dismissed.json'),
    getVersion: () => ({ version: '1.0.0', commit: null, shortCommit: null, branch: null }),
    publicRoutes: []
  })
  const app = express()
  app.use(express.json())
  app.use('/api/system', createSystemRoutes({ health, catalog }))
  app.use(errorHandler)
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

const probes = [
  { id: 'ok', label: 'OK', run: async () => ({ status: 'ok', message: 'fine' }) },
  { id: 'ollama', label: 'Ollama', run: async () => ({ status: 'warn', message: 'not running', hint: 'start it' }) }
]

test('/api/system/* is not on the public route list', () => {
  assert.equal(isPublicRoute('GET', '/api/system/health'), false)
  assert.equal(isPublicRoute('POST', '/api/system/health/dismiss/ollama'), false)
  assert.equal(isPublicRoute('GET', '/api/system/routes'), false)
  assert.equal(isPublicRoute('GET', '/api/system/openapi.json'), false)
})

test('every route needs the owner', async (t) => {
  const call = await startApp(t, probes)
  assert.equal((await call('GET', '/health', { owner: false })).status, 401)
  assert.equal((await call('POST', '/health/dismiss/ollama', { owner: false })).status, 401)
  assert.equal((await call('DELETE', '/health/dismiss/ollama', { owner: false })).status, 401)
  assert.equal((await call('GET', '/routes', { owner: false })).status, 401)
  assert.equal((await call('GET', '/openapi.json', { owner: false })).status, 401)
})

test('GET /health returns the aggregate report', async (t) => {
  const call = await startApp(t, probes)
  const res = await call('GET', '/health')
  assert.equal(res.status, 200)
  assert.equal(res.body.success, true)
  assert.equal(res.body.status, 'warn')
  assert.deepEqual(res.body.subsystems.map(s => [s.id, s.status]), [['ok', 'ok'], ['ollama', 'warn']])
  assert.equal(res.body.version.version, '1.0.0')
})

test('POST then DELETE /health/dismiss/:id round-trips', async (t) => {
  const call = await startApp(t, probes)
  await call('GET', '/health')
  const dismissed = await call('POST', '/health/dismiss/ollama')
  assert.equal(dismissed.status, 200)
  assert.equal(dismissed.body.report.status, 'ok')
  assert.equal(dismissed.body.report.subsystems.find(s => s.id === 'ollama').dismissed, true)
  assert.equal((await call('GET', '/health')).body.subsystems.find(s => s.id === 'ollama').dismissed, true)
  const restored = await call('DELETE', '/health/dismiss/ollama')
  assert.equal(restored.status, 200)
  assert.equal(restored.body.report.subsystems.find(s => s.id === 'ollama').dismissed, false)
})

test('dismiss answers 404 for unknown ids and 400 for malformed ones', async (t) => {
  const call = await startApp(t, probes)
  const unknown = await call('POST', '/health/dismiss/nothing')
  assert.equal(unknown.status, 404)
  assert.equal(unknown.body.success, false)
  assert.equal((await call('POST', '/health/dismiss/ok')).status, 404)
  assert.equal((await call('POST', `/health/dismiss/${'x'.repeat(100)}`)).status, 400)
})

test('GET /routes returns the graph of the app the router is mounted in', async (t) => {
  const call = await startApp(t, probes)
  const res = await call('GET', '/routes')
  assert.equal(res.status, 200)
  assert.equal(res.body.success, true)
  const health = res.body.routes.find(r => r.method === 'GET' && r.path === '/api/system/health')
  assert.deepEqual(health, { method: 'GET', path: '/api/system/health', source: 'core', auth: 'owner', bodyLimit: '100kb', summary: null })
  assert.ok(res.body.routes.some(r => r.method === 'GET' && r.path === '/api/system/openapi.json'))
})

test('GET /openapi.json returns an OpenAPI 3.1 document of the same graph', async (t) => {
  const call = await startApp(t, probes)
  const res = await call('GET', '/openapi.json')
  assert.equal(res.status, 200)
  assert.equal(res.body.openapi, '3.1.0')
  assert.deepEqual(res.body.paths['/api/system/health/dismiss/{id}'].post.security, [{ ownerKey: [] }])
})
