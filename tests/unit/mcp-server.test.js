// MCP JSON-RPC core: initialize, tools/list (write grant), tools/call, errors, caps and audit entries.
const test = require('node:test')
const assert = require('node:assert/strict')
const { createMcpServer, SUPPORTED_PROTOCOL_VERSIONS } = require('../../server/services/mcp/server')
const { createMemoryTools } = require('../../server/services/mcp/memory-tools')
const { createToolRegistry } = require('../../server/services/mcp/tool-registry')
const { LIMITS } = require('../../server/services/mcp/limits')

const SECRET_QUERY = 'my private query about the vault'

const setup = ({ allowWrite = false, pluginTools = [] } = {}) => {
  const memoryCalls = []
  const memory = {
    search: async (query, limit) => { memoryCalls.push(['search', query, limit]); return [{ id: 'mem_1', content: { text: 'one' }, source: 'manual' }] },
    get: async () => null,
    related: async () => [],
    recall: async () => { throw new Error(`Neo4j exploded on ${SECRET_QUERY}`) },
    add: async (data) => { memoryCalls.push(['add', data]); return { id: 'mem_2', content: data.content, source: 'mcp' } },
    categories: () => ['void']
  }
  const registry = createToolRegistry()
  for (const def of pluginTools) registry.forPlugin('void-plugin-demo').register(def)
  const audits = []
  const audit = { record: async (req, action, target, detail) => { audits.push({ actor: req.auditActor, action, target, detail }) } }
  const state = { allowWrite }
  const server = createMcpServer({
    tools: () => [...createMemoryTools({ memory }), ...registry.list()],
    allowWrite: () => state.allowWrite,
    audit,
    transport: 'http',
    version: '9.9.9'
  })
  let id = 0
  const request = (method, params) => server.handle({ jsonrpc: '2.0', id: ++id, method, ...(params && { params }) })
  const call = (name, args) => request('tools/call', { name, arguments: args })
  return { server, request, call, memoryCalls, audits, state }
}

test('initialize negotiates the protocol version and advertises tools', async () => {
  const { request } = setup()
  const res = await request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } })
  assert.equal(res.jsonrpc, '2.0')
  assert.equal(res.id, 1)
  assert.equal(res.result.protocolVersion, '2025-06-18')
  assert.deepEqual(res.result.capabilities, { tools: { listChanged: false } })
  assert.equal(res.result.serverInfo.name, 'void-server')
  assert.equal(res.result.serverInfo.version, '9.9.9')
  assert.ok(res.result.instructions.includes('memory_recall'))

  const unknown = await request('initialize', { protocolVersion: '1999-01-01' })
  assert.equal(unknown.result.protocolVersion, SUPPORTED_PROTOCOL_VERSIONS[0])
})

test('notifications and client responses get no reply; ping answers {}', async () => {
  const { server, request } = setup()
  assert.equal(await server.handle({ jsonrpc: '2.0', method: 'notifications/initialized' }), null)
  assert.equal(await server.handle({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 1 } }), null)
  assert.equal(await server.handle({ jsonrpc: '2.0', id: 5, result: {} }), null)
  assert.deepEqual((await request('ping')).result, {})
})

test('malformed messages and unknown methods are JSON-RPC errors', async () => {
  const { server, request } = setup()
  assert.equal((await server.handle('nope')).error.code, -32600)
  assert.equal((await server.handle([{ jsonrpc: '2.0', id: 1, method: 'ping' }])).error.code, -32600)
  assert.equal((await server.handle({ id: 1, method: 'ping' })).error.code, -32600)
  assert.equal((await server.handle({ jsonrpc: '2.0', id: 1, method: 42 })).error.code, -32600)
  const missing = await request('resources/list')
  assert.equal(missing.error.code, -32601)
  const badParams = await request('tools/call', { name: 'memory_search', arguments: 'query' })
  assert.equal(badParams.error.code, -32602)
})

test('tools/list hides memory_add without the write grant and shows it with it', async () => {
  const ctx = setup()
  const names = (await ctx.request('tools/list')).result.tools.map(t => t.name)
  assert.deepEqual(names, ['memory_search', 'memory_get', 'memory_related', 'memory_recall', 'memory_timeline'])
  ctx.state.allowWrite = true
  const tools = (await ctx.request('tools/list')).result.tools
  assert.deepEqual(tools.map(t => t.name), ['memory_search', 'memory_get', 'memory_related', 'memory_recall', 'memory_timeline', 'memory_add'])
  for (const tool of tools) {
    assert.deepEqual(Object.keys(tool).sort(), ['description', 'inputSchema', 'name'])
  }
})

test('memory_add is refused without the write grant and never reaches the memory service', async () => {
  const ctx = setup()
  const res = await ctx.call('memory_add', { content: 'remember this' })
  assert.equal(res.result.isError, true)
  assert.match(res.result.content[0].text, /write access/)
  assert.deepEqual(ctx.memoryCalls, [])
  assert.equal(ctx.audits.at(-1).detail.status, 'refused')

  ctx.state.allowWrite = true
  const ok = await ctx.call('memory_add', { content: 'remember this' })
  assert.equal(ok.result.isError, false)
  assert.deepEqual(ctx.memoryCalls, [['add', { content: 'remember this', category: undefined, importance: undefined }]])
})

test('tools/call returns the result as JSON text', async () => {
  const { call, memoryCalls } = setup()
  const res = await call('memory_search', { query: 'cats', limit: 3 })
  assert.equal(res.result.isError, false)
  assert.equal(res.result.content[0].type, 'text')
  const payload = JSON.parse(res.result.content[0].text)
  assert.equal(payload.count, 1)
  assert.equal(payload.memories[0].id, 'mem_1')
  assert.deepEqual(memoryCalls, [['search', 'cats', 3]])
})

test('unknown tools are a protocol error; bad arguments and failures are tool errors', async () => {
  const { call } = setup()
  assert.equal((await call('memory_nope', {})).error.code, -32602)
  const bad = await call('memory_search', {})
  assert.equal(bad.result.isError, true)
  assert.match(bad.result.content[0].text, /query/)
  const failed = await call('memory_recall', { context: 'anything' })
  assert.equal(failed.result.isError, true)
  assert.match(failed.result.content[0].text, /^Tool failed/)
})

test('audit entries name the tool and result count, never the query text', async () => {
  const ctx = setup()
  await ctx.call('memory_search', { query: SECRET_QUERY })
  await ctx.call('memory_recall', { context: SECRET_QUERY })
  await ctx.call('memory_get', { id: SECRET_QUERY })
  assert.deepEqual(ctx.audits.map(a => [a.action, a.target, a.detail.status, a.detail.results]), [
    ['mcp.tool.call', 'memory_search', 'ok', 1],
    ['mcp.tool.call', 'memory_recall', 'error', 0],
    ['mcp.tool.call', 'memory_get', 'error', 0]
  ])
  assert.deepEqual(ctx.audits[0].actor, { type: 'mcp', label: 'MCP client (http)' })
  assert.equal(ctx.audits[0].detail.transport, 'http')
  assert.ok(!JSON.stringify(ctx.audits).includes('private query'))
})

test('plugin tools are listed, called with their arguments, capped and audited', async () => {
  const pluginTools = [
    { name: 'echo', description: 'Echo the arguments back', handler: async (args) => ({ got: args }) },
    { name: 'flood', description: 'Return far too much text', handler: async () => 'z'.repeat(LIMITS.MAX_RESPONSE_BYTES * 3) },
    { name: 'erase', description: 'A writing tool', write: true, handler: async () => 'erased' }
  ]
  const ctx = setup({ pluginTools })
  const names = (await ctx.request('tools/list')).result.tools.map(t => t.name)
  assert.ok(names.includes('demo_echo') && names.includes('demo_flood'))
  assert.ok(!names.includes('demo_erase'))

  const echoed = await ctx.call('demo_echo', { a: 1 })
  assert.deepEqual(JSON.parse(echoed.result.content[0].text), { got: { a: 1 } })
  const flooded = await ctx.call('demo_flood', {})
  assert.ok(Buffer.byteLength(flooded.result.content[0].text) <= LIMITS.MAX_RESPONSE_BYTES)
  assert.match(flooded.result.content[0].text, /truncated/)
  assert.equal((await ctx.call('demo_erase', {})).result.isError, true)
  assert.deepEqual(ctx.audits.map(a => a.target), ['demo_echo', 'demo_flood', 'demo_erase'])
})
