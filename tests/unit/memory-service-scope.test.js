// Scopes in the memory service and chat recall: formatted memories carry their scope, writes validate it,
// the graph write never drops an existing scope, and every recall source (hybrid search, memories about a
// user, same category, recent important, file backup) returns shared plus the active scopes only.
process.env.NEO4J_URI = 'bolt://127.0.0.1:9'
process.env.OLLAMA_URL = 'http://127.0.0.1:9'
const os = require('os')
const fs = require('fs')
const path = require('path')
// Own data dir: this file writes a memories.json backup that other test files must not see
process.env.VOID_DATA_DIR = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mem-scope-')), 'data')

const test = require('node:test')
const assert = require('node:assert/strict')

const memoryService = require('../../server/services/memory-service')
const queryService = require('../../server/services/memory-query-service')
const { Neo4jService, getNeo4jService } = require('../../server/services/neo4j-service')
const { getEmbeddingService } = require('../../server/services/embedding-service')
const { dataPath } = require('../../server/utils/data-dir')
const { fakeEmbed, fakeOllamaFetch } = require('./helpers/fake-embedder')

// Replace methods on a shared service for one test; anything not replaced must not be reached.
const patch = (t, target, overrides) => {
  const saved = Object.fromEntries(Object.keys(overrides).map(k => [k, Object.getOwnPropertyDescriptor(target, k)]))
  Object.assign(target, overrides)
  t.after(() => {
    for (const [k, d] of Object.entries(saved)) {
      if (d) Object.defineProperty(target, k, d)
      else delete target[k]
    }
  })
}

test('formatted memories report their scope, shared when the node has none', () => {
  const { formatMemoryFromNeo4j } = memoryService
  assert.equal(formatMemoryFromNeo4j({ properties: { id: 'a', content: 'x' } }).scope, 'shared')
  assert.equal(formatMemoryFromNeo4j({ properties: { id: 'b', content: 'x', scope: 'space:work' } }).scope, 'space:work')
})

test('the graph write sets the scope and never replaces an existing one with a missing value', async () => {
  const db = new Neo4jService()
  const writes = []
  db.write = async (cypher, params) => { writes.push({ cypher, params }); return [{ m: {} }] }
  await db.upsertMemory({ id: 'a', content: { text: 'x' }, scope: 'space:work' })
  await db.upsertMemory({ id: 'b', content: { text: 'y' } })
  assert.match(writes[0].cypher, /m\.scope = coalesce\(\$scope, m\.scope, 'shared'\)/)
  assert.equal(writes[0].params.scope, 'space:work')
  assert.equal(writes[1].params.scope, null)
})

test('createMemory rejects a bad scope before touching the graph or the embedding model', async (t) => {
  patch(t, getNeo4jService(), { isAvailable: async () => { throw new Error('graph reached') }, read: async () => { throw new Error('graph reached') } })
  patch(t, getEmbeddingService(), { generateEmbedding: async () => { throw new Error('embedding reached') } })
  await assert.rejects(memoryService.createMemory({ content: { text: 'x' }, scope: 'space:' }), (err) => err.status === 400)
})

test('createMemory stores the given scope, shared by default, with the content embedding', async (t) => {
  const saved = []
  patch(t, getNeo4jService(), {
    isAvailable: async () => true,
    read: async () => [{ count: 4 }],
    upsertMemory: async (m) => { saved.push(m) }
  })
  // The real embedding service, with its HTTP calls answered by the deterministic fake
  patch(t, getEmbeddingService(), { fetch: fakeOllamaFetch(), available: null })
  const scoped = await memoryService.createMemory({ content: { text: 'void cats' }, scope: 'space:work' })
  const plain = await memoryService.createMemory({ content: { text: 'quiet sofa' } })
  assert.equal(scoped.scope, 'space:work')
  assert.equal(plain.scope, 'shared')
  assert.deepEqual(saved.map(m => m.scope), ['space:work', 'shared'])
  assert.deepEqual(saved.map(m => m.embedding), [fakeEmbed('void cats'), fakeEmbed('quiet sofa')])
})

test('updateMemory validates a new scope and keeps the old one when none is given', async (t) => {
  const saved = []
  patch(t, getNeo4jService(), {
    isAvailable: async () => true,
    getMemory: async () => ({ properties: { id: 'a', content: 'x', scope: 'space:work' } }),
    upsertMemory: async (m) => { saved.push(m) }
  })
  await assert.rejects(memoryService.updateMemory('a', { scope: 'nope' }), (err) => err.status === 400)
  const kept = await memoryService.updateMemory('a', { importance: 0.9 })
  assert.equal(kept.memory.scope, 'space:work')
  const moved = await memoryService.updateMemory('a', { scope: 'shared' })
  assert.equal(moved.memory.scope, 'shared')
  assert.deepEqual(saved.map(m => m.scope), ['space:work', 'shared'])
})

test('hybrid search through the service passes the active scopes, shared only by default', async () => {
  const seen = []
  const search = { search: async (text, opts) => { seen.push(opts); return { results: [], mode: 'hybrid', notes: [], k: 60 } } }
  const db = { isAvailable: async () => true }
  await memoryService.searchMemoriesWithProvenance('x', { limit: 3 }, { db, search })
  await memoryService.searchMemoriesWithProvenance('x', { limit: 3, scopes: ['shared', 'person:ana'] }, { db, search })
  assert.deepEqual(seen, [{ limit: 3, scopes: ['shared'] }, { limit: 3, scopes: ['shared', 'person:ana'] }])
})

test('file-backup search (Neo4j down) filters by scope too', async () => {
  const file = dataPath('memories', 'memories.json')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify({ memories: [
    { id: 'a', content: { text: 'void cats' } },
    { id: 'b', content: { text: 'void cats at work' }, scope: 'space:work' },
    { id: 'c', content: { text: 'void cats at home' }, scope: 'space:home' }
  ] }))
  const db = { isAvailable: async () => false }
  const shared = await memoryService.searchMemoriesWithProvenance('void', {}, { db, search: null })
  assert.deepEqual(shared.memories.map(m => m.id), ['a'])
  const work = await memoryService.searchMemoriesWithProvenance('void', { scopes: ['shared', 'space:work'] }, { db, search: null })
  assert.deepEqual(work.memories.map(m => m.id), ['a', 'b'])
})

// ---------- chat recall (memory-query-service) ----------

const SCOPE_PREDICATE = /coalesce\(m\.scope, 'shared'\) IN \$scopes/

const recallDb = () => {
  const calls = []
  const rows = [
    { m: { properties: { id: 'shared-1', content: 'a', importance: 0.9 } } },
    { m: { properties: { id: 'work-1', content: 'b', importance: 0.9, scope: 'space:work' } } },
    { m: { properties: { id: 'home-1', content: 'c', importance: 0.9, scope: 'space:home' } } }
  ]
  return {
    calls,
    isAvailable: async () => true,
    // Behaves like Neo4j: honours the scope predicate when the query has it
    read: async (cypher, params) => {
      calls.push({ cypher, params })
      return SCOPE_PREDICATE.test(cypher) ? rows.filter(r => params.scopes.includes(r.m.properties.scope || 'shared')) : rows
    }
  }
}

test('chat recall filters memories about the user, by category and recent ones by scope', async () => {
  const db = recallDb()
  const search = { search: async (text, opts) => { db.calls.push({ search: opts }); return { results: [], mode: 'hybrid', notes: [], k: 60 } } }
  const { memories } = await queryService.retrieveRelevantMemories(
    { message: 'hello', userHandle: '@ana', category: 'social', limit: 10, scopes: ['shared', 'space:work'] },
    { db, search }
  )
  const cypherCalls = db.calls.filter(c => c.cypher)
  assert.equal(cypherCalls.length, 3, 'user, category and recent sources')
  for (const c of cypherCalls) {
    assert.match(c.cypher, SCOPE_PREDICATE)
    assert.deepEqual(c.params.scopes, ['shared', 'space:work'])
  }
  assert.deepEqual(db.calls.find(c => c.search).search.scopes, ['shared', 'space:work'])
  assert.deepEqual([...new Set(memories.map(m => m.id))].sort(), ['shared-1', 'work-1'])
})

test('chat recall without scopes is shared only', async () => {
  const db = recallDb()
  const search = { search: async (text, opts) => ({ results: [], mode: 'hybrid', notes: [], k: 60, opts }) }
  const { memories } = await queryService.retrieveRelevantMemories({ message: 'hello', limit: 10 }, { db, search })
  assert.deepEqual(memories.map(m => m.id), ['shared-1'])
})

test('chat recall drops a scoped memory even if a query came back unfiltered', async () => {
  const leaky = { isAvailable: async () => true, read: async () => [{ m: { properties: { id: 'home-1', content: 'c', importance: 0.9, scope: 'space:home' } } }] }
  const search = { search: async () => ({ results: [{ memory: { properties: { id: 'home-2', content: 'd', scope: 'space:home' } }, provenance: { fusedScore: 0.01 } }], mode: 'hybrid', notes: [], k: 60 }) }
  const { memories } = await queryService.retrieveRelevantMemories({ message: 'hi', userHandle: 'ana', category: 'x' }, { db: leaky, search })
  assert.deepEqual(memories, [])
})
