// GET /api/memories/search runs the hybrid search and returns each memory's provenance.
// Pin unreachable endpoints before any service loads, so a direct `node --test` run can't reach a real database.
process.env.NEO4J_URI = 'bolt://127.0.0.1:9'
process.env.OLLAMA_URL = 'http://127.0.0.1:9'
const os = require('os')
const fs = require('fs')
const path = require('path')
if (!process.env.VOID_DATA_DIR) process.env.VOID_DATA_DIR = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mem-search-api-')), 'data')

const test = require('node:test')
const assert = require('node:assert/strict')
const express = require('express')
const { errorHandler } = require('../../server/middleware/error-handler')

const memoryService = require('../../server/services/memory-service')

const prov = { sources: ['fulltext'], vectorRank: null, vectorScore: null, textRank: 1, textScore: 2.5, fusedScore: 1 / 61 }

test('searchMemoriesWithProvenance formats hits and reports the search mode', async () => {
  const calls = []
  const search = {
    search: async (text, opts) => {
      calls.push({ text, opts })
      return {
        results: [{ memory: { properties: { id: 'm1', content: 'void cats', embedding: null } }, provenance: prov }],
        mode: 'fulltext-only', notes: ['embedding-unavailable'], k: 60,
        weights: { vector: 1, text: 1, graph: 0.5 }, graph: { hops: 1, seeds: 1, neighbours: 0 }
      }
    }
  }
  const out = await memoryService.searchMemoriesWithProvenance('cats', { limit: 7 }, { db: { isAvailable: async () => true }, search })
  // The owner's search keeps withdrawn imported memories (shown with their mark)
  assert.deepEqual(calls, [{ text: 'cats', opts: { limit: 7, scopes: ['shared'], withdrawn: true } }])
  assert.equal(out.memories[0].id, 'm1')
  assert.equal(out.memories[0].content.text, 'void cats')
  assert.deepEqual(out.memories[0].provenance, prov)
  assert.deepEqual(out.search, {
    mode: 'fulltext-only', notes: ['embedding-unavailable'], k: 60,
    weights: { vector: 1, text: 1, graph: 0.5 }, graph: { hops: 1, seeds: 1, neighbours: 0 }
  })
})

test('without Neo4j the search answers 503', async () => {
  await assert.rejects(
    memoryService.searchMemoriesWithProvenance('cats', {}, { db: { isAvailable: async () => false }, search: null }),
    err => err.status === 503
  )
})

test('searchMemories (used by the MCP memory tools) returns the hybrid results as a plain list', async () => {
  const results = [{ memory: { properties: { id: 'm1', content: 'void' } }, provenance: prov }]
  const search = { search: async (text, opts) => ({ results: results.slice(0, opts.limit), mode: 'hybrid', notes: [], k: 60 }) }
  const memories = await memoryService.searchMemories('void', { limit: 3 }, { db: { isAvailable: async () => true }, search })
  assert.deepEqual(memories.map(m => [m.id, m.provenance]), [['m1', prov]])
})

// ---------- the route, with the memory service stubbed ----------

const servicePath = require.resolve('../../server/services/memory-service')
const routesPath = require.resolve('../../server/routes/memories')

const startApp = async (t, stub) => {
  const saved = require.cache[servicePath]
  // Anything the route touches beyond the stub is a test bug: fail loudly instead of reaching a real service.
  const strict = new Proxy(stub, { get: (target, key) => (key in target ? target[key] : () => { throw new Error(`unstubbed memory-service.${String(key)}`) }) })
  require.cache[servicePath] = { id: servicePath, filename: servicePath, loaded: true, exports: strict }
  delete require.cache[routesPath]
  const router = require(routesPath)
  require.cache[servicePath] = saved
  delete require.cache[routesPath]

  const app = express()
  app.use(express.json())
  app.use('/api/memories', router)
  app.use(errorHandler)
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  t.after(() => new Promise(resolve => server.close(resolve)))
  const base = `http://127.0.0.1:${server.address().port}/api/memories`
  return async (route) => {
    const res = await fetch(base + route, { signal: AbortSignal.timeout(5000) })
    return { status: res.status, body: await res.json() }
  }
}

test('GET /search returns memories with provenance and the search mode', async (t) => {
  const seen = []
  const get = await startApp(t, {
    searchMemoriesWithProvenance: async (q, opts) => {
      seen.push({ q, opts })
      return { memories: [{ id: 'm1', provenance: prov }], search: { mode: 'hybrid', notes: [], k: 60 } }
    }
  })
  const res = await get('/search?q=void%20cats&limit=5')
  assert.equal(res.status, 200)
  assert.equal(res.body.count, 1)
  assert.deepEqual(res.body.memories[0].provenance, prov)
  assert.deepEqual(res.body.search, { mode: 'hybrid', notes: [], k: 60 })
  assert.deepEqual(seen, [{ q: 'void cats', opts: { limit: 5, scopes: ['shared'] } }])
})

test('GET /search validates q and limit', async (t) => {
  const get = await startApp(t, { searchMemoriesWithProvenance: async () => assert.fail('should not search') })
  assert.equal((await get('/search')).status, 400)
  assert.match((await get('/search')).body.error, /required/)
  assert.equal((await get('/search?q=%20%20')).status, 400)
  assert.equal((await get('/search?q=x&limit=0')).status, 400)
  assert.equal((await get('/search?q=x&limit=abc')).status, 400)
  assert.equal((await get('/search?q=x&limit=1000')).status, 400)
  assert.deepEqual((await get('/search?q=x&limit=1.5')).body, { success: false, error: 'limit must be an integer from 1 to 100' })
  assert.equal((await get(`/search?q=${'a'.repeat(2001)}`)).status, 400)
})
