// Memory responses and the vectors behind them: no /api/memories response carries an embedding, an edit
// round trip (GET a memory, PUT it back) keeps the stored vector, the graph query projects only what the
// graph view shows and is capped, and the maintenance counts are counted in the graph. The real routes and
// memory service run over an in-memory graph patched onto the shared Neo4j service; nothing real is reached.
process.env.NEO4J_URI = 'bolt://127.0.0.1:9'
process.env.OLLAMA_URL = 'http://127.0.0.1:9'
const os = require('os')
const fs = require('fs')
const path = require('path')
if (!process.env.VOID_DATA_DIR) process.env.VOID_DATA_DIR = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mem-embedding-')), 'data')

const test = require('node:test')
const { utcInstant } = require('../../server/lib/neo4j-time')
const assert = require('node:assert/strict')
const express = require('express')
const neo4jDriver = require('neo4j-driver')

const memoryService = require('../../server/services/memory-service')
const { getNeo4jService } = require('../../server/services/neo4j-service')
const { getEmbeddingService } = require('../../server/services/embedding-service')
const { errorHandler } = require('../../server/middleware/error-handler')
const { listen } = require('./helpers/http-server')

const VECTOR = [0.1, 0.2, 0.3, 0.4]
const num = (v) => (v && typeof v.toNumber === 'function' ? v.toNumber() : v)

// Replace methods on a shared service for one test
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

// Stored node properties, as MEMORY_SET writes them
const storedMemory = (id, extra = {}) => ({
  id,
  content: `memory ${id}`,
  context: '',
  impact: '',
  significance: 'normal',
  category: 'void',
  stage: neo4jDriver.int(1),
  importance: 0.5,
  tags: [],
  type: 'observation',
  source: 'manual',
  scope: 'shared',
  relatedUsers: [],
  embedding: VECTOR,
  embeddingModel: 'nomic-embed-text',
  relevance: 0.5,
  interactions: neo4jDriver.int(0),
  views: neo4jDriver.int(0),
  ...extra
})

// An in-memory graph behind the real Neo4jService queries; `vector` is what the embedding model answers
// (null: the model is down).
const fakeGraph = (t, memories, { vector = null } = {}) => {
  const nodes = new Map(memories.map(m => [m.id, m]))
  const node = (props) => ({ properties: props })
  const graph = { nodes, reads: [], writes: [] }
  patch(t, getNeo4jService(), {
    isAvailable: async () => true,
    read: async (cypher, params = {}) => {
      graph.reads.push({ cypher, params })
      if (cypher.includes('RELATES_TO*1..2')) return [...nodes.values()].filter(m => m.id !== params.memoryId).map(m => ({ related: node(m) }))
      if (cypher.includes('{id: $memoryId}')) return nodes.has(params.memoryId) ? [{ m: node(nodes.get(params.memoryId)) }] : []
      if (cypher.includes('AS untagged')) return [{ total: neo4jDriver.int(nodes.size), untagged: neo4jDriver.int(nodes.size), noSource: neo4jDriver.int(nodes.size) }]
      if (cypher.includes('AS total')) return [{ total: neo4jDriver.int(nodes.size) }]
      if (cypher.includes('AS count')) return [{ category: 'void', stage: neo4jDriver.int(1), type: 'observation', count: neo4jDriver.int(nodes.size) }]
      if (/RETURN m\b/.test(cypher)) return [...nodes.values()].map(m => ({ m: node(m) }))
      throw new Error(`unexpected read: ${cypher}`)
    },
    write: async (cypher, params) => {
      graph.writes.push({ cypher, params })
      if (!cypher.includes('MERGE (m:Memory {id: $id})') && !cypher.includes('CREATE (m:Memory {id: $id})')) throw new Error(`unexpected write: ${cypher}`)
      const { id, ...props } = params
      nodes.set(id, { ...nodes.get(id), id, ...props })
      return [{ m: node(nodes.get(id)) }]
    }
  })
  patch(t, getEmbeddingService(), { generateEmbedding: async () => vector, embed: async () => (vector ? { embedding: vector, model: 'nomic-embed-text' } : null) })
  return graph
}

const startApp = async (t) => {
  const routesPath = require.resolve('../../server/routes/memories')
  delete require.cache[routesPath]
  const router = require(routesPath)
  delete require.cache[routesPath]
  const app = express()
  app.use(express.json())
  app.use('/api/memories', router)
  app.use(errorHandler)
  const { url } = await listen(app, t)
  return async (method, route, body) => {
    const res = await fetch(`${url}/api/memories${route}`, {
      method,
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(5000)
    })
    return { status: res.status, body: await res.json() }
  }
}

const assertNoEmbedding = (memories, where) => {
  assert.ok(memories.length > 0, `${where} returned memories`)
  for (const m of memories) assert.equal('embedding' in m, false, `${where}: ${m.id} carries no embedding`)
}

test('an edit round trip keeps the stored vector when the text is unchanged or the model is down', async (t) => {
  const graph = fakeGraph(t, [storedMemory('mem_a')])
  const call = await startApp(t)

  const got = await call('GET', '/mem_a')
  assert.equal(got.status, 200)
  assertNoEmbedding([got.body.memory], 'GET /:id')

  // The client sends the memory back as it got it, with an edited text: the model is down, so the old vector stays
  const { id: _id, ...body } = got.body.memory
  const put = await call('PUT', '/mem_a', { ...body, content: { ...body.content, text: 'edited text' }, tags: ['kept'] })
  assert.equal(put.status, 200)
  assertNoEmbedding([put.body.memory], 'PUT /:id')
  assert.equal(graph.writes.length, 1)
  assert.deepEqual(graph.writes[0].params.embedding, VECTOR, 'the write sets the vector it read')
  assert.deepEqual(graph.nodes.get('mem_a').embedding, VECTOR)
  assert.equal(graph.nodes.get('mem_a').embeddingModel, 'nomic-embed-text', 'the model that made it is kept with it')
  assert.equal(graph.nodes.get('mem_a').content, 'edited text')
  assert.deepEqual(graph.nodes.get('mem_a').tags, ['kept'])

  // A body that names an embedding or its model can neither clear nor replace them
  for (const embedding of [null, [], [9, 9, 9, 9]]) {
    assert.equal((await call('PUT', '/mem_a', { embedding, embeddingModel: 'forged', importance: 0.9 })).status, 200)
    assert.deepEqual(graph.nodes.get('mem_a').embedding, VECTOR, `embedding ${JSON.stringify(embedding)} ignored`)
    assert.equal(graph.nodes.get('mem_a').embeddingModel, 'nomic-embed-text')
  }
})

test('an edit that changes the text while the model is up stores the new vector', async (t) => {
  const fresh = [0.9, 0.8, 0.7, 0.6]
  const graph = fakeGraph(t, [storedMemory('mem_a')], { vector: fresh })
  const result = await memoryService.updateMemory('mem_a', { content: { text: 'new text' } })
  assert.equal(result.success, true)
  assert.deepEqual(graph.nodes.get('mem_a').embedding, fresh)
  assert.equal(graph.nodes.get('mem_a').embeddingModel, 'nomic-embed-text')
  // The service result keeps the vector for callers in the server; only the HTTP layer drops it
  assert.deepEqual(result.memory.embedding, fresh)
})

test('an update left for the batch backfill clears the old vector instead of keeping it under new text', async (t) => {
  const graph = fakeGraph(t, [storedMemory('mem_a')], { vector: [0.9, 0.8, 0.7, 0.6] })
  await memoryService.updateMemory('mem_a', { importance: 0.7 }, { embed: false })
  assert.deepEqual(graph.nodes.get('mem_a').embedding, VECTOR, 'no new text keeps its vector')
  // An inbox correction always sends the text; the same text keeps the vector it has
  await memoryService.updateMemory('mem_a', { content: { text: 'memory mem_a', context: 'more' } }, { embed: false })
  assert.deepEqual(graph.nodes.get('mem_a').embedding, VECTOR, 'unchanged text keeps its vector')
  assert.equal(graph.nodes.get('mem_a').embeddingModel, 'nomic-embed-text')
  await memoryService.updateMemory('mem_a', { content: { text: 'new text' } }, { embed: false })
  assert.equal(graph.nodes.get('mem_a').embedding, null)
  assert.equal(graph.nodes.get('mem_a').embeddingModel, null)
})

test('createMemory records the embedding model, and saves no embedding when the import embeds later', async (t) => {
  const graph = fakeGraph(t, [], { vector: VECTOR })
  const now = await memoryService.createMemory({ content: { text: 'embedded now' } })
  assert.deepEqual(graph.nodes.get(now.id).embedding, VECTOR)
  assert.equal(graph.nodes.get(now.id).embeddingModel, 'nomic-embed-text')
  const later = await memoryService.createMemory({ content: { text: 'embedded later' } }, { embed: false })
  assert.equal(graph.nodes.get(later.id).embedding, null)
  assert.equal(graph.nodes.get(later.id).embeddingModel, null)
})

test('list, filter, get, related, create, update and maintenance responses carry no embedding', async (t) => {
  fakeGraph(t, [storedMemory('mem_a'), storedMemory('mem_b')], { vector: VECTOR })
  const call = await startApp(t)

  assertNoEmbedding((await call('GET', '/')).body.memories, 'GET /')
  assertNoEmbedding((await call('GET', '/filter?category=void')).body.memories, 'GET /filter')
  assertNoEmbedding([(await call('GET', '/mem_a')).body.memory], 'GET /:id')
  assertNoEmbedding((await call('GET', '/mem_a/related')).body.related, 'GET /:id/related')
  const created = await call('POST', '/', { content: { text: 'a new memory' } })
  assert.equal(created.status, 201)
  assertNoEmbedding([created.body.memory], 'POST /')
  assertNoEmbedding([(await call('PUT', '/mem_b', { importance: 0.7 })).body.memory], 'PUT /:id')
  const maintenance = (await call('GET', '/maintenance/all')).body
  assertNoEmbedding(maintenance.untagged, 'maintenance untagged')
  assertNoEmbedding(maintenance.noSource, 'maintenance noSource')
})

test('the search response carries no embedding', async (t) => {
  patch(t, getNeo4jService(), { isAvailable: async () => true })
  const search = { search: async () => ({ results: [{ memory: { properties: storedMemory('mem_a') }, provenance: {} }], mode: 'hybrid', notes: [], k: 60 }) }
  const found = await memoryService.searchMemoriesWithProvenance('x', {}, { search })
  assert.deepEqual(found.memories[0].embedding, VECTOR, 'the service result is unchanged')

  patch(t, memoryService, { searchMemoriesWithProvenance: async () => found })
  const call = await startApp(t)
  assertNoEmbedding((await call('GET', '/search?q=x')).body.memories, 'GET /search')
})

test('maintenance counts are counted in the graph and only a sample of memories is read', async (t) => {
  const graph = fakeGraph(t, [storedMemory('mem_a'), storedMemory('mem_b')])
  const data = await memoryService.getMaintenanceData()
  assert.deepEqual(data.summary, { totalCount: 2, untaggedCount: 2, noSourceCount: 2 })
  assert.equal(data.untagged.length, 2)
  assert.equal(graph.reads.length, 3)
  const [counts, ...samples] = graph.reads.map(r => r.cypher)
  assert.match(counts, /count\(CASE WHEN coalesce\(size\(m\.tags\), 0\) = 0 THEN 1 END\) AS untagged/)
  assert.match(counts, /count\(CASE WHEN coalesce\(m\.source, ''\) IN \['', 'manual'\] THEN 1 END\) AS noSource/)
  assert.doesNotMatch(counts, /RETURN m(?![.\w])/)
  for (const cypher of samples) assert.match(cypher, /LIMIT 50$/)
})

test('the graph query projects only what the graph shows and is capped at the newest memories', async (t) => {
  const reads = []
  const rows = [
    { id: 'mem_c', category: 'void', stage: neo4jDriver.int(2), timestamp: '2026-03-01T00:00:00Z', tags: ['x'], contentPreview: 'third',
      importance: 0.9, source: 'chat', recorded: true, withdrawn: false, merged: neo4jDriver.int(2),
      relationships: [{ type: 'relates_to', target: 'mem_b', user: false }, { type: 'mentions', target: '@ana', user: true }] },
    { id: 'mem_b', category: 'glitch', stage: neo4jDriver.int(1), timestamp: '2026-02-01T00:00:00Z', tags: null, contentPreview: 'second',
      relationships: [{ type: 'relates_to', target: 'mem_a', user: false }, { type: 'mentions', target: '@ana', user: true }] },
    { id: 'mem_a', category: 'void', stage: neo4jDriver.int(1), timestamp: '2026-01-01T00:00:00Z', tags: [], contentPreview: 'first', relationships: [] }
  ]
  patch(t, getNeo4jService(), {
    isAvailable: async () => true,
    read: async (cypher, params) => {
      reads.push({ cypher, params })
      if (cypher.includes('AS total')) return [{ total: neo4jDriver.int(rows.length) }]
      return rows.slice(0, num(params.limit))
    }
  })

  const capped = await memoryService.getGraphData({ limit: 2 })
  const [{ cypher, params }] = reads
  assert.equal(num(params.limit), 3, 'asks for one more than the cap to know whether there are more')
  assert.match(cypher, /WITH m ORDER BY m\.timestamp DESC LIMIT \$limit/)
  assert.match(cypher, /left\(coalesce\(m\.content, ''\), \$previewLength\) AS contentPreview/)
  assert.doesNotMatch(cypher, /RETURN m(?![.\w])|embedding|m\s*\{\s*\.\*/, 'no whole node, no embedding')

  assert.equal(capped.truncated, true)
  assert.equal(capped.total, 3, 'a truncated graph says how many memories there are')
  assert.equal(capped.limit, 2)
  assert.deepEqual(capped.scope, { category: null, from: null, to: null })
  assert.deepEqual(capped.nodes, [
    { id: 'mem_c', type: 'memory', category: 'void', stage: 2, timestamp: '2026-03-01T00:00:00Z', tags: ['x'], importance: 0.9,
      source: 'chat', recorded: true, withdrawn: false, merged: 2, superseded: false, contentPreview: 'third' },
    { id: 'mem_b', type: 'memory', category: 'glitch', stage: 1, timestamp: '2026-02-01T00:00:00Z', tags: [], importance: 0.5,
      source: 'manual', recorded: false, withdrawn: false, merged: 0, superseded: false, contentPreview: 'second' },
    { id: '@ana', type: 'user', username: 'ana' }
  ])
  // mem_b -> mem_a is left out: mem_a is beyond the cap
  assert.deepEqual(capped.edges, [
    { source: 'mem_c', target: 'mem_b', type: 'relates_to' },
    { source: 'mem_c', target: '@ana', type: 'mentions' },
    { source: 'mem_b', target: '@ana', type: 'mentions' }
  ])

  const all = await memoryService.getGraphData({ limit: 3 })
  assert.equal(all.truncated, false)
  assert.equal(all.total, 3)
  assert.equal(all.nodes.filter(n => n.type === 'memory').length, 3)

  // A scope filters before the cap, and its count uses the same filter
  reads.length = 0
  const scope = { category: 'void', from: '2026-01-01', to: '2026-03-01' }
  const scoped = await memoryService.getGraphData({ limit: 1, scope })
  assert.deepEqual(scoped.scope, scope)
  assert.equal(reads.length, 2)
  for (const read of reads) {
    assert.match(read.cypher, /MATCH \(m:Memory\)\s+WHERE coalesce\(m\.category, 'uncategorized'\) = \$scopeCategory AND /)
    assert.ok(read.cypher.includes(`${utcInstant('m')} >= datetime($scopeFrom) AND ${utcInstant('m')} < datetime($scopeTo)`))
    assert.equal(read.params.scopeCategory, 'void')
    assert.equal(read.params.scopeFrom, '2026-01-01')
    assert.equal(read.params.scopeTo, '2026-03-01')
  }
})

test('the graph carries entities, supersession, contradictions, typed relations and revoked links (ADR 0021)', async (t) => {
  const rows = [
    { id: 'new', category: 'void', stage: 1, timestamp: '2026-03-01T00:00:00Z', tags: [], contentPreview: 'coffee', superseded: false,
      relationships: [
        { type: 'supersedes', target: 'old', user: false, revoked: false },
        { type: 'contradicts', target: 'other', user: false, revoked: false },
        { type: 'relates_to', target: 'old', user: false, kind: 'supports', revoked: true },
        { type: 'mentions', target: 'ent_000000000001', user: false, entity: { name: 'Ada', kind: 'person' }, revoked: false }
      ] },
    { id: 'old', category: 'void', stage: 1, timestamp: '2025-03-01T00:00:00Z', tags: [], contentPreview: 'tea', superseded: true,
      relationships: [{ type: 'mentions', target: 'ent_000000000001', user: false, entity: { name: 'Ada', kind: 'person' }, revoked: true }] },
    { id: 'other', category: 'void', stage: 1, timestamp: '2025-01-01T00:00:00Z', tags: [], contentPreview: 'x', superseded: false, relationships: [] }
  ]
  const reads = []
  patch(t, getNeo4jService(), { isAvailable: async () => true, read: async (cypher, params) => { reads.push(cypher); return rows.slice(0, num(params.limit)) } })
  const graph = await memoryService.getGraphData({ limit: 10 })
  assert.match(reads[0], /\[r:RELATES_TO\|MENTIONS\|SUPERSEDES\|CONTRADICTS\]->\(target\)/)
  assert.match(reads[0], /revoked: r\.revokedAt IS NOT NULL/)
  assert.match(reads[0], /MATCH \(n:Memory\)-\[s:SUPERSEDES\]->\(m\) WHERE s\.revokedAt IS NULL AND NOT \(coalesce\(n\.source, ''\) = 'record' AND \(\(n\.recordWithdrawnAt IS NOT NULL AND n\.recordKeptAt IS NULL\) OR \(n\.canonRemovedAt IS NOT NULL/,
    'a withdrawn import does not mark what it supersedes, as in recall')
  assert.equal(graph.entitiesLeftOut, 0)
  assert.deepEqual(graph.nodes.filter(n => n.type === 'entity'), [{ id: 'ent_000000000001', type: 'entity', name: 'Ada', entityKind: 'person' }], 'one node per entity')
  assert.equal(graph.nodes.find(n => n.id === 'old').superseded, true)
  assert.deepEqual(graph.edges, [
    { source: 'new', target: 'old', type: 'supersedes' },
    { source: 'new', target: 'other', type: 'contradicts' },
    { source: 'new', target: 'old', type: 'relates_to', kind: 'supports', revoked: true },
    { source: 'new', target: 'ent_000000000001', type: 'mentions' },
    { source: 'old', target: 'ent_000000000001', type: 'mentions', revoked: true }
  ])
})

test('the graph keeps the 500 most named entities and says how many it left out', async (t) => {
  const mention = (n, revoked = false) => ({ type: 'mentions', target: `ent_${String(n).padStart(12, '0')}`, user: false, entity: { name: `E${n}`, kind: 'thing' }, revoked })
  // Entity 0 is named by both memories, 1-599 once; 600 only by a revoked link
  const rows = [
    { id: 'a', category: 'void', stage: 1, timestamp: '2026-03-01T00:00:00Z', tags: [], relationships: [mention(0), ...Array.from({ length: 599 }, (_, i) => mention(i + 1)), mention(600, true)] },
    { id: 'b', category: 'void', stage: 1, timestamp: '2026-02-01T00:00:00Z', tags: [], relationships: [mention(0)] }
  ]
  patch(t, getNeo4jService(), { isAvailable: async () => true, read: async (cypher, params) => rows.slice(0, num(params.limit)) })
  const graph = await memoryService.getGraphData({ limit: 10 })
  const entities = graph.nodes.filter(n => n.type === 'entity')
  assert.equal(entities.length, 500)
  assert.equal(graph.entitiesLeftOut, 101)
  assert.ok(entities.some(n => n.name === 'E0'), 'the most named is kept')
  assert.ok(!entities.some(n => n.name === 'E600'), 'one named only by a revoked link goes first')
  const kept = new Set(entities.map(n => n.id))
  assert.ok(graph.edges.every(e => e.type !== 'mentions' || kept.has(e.target)), 'no edge to an entity left out')
})

test('the graph answers 503 while Neo4j is offline instead of an empty graph', async (t) => {
  patch(t, getNeo4jService(), { isAvailable: async () => false })
  await assert.rejects(memoryService.getGraphData(), (err) => err.status === 503 && /Neo4j is not connected/.test(err.message))
})
