// client/src/lib/apiExplorer.js: filtering the route graph (GET /api/system/routes) by source, method,
// auth and a search over path and summary, the filter options, and the curl examples, which name the
// owner key only as the $VOID_OWNER_KEY placeholder.
const test = require('node:test')
const assert = require('node:assert/strict')

const load = () => import('../../client/src/lib/apiExplorer.js')

const ROUTES = [
  { method: 'GET', path: '/api/jobs', source: 'core', auth: 'owner', bodyLimit: '100kb', summary: "every job's status in one call" },
  { method: 'POST', path: '/api/jobs/:id/run', source: 'core', auth: 'owner', bodyLimit: '100kb', summary: 'start the job now' },
  { method: 'GET', path: '/api/version', source: 'core', auth: 'public', bodyLimit: '100kb', summary: null },
  { method: 'POST', path: '/api/mcp', source: 'core', auth: 'mcp-key', bodyLimit: '100kb', summary: null },
  { method: 'DELETE', path: '/api/mud/games/:gameId', source: 'void-plugin-mud', auth: 'owner', bodyLimit: '4mb', summary: null },
  { method: 'GET', path: '/api/mud/turn-:n(\\d+).png', source: 'void-plugin-mud', auth: 'owner', bodyLimit: '4mb', summary: null },
  { method: 'GET', path: '/api/x/^\\/re$/', source: 'core', auth: 'owner', bodyLimit: '100kb', summary: null }
]

test('filterRoutes: every filter narrows, "" means any', async () => {
  const { filterRoutes } = await load()
  const paths = (f) => filterRoutes(ROUTES, { query: '', source: '', method: '', auth: '', ...f }).map(r => `${r.method} ${r.path}`)
  assert.equal(paths({}).length, ROUTES.length)
  assert.deepEqual(paths({ source: 'void-plugin-mud', method: 'DELETE' }), ['DELETE /api/mud/games/:gameId'])
  assert.deepEqual(paths({ auth: 'public' }), ['GET /api/version'])
  assert.deepEqual(paths({ query: 'START THE' }), ['POST /api/jobs/:id/run'])
  assert.deepEqual(paths({ query: 'jobs', method: 'GET' }), ['GET /api/jobs'])
  assert.deepEqual(paths({ query: 'nothing matches this' }), [])
})

test('filterOptions lists each value once, sorted', async () => {
  const { filterOptions } = await load()
  assert.deepEqual(filterOptions(ROUTES, 'source'), ['core', 'void-plugin-mud'])
  assert.deepEqual(filterOptions(ROUTES, 'method'), ['DELETE', 'GET', 'POST'])
  assert.deepEqual(filterOptions(ROUTES, 'auth'), ['mcp-key', 'owner', 'public'])
})

test('curlFor: owner routes send the placeholder key, params become <name>', async () => {
  const { curlFor, OWNER_KEY_VAR } = await load()
  assert.equal(OWNER_KEY_VAR, '$VOID_OWNER_KEY')
  assert.equal(curlFor(ROUTES[0], 'http://localhost:4401'),
    'curl -s "http://localhost:4401/api/jobs" -H "Authorization: Bearer $VOID_OWNER_KEY"')
  assert.equal(curlFor(ROUTES[1], 'http://localhost:4401'),
    'curl -s -X POST "http://localhost:4401/api/jobs/<id>/run" -H "Authorization: Bearer $VOID_OWNER_KEY" -H "Content-Type: application/json" -d \'{}\'')
  assert.equal(curlFor(ROUTES[4], 'http://h'), 'curl -s -X DELETE "http://h/api/mud/games/<gameId>" -H "Authorization: Bearer $VOID_OWNER_KEY"')
  assert.equal(curlFor(ROUTES[5], 'http://h'), 'curl -s "http://h/api/mud/turn-<n>.png" -H "Authorization: Bearer $VOID_OWNER_KEY"')
})

test('curlFor: public routes send no key, the MCP endpoint its own placeholder, regex paths none', async () => {
  const { curlFor } = await load()
  assert.equal(curlFor(ROUTES[2], 'http://h'), 'curl -s "http://h/api/version"')
  assert.match(curlFor(ROUTES[3], 'http://h'), /Bearer \$VOID_MCP_KEY/)
  assert.equal(curlFor(ROUTES[6], 'http://h'), null)
})
