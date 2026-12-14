// Creating a memory: ids never collide (after a delete, or when creates race), the create path never
// overwrites an existing node, and with Neo4j down it fails with 503 instead of claiming a save.
process.env.NEO4J_URI = 'bolt://127.0.0.1:9'
process.env.OLLAMA_URL = 'http://127.0.0.1:9'

const test = require('node:test')
const assert = require('node:assert/strict')
const express = require('express')

const memoryService = require('../../server/services/memory-service')
const { Neo4jService, getNeo4jService } = require('../../server/services/neo4j-service')
const { getEmbeddingService } = require('../../server/services/embedding-service')
const { errorHandler } = require('../../server/middleware/error-handler')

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

// A graph that behaves like the Cypher create path: a taken id writes nothing and resolves null.
// Each write yields first, so concurrent creates really interleave.
const fakeGraph = (t, seed = []) => {
  const nodes = new Map(seed.map(m => [m.id, m]))
  patch(t, getNeo4jService(), {
    isAvailable: async () => true,
    createMemory: async (m) => {
      await new Promise(resolve => setImmediate(resolve))
      if (nodes.has(m.id)) return null
      nodes.set(m.id, m)
      return { properties: m }
    },
    deleteMemory: async (id) => nodes.delete(id),
    read: async () => { throw new Error('ids must not come from a count query') }
  })
  patch(t, getEmbeddingService(), { generateEmbedding: async () => null, embed: async () => null })
  return nodes
}

const create = (text) => memoryService.createMemory({ content: { text } })

test('a memory created after a delete gets a fresh id and overwrites nothing', async (t) => {
  const nodes = fakeGraph(t)
  const [first, second, third] = [await create('one'), await create('two'), await create('three')]
  assert.equal((await memoryService.deleteMemory(first.id)).success, true)
  const fourth = await create('four')

  assert.equal(new Set([first.id, second.id, third.id, fourth.id]).size, 4)
  assert.deepEqual([...nodes.values()].map(m => m.content.text), ['two', 'three', 'four'])
  for (const m of [first, second, third, fourth]) assert.match(m.id, /^mem_[0-9a-f-]{36}$/)
})

test('concurrent creates all get distinct ids and all are stored', async (t) => {
  const nodes = fakeGraph(t)
  const texts = Array.from({ length: 25 }, (_, i) => `memory ${i}`)
  const created = await Promise.all(texts.map(create))
  assert.equal(new Set(created.map(m => m.id)).size, texts.length)
  assert.deepEqual([...nodes.values()].map(m => m.content.text).sort(), [...texts].sort())
})

test('a caller-supplied id that is taken is a 409 and the stored memory is untouched', async (t) => {
  const nodes = fakeGraph(t, [{ id: 'mem_001', content: { text: 'original' } }])
  await assert.rejects(memoryService.createMemory({ id: 'mem_001', content: { text: 'intruder' } }), (err) => err.status === 409)
  assert.equal(nodes.get('mem_001').content.text, 'original')
  // An old-style id that is free still works
  assert.equal((await memoryService.createMemory({ id: 'mem_002', content: { text: 'kept' } })).id, 'mem_002')
  assert.equal(nodes.get('mem_002').content.text, 'kept')
})

test('with Neo4j down, createMemory fails with 503 before embedding or writing', async (t) => {
  patch(t, getNeo4jService(), {
    isAvailable: async () => false,
    createMemory: async () => { throw new Error('graph written') }
  })
  patch(t, getEmbeddingService(), { generateEmbedding: async () => { throw new Error('embedding reached') }, embed: async () => { throw new Error('embedding reached') } })
  await assert.rejects(create('lost'), (err) => err.status === 503 && /Neo4j/.test(err.message))
})

test('POST /api/memories answers 503 when Neo4j is down', async (t) => {
  patch(t, getNeo4jService(), { isAvailable: async () => false })
  const app = express()
  app.use(express.json())
  app.use('/api/memories', require('../../server/routes/memories'))
  app.use(errorHandler)
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  t.after(() => new Promise(resolve => server.close(resolve)))

  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/memories`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ content: { text: 'x' } }),
    signal: AbortSignal.timeout(5000)
  })
  assert.equal(res.status, 503)
  assert.match((await res.json()).error, /Neo4j is not connected/)
})

test('the graph create path uses CREATE behind an existence guard, never MERGE', async () => {
  const db = new Neo4jService()
  const writes = []
  let rows = [{ m: { properties: { id: 'mem_x' } } }]
  db.write = async (cypher, params) => { writes.push({ cypher, params }); return rows }

  assert.deepEqual(await db.createMemory({ id: 'mem_x', content: { text: 'a' }, scope: 'space:work' }), rows[0].m)
  rows = []
  assert.equal(await db.createMemory({ id: 'mem_x', content: { text: 'b' } }), null)

  const { cypher, params } = writes[0]
  assert.doesNotMatch(cypher, /MERGE/)
  assert.match(cypher, /OPTIONAL MATCH \(existing:Memory \{id: \$id\}\)\s+WITH existing WHERE existing IS NULL\s+CREATE \(m:Memory \{id: \$id\}\)/)
  assert.match(cypher, /m\.scope = coalesce\(\$scope, m\.scope, 'shared'\)/)
  assert.equal(params.id, 'mem_x')
  assert.equal(params.content, 'a')
  assert.equal(params.scope, 'space:work')
})
