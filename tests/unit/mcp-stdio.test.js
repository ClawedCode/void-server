// End to end over stdio: spawn scripts/mcp-stdio.js with a temp VOID_DATA_DIR (memory services faked by a
// preload) and run initialize -> tools/list -> tools/call; it refuses while MCP is disabled.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { spawn } = require('child_process')
const { createMcpStore } = require('../../server/services/mcp/store')
const { tmpDir } = require('./helpers/tmp-dir')

const ROOT = path.join(__dirname, '../..')
const SCRIPT = path.join(ROOT, 'scripts/mcp-stdio.js')
const PRELOAD = path.join(__dirname, 'fixtures/mcp-fake-memory.js')
const SECRET_QUERY = 'where the spare keys are hidden'

const newDataDir = () => path.join(tmpDir('mcp-stdio-'), 'data')

// Spawns the entry; request() sends one message and resolves with the reply carrying its id.
const startClient = (dataDir) => {
  const child = spawn(process.execPath, ['--require', PRELOAD, SCRIPT], {
    cwd: os.tmpdir(),
    // An unreachable Neo4j, in case anything slipped past the fakes
    env: { ...process.env, VOID_DATA_DIR: dataDir, NEO4J_URI: 'bolt://127.0.0.1:1' },
    stdio: ['pipe', 'pipe', 'pipe']
  })
  const lines = []
  const waiting = new Map()
  let stdout = ''
  let stderr = ''
  child.stderr.on('data', chunk => { stderr += chunk })
  child.stdout.on('data', chunk => {
    stdout += chunk
    const parts = stdout.split('\n')
    stdout = parts.pop()
    for (const line of parts) {
      lines.push(line)
      const message = JSON.parse(line) // every stdout line must be a JSON-RPC message
      waiting.get(message.id)?.(message)
    }
  })
  const exited = new Promise(resolve => child.on('close', code => resolve(code)))
  let nextId = 0
  const send = (text) => child.stdin.write(`${text}\n`)
  const request = (method, params) => new Promise(resolve => {
    const id = ++nextId
    waiting.set(id, resolve)
    send(JSON.stringify({ jsonrpc: '2.0', id, method, ...(params && { params }) }))
  })
  const waitFor = (id) => new Promise(resolve => waiting.set(id, resolve))
  const close = async () => { child.stdin.end(); return exited }
  return { child, request, send, waitFor, close, lines, stderr: () => stderr, exited }
}

test('refuses to start while MCP is disabled', async () => {
  const client = startClient(newDataDir())
  const code = await client.exited
  assert.equal(code, 1)
  assert.match(client.stderr(), /disabled/)
  assert.deepEqual(client.lines, [])
})

test('initialize, tools/list and tools/call over stdio, with stdout kept clean', { timeout: 20000 }, async (t) => {
  const dataDir = newDataDir()
  const store = createMcpStore({ dir: path.join(dataDir, 'mcp') })
  await store.updateConfig({ enabled: true })
  const client = startClient(dataDir)
  t.after(() => client.child.kill())

  const init = await client.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } })
  assert.equal(init.result.protocolVersion, '2025-06-18')
  assert.equal(init.result.serverInfo.name, 'void-server')
  client.send(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }))

  const list = await client.request('tools/list')
  assert.deepEqual(list.result.tools.map(tool => tool.name), ['memory_search', 'memory_get', 'memory_related', 'memory_recall', 'memory_timeline'])

  const search = await client.request('tools/call', { name: 'memory_search', arguments: { query: SECRET_QUERY } })
  assert.equal(search.result.isError, false)
  const payload = JSON.parse(search.result.content[0].text)
  assert.equal(payload.memories[0].id, 'mem_1')
  assert.equal(payload.memories[0].embedding, undefined)

  const recall = await client.request('tools/call', { name: 'memory_recall', arguments: { context: 'anything' } })
  assert.equal(JSON.parse(recall.result.content[0].text).memories[0].match, 'keyword')

  const add = await client.request('tools/call', { name: 'memory_add', arguments: { content: 'x' } })
  assert.equal(add.result.isError, true)

  // A line that is not JSON gets a parse error and the session goes on
  client.send('{not json')
  const parseError = await client.waitFor(null)
  assert.equal(parseError.error.code, -32700)

  // Disabled while running: further requests are refused
  await store.updateConfig({ enabled: false })
  const refused = await client.request('tools/list')
  assert.match(refused.error.message, /disabled/)

  assert.equal(await client.close(), 0)
  assert.match(client.stderr(), /fake search ran/)
  assert.equal(client.lines.length, 7)

  const auditDir = path.join(dataDir, 'audit')
  const raw = fs.readdirSync(auditDir).map(f => fs.readFileSync(path.join(auditDir, f), 'utf8')).join('')
  const entries = raw.trim().split('\n').map(line => JSON.parse(line))
  assert.deepEqual(entries.map(e => [e.target, e.detail.status]), [['memory_search', 'ok'], ['memory_recall', 'ok'], ['memory_add', 'refused']])
  assert.deepEqual(entries[0].actor, { type: 'mcp', label: 'MCP client (stdio)' })
  assert.ok(!raw.includes('spare keys'))
})
