// server/services/api-catalog.js: the route graph of a synthetic app wired with the real gates (owner
// gate, requireOwner, federation auth, the MCP endpoint), body limits from middleware/body-parser.js and
// plugin manifests, header-comment summaries, and the OpenAPI 3.1 document built from it.
const test = require('node:test')
const assert = require('node:assert/strict')
const express = require('express')
const { ownerGate } = require('../../server/middleware/owner-gate')
const { requireOwner } = require('../../server/middleware/require-owner')
const { requireFederationAuth, requireFederationRole } = require('../../server/middleware/federation-auth')
const { FEDERATION_MAX_MEMORY_IMPORT_SIZE } = require('../../server/middleware/body-parser')
const { createApiCatalog, formatLimit } = require('../../server/services/api-catalog')

const noop = (req, res) => res.end()

const buildApp = () => {
  const app = express()
  app.use(ownerGate)
  app.get('/health', noop)
  app.post('/hooks/reload', requireOwner, noop)

  const owner = express.Router()
  owner.get('/status', noop)
  owner.post('/rotate', noop)
  app.use('/api/owner', owner)

  const federation = express.Router()
  federation.use(requireFederationAuth({ allowPaths: new Set(['/manifest']) }))
  federation.get('/manifest', noop)
  federation.get('/peers', noop)
  federation.post('/peers', requireFederationRole('admin'), noop)
  federation.post('/memories/import', requireFederationRole('peer'), noop)
  app.use('/api/federation', federation)

  const mcp = express.Router()
  mcp.post('/', noop)
  mcp.get('/config', noop)
  app.use('/api/mcp', mcp)

  app.get('/api/version', noop)
  app.post('/api/version/update', noop)
  app.get('/api/things/:thingId', noop)
  app.delete('/api/things/:thingId?', noop)
  app.put('/api/dashboard/layout', noop)
  app.post('/api/ipfs/pin/file', noop)
  app.post('/api/demo/jobs', noop)
  app.get('/api/demo/jobs/:id', noop)
  app.get('/api/renders/turn-:n(\\d+).png', noop)
  app.get('/api/prompts/:kind(templates|variables)/:id', noop)
  app.get(/^\/api\/re(gex)?$/, noop)
  app.route('/api/any').all(noop) // route.all: one ALL entry (app.all registers every method)
  app.get('/api/things/:thingId', noop) // shadowed duplicate: listed once
  app.get('*', noop) // the client's catch-all is not an API route
  return app
}

const catalog = createApiCatalog({
  getPlugins: () => [{ name: 'void-plugin-demo', mountPath: '/demo', bodyLimit: '4mb' }],
  docs: [
    { method: 'GET', path: '/api/things/:id', summary: 'one thing' },
    { method: 'GET', path: '/api/demo/jobs/:id', summary: 'core doc must not label a plugin route' }
  ],
  info: { title: 'test-server', version: '9.9.9' }
})

const byKey = (routes) => Object.fromEntries(routes.map(r => [`${r.method} ${r.path}`, r]))

test('auth comes from the gates each route passes', () => {
  const r = byKey(catalog.routes(buildApp()))
  assert.equal(r['GET /health'].auth, 'public')
  assert.equal(r['POST /hooks/reload'].auth, 'owner')
  assert.equal(r['GET /api/owner/status'].auth, 'public')
  assert.equal(r['POST /api/owner/rotate'].auth, 'owner')
  assert.equal(r['GET /api/federation/manifest'].auth, 'public')
  assert.equal(r['GET /api/federation/peers'].auth, 'federation')
  assert.equal(r['POST /api/federation/peers'].auth, 'federation-admin')
  assert.equal(r['POST /api/federation/memories/import'].auth, 'federation-peer')
  assert.equal(r['POST /api/mcp'].auth, 'mcp-key')
  assert.equal(r['GET /api/mcp/config'].auth, 'owner')
  assert.equal(r['GET /api/version'].auth, 'public')
  assert.equal(r['POST /api/version/update'].auth, 'owner')
  assert.equal(r['GET /api/things/:thingId'].auth, 'owner')
})

test('source is the plugin whose mount path holds the route, else core', () => {
  const r = byKey(catalog.routes(buildApp()))
  assert.equal(r['POST /api/demo/jobs'].source, 'void-plugin-demo')
  assert.equal(r['GET /api/things/:thingId'].source, 'core')
})

test('body limits follow middleware/body-parser.js and plugin manifests', () => {
  const r = byKey(catalog.routes(buildApp()))
  assert.equal(r['GET /api/things/:thingId'].bodyLimit, '100kb')
  assert.equal(r['PUT /api/dashboard/layout'].bodyLimit, '16kb')
  assert.equal(r['POST /api/ipfs/pin/file'].bodyLimit, 'route')
  assert.equal(r['POST /api/demo/jobs'].bodyLimit, '4mb')
  assert.equal(r['POST /api/federation/memories/import'].bodyLimit, formatLimit(FEDERATION_MAX_MEMORY_IMPORT_SIZE))
  assert.equal(formatLimit(10 * 1024 * 1024), '10mb')
  assert.equal(formatLimit(1536), '1.5kb')
  assert.equal(formatLimit('512kb'), '512kb')
})

test('summaries come from header docs, for core routes only', () => {
  const r = byKey(catalog.routes(buildApp()))
  assert.equal(r['GET /api/things/:thingId'].summary, 'one thing')
  assert.equal(r['GET /api/demo/jobs/:id'].summary, null)
  assert.equal(r['GET /api/version'].summary, null)
})

test('the catch-all is left out and a shadowed duplicate is listed once', () => {
  const routes = catalog.routes(buildApp())
  assert.ok(!routes.some(r => r.path.includes('*')))
  assert.equal(routes.filter(r => r.method === 'GET' && r.path === '/api/things/:thingId').length, 1)
  assert.ok(routes.some(r => r.method === 'ALL' && r.path === '/api/any'))
})

test('routes are sorted by path, then method', () => {
  const routes = catalog.routes(buildApp())
  for (let i = 1; i < routes.length; i++) {
    const [a, b] = [routes[i - 1], routes[i]]
    assert.ok(a.path < b.path || (a.path === b.path && a.method <= b.method), `${a.method} ${a.path} before ${b.method} ${b.path}`)
  }
})

test('OpenAPI 3.1 document: paths, path params, security, no invented schemas', () => {
  const doc = catalog.openapi(buildApp())
  assert.equal(doc.openapi, '3.1.0')
  assert.deepEqual(doc.info, { title: 'test-server', version: '9.9.9' })
  assert.deepEqual(doc.components.securitySchemes.ownerKey.type, 'http')
  assert.deepEqual(doc.components.securitySchemes.ownerKey.scheme, 'bearer')

  const thing = doc.paths['/api/things/{thingId}']
  assert.deepEqual(thing.get.parameters, [{ name: 'thingId', in: 'path', required: true, schema: { type: 'string' } }])
  assert.equal(thing.get.summary, 'one thing')
  assert.deepEqual(thing.get.security, [{ ownerKey: [] }])
  assert.deepEqual(thing.get.tags, ['core'])
  // An optional param becomes two paths
  assert.ok(doc.paths['/api/things'].delete)
  assert.ok(thing.delete)

  assert.deepEqual(doc.paths['/api/version'].get.security, [])
  assert.deepEqual(doc.paths['/api/mcp'].post.security, [{ mcpKey: [] }])
  assert.equal(doc.paths['/api/demo/jobs'].post['x-body-limit'], '4mb')
  assert.equal(doc.paths['/api/demo/jobs/{id}'].get.summary, undefined)

  // Params inside a segment and params with a pattern are templated too
  assert.deepEqual(doc.paths['/api/renders/turn-{n}.png'].get.parameters.map(p => p.name), ['n'])
  assert.deepEqual(doc.paths['/api/prompts/{kind}/{id}'].get.parameters.map(p => p.name), ['kind', 'id'])

  // Regex paths and ALL routes cannot be written as OpenAPI paths
  assert.ok(!Object.keys(doc.paths).some(p => p.includes('re(gex)') || p === '/api/any'))
  for (const ops of Object.values(doc.paths)) {
    for (const op of Object.values(ops)) {
      assert.equal(op.requestBody, undefined)
      assert.equal(op.responses, undefined)
    }
  }
})
