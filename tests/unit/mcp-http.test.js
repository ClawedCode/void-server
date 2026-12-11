// End to end over HTTP through the real owner gate: settings (owner only), the MCP key, and
// initialize -> tools/list -> tools/call on /api/mcp against fake memory services.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')

const dataDir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-http-')), 'data')
process.env.VOID_DATA_DIR = dataDir

const express = require('express')
const { loadOrCreateKey, getKey } = require('../../server/services/owner-key-service')
const ownerPassword = require('../../server/services/owner-password-service')
const { ownerGate } = require('../../server/middleware/owner-gate')
const { createMcpRoutes } = require('../../server/routes/mcp')
const audit = require('../../server/services/audit-log')

loadOrCreateKey(dataDir)
ownerPassword.init(dataDir, { scryptParams: { N: 1024, r: 8, p: 1 } })

const SECRET_QUERY = 'the combination to the vault'
const memoryCalls = []
const memory = {
  search: async (query, limit) => { memoryCalls.push(['search', query, limit]); return [{ id: 'mem_7', content: { text: 'a cat in the void' }, source: 'manual', embedding: [1, 2] }] },
  get: async (id) => (id === 'mem_7' ? { id: 'mem_7', content: { text: 'a cat in the void' } } : null),
  related: async () => [],
  recall: async (context, limit) => { memoryCalls.push(['recall', context, limit]); return [] },
  add: async (data) => { memoryCalls.push(['add', data]); return { id: 'mem_8', content: { text: data.content }, source: 'mcp' } },
  categories: () => ['void']
}

let base = null
let server = null
test.before(async () => {
  const app = express()
  app.use(express.json())
  app.use(ownerGate)
  app.use('/api/mcp', createMcpRoutes({ memory, port: 4401, version: '0.0.0-test' }))
  app.get('/api/memories', (req, res) => res.json({ reached: true }))
  server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  base = `http://127.0.0.1:${server.address().port}`
})
test.after(() => new Promise(resolve => server.close(resolve)))

const send = async (method, route, { token, body, headers = {} } = {}) => {
  const res = await fetch(`${base}${route}`, {
    method,
    headers: {
      ...(body !== undefined && { 'content-type': 'application/json' }),
      ...(token && { authorization: `Bearer ${token}` }),
      ...headers
    },
    body: body === undefined ? undefined : JSON.stringify(body)
  })
  const text = await res.text()
  return { status: res.status, body: text ? JSON.parse(text) : null, headers: res.headers }
}
const owner = (method, route, body) => send(method, route, { token: getKey(), body })
let rpcId = 0
const rpc = (key, method, params, headers) =>
  send('POST', '/api/mcp', { token: key, body: { jsonrpc: '2.0', id: ++rpcId, method, ...(params && { params }) }, headers })

let mcpKey = null

test('MCP is off by default and settings need the owner', async () => {
  assert.equal((await rpc(undefined, 'initialize', {})).status, 403)
  assert.equal((await send('GET', '/api/mcp/config')).status, 401)
  const { status, body } = await owner('GET', '/api/mcp/config')
  assert.equal(status, 200)
  assert.equal(body.enabled, false)
  assert.equal(body.allowWrite, false)
  assert.equal(body.hasKey, false)
  assert.equal(body.http.url, 'http://127.0.0.1:4401/api/mcp')
  assert.ok(body.stdio.args[0].endsWith(path.join('scripts', 'mcp-stdio.js')))
  assert.equal(body.stdio.env.VOID_DATA_DIR, dataDir)
  assert.equal(body.key, undefined)
})

test('enabling creates the key and shows it once', async () => {
  assert.equal((await send('PUT', '/api/mcp/config', { body: { enabled: true } })).status, 401)
  const enabled = await owner('PUT', '/api/mcp/config', { enabled: true })
  assert.equal(enabled.status, 200)
  assert.equal(enabled.body.enabled, true)
  assert.match(enabled.body.key, /^[0-9a-f]{64}$/)
  mcpKey = enabled.body.key
  const again = await owner('GET', '/api/mcp/config')
  assert.equal(again.body.hasKey, true)
  assert.equal(again.body.key, undefined)
  assert.equal((await owner('PUT', '/api/mcp/config', { enabled: true })).body.key, undefined)
})

test('the endpoint takes the MCP key, not the owner key, and the MCP key opens nothing else', async () => {
  assert.equal((await rpc(undefined, 'ping')).status, 401)
  assert.equal((await rpc(getKey(), 'ping')).status, 401)
  assert.equal((await rpc('0'.repeat(64), 'ping')).status, 401)
  assert.equal((await rpc(mcpKey, 'ping', undefined, { 'x-forwarded-for': '198.51.100.4' })).status, 403)
  assert.equal((await send('GET', '/api/mcp/config', { token: mcpKey })).status, 401)
  assert.equal((await send('GET', '/api/memories', { token: mcpKey })).status, 401)
  assert.equal((await send('GET', '/api/mcp/', { token: getKey() })).status, 401)
})

test('initialize, tools/list and tools/call over Streamable HTTP', async () => {
  const init = await rpc(mcpKey, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } })
  assert.equal(init.status, 200)
  assert.match(init.headers.get('content-type'), /application\/json/)
  assert.equal(init.body.result.protocolVersion, '2025-06-18')
  assert.equal(init.body.result.serverInfo.version, '0.0.0-test')

  const note = await send('POST', '/api/mcp', { token: mcpKey, body: { jsonrpc: '2.0', method: 'notifications/initialized' } })
  assert.equal(note.status, 202)
  assert.equal(note.body, null)

  const headers = { 'mcp-protocol-version': '2025-06-18' }
  const list = await rpc(mcpKey, 'tools/list', undefined, headers)
  assert.deepEqual(list.body.result.tools.map(t => t.name), ['memory_search', 'memory_get', 'memory_related', 'memory_recall'])

  const call = await rpc(mcpKey, 'tools/call', { name: 'memory_search', arguments: { query: SECRET_QUERY, limit: 5 } }, headers)
  assert.equal(call.status, 200)
  assert.equal(call.body.result.isError, false)
  const payload = JSON.parse(call.body.result.content[0].text)
  assert.equal(payload.memories[0].id, 'mem_7')
  assert.equal(payload.memories[0].embedding, undefined)
  assert.deepEqual(memoryCalls.at(-1), ['search', SECRET_QUERY, 5])

  assert.equal((await rpc(mcpKey, 'tools/list', undefined, { 'mcp-protocol-version': '1999-01-01' })).status, 400)
})

test('memory_add needs the write grant', async () => {
  const refused = await rpc(mcpKey, 'tools/call', { name: 'memory_add', arguments: { content: 'note' } })
  assert.equal(refused.body.result.isError, true)
  assert.ok(!memoryCalls.some(([name]) => name === 'add'))

  const granted = await owner('PUT', '/api/mcp/config', { allowWrite: true })
  assert.equal(granted.body.allowWrite, true)
  const names = (await rpc(mcpKey, 'tools/list')).body.result.tools.map(t => t.name)
  assert.ok(names.includes('memory_add'))
  const added = await rpc(mcpKey, 'tools/call', { name: 'memory_add', arguments: { content: 'note' } })
  assert.equal(added.body.result.isError, false)
  assert.deepEqual(memoryCalls.at(-1), ['add', { content: 'note', category: undefined, importance: undefined }])
  await owner('PUT', '/api/mcp/config', { allowWrite: false })
})

test('GET and DELETE on the endpoint answer 405 (no SSE stream, no sessions)', async () => {
  const get = await send('GET', '/api/mcp', { token: mcpKey })
  assert.equal(get.status, 405)
  assert.equal(get.headers.get('allow'), 'POST')
  assert.equal((await send('DELETE', '/api/mcp', { token: mcpKey })).status, 405)
})

test('rotation returns a new key once and retires the old one', async () => {
  assert.equal((await send('POST', '/api/mcp/key/rotate', { token: mcpKey })).status, 401)
  const rotated = await owner('POST', '/api/mcp/key/rotate')
  assert.equal(rotated.status, 200)
  assert.match(rotated.body.key, /^[0-9a-f]{64}$/)
  assert.notEqual(rotated.body.key, mcpKey)
  assert.equal((await rpc(mcpKey, 'ping')).status, 401)
  assert.equal((await rpc(rotated.body.key, 'ping')).status, 200)
  mcpKey = rotated.body.key
})

test('disabling refuses the endpoint again', async () => {
  await owner('PUT', '/api/mcp/config', { enabled: false })
  assert.equal((await rpc(mcpKey, 'ping')).status, 403)
})

test('tool calls and settings changes are audited without query text or keys', async () => {
  await new Promise(resolve => setTimeout(resolve, 50))
  const { events } = await audit.list({ limit: 50 })
  const actions = events.map(e => e.action)
  assert.ok(actions.includes('mcp.tool.call'))
  assert.ok(actions.includes('config.mcp'))
  assert.ok(actions.includes('mcp.key.rotate'))
  const search = events.find(e => e.action === 'mcp.tool.call' && e.target === 'memory_search')
  assert.deepEqual(search.actor, { type: 'mcp', label: 'MCP client (http)' })
  assert.deepEqual(search.detail, { transport: 'http', status: 'ok', results: 1 })
  const raw = fs.readdirSync(path.join(dataDir, 'audit')).map(f => fs.readFileSync(path.join(dataDir, 'audit', f), 'utf8')).join('')
  assert.ok(!raw.includes('vault'))
  assert.ok(!raw.includes(mcpKey))
})
