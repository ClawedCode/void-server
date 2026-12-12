// Updating a memory: the path id is the only id written. A body id naming another memory is a 400 and
// writes nothing, so PUT /api/memories/:id can never overwrite a different memory.
process.env.NEO4J_URI = 'bolt://127.0.0.1:9'
process.env.OLLAMA_URL = 'http://127.0.0.1:9'

const test = require('node:test')
const assert = require('node:assert/strict')
const express = require('express')

const memoryService = require('../../server/services/memory-service')
const { getNeo4jService } = require('../../server/services/neo4j-service')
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

// Two stored memories (as Neo4j holds them: content is the text) and every upsert the update makes
const fakeGraph = (t) => {
  const nodes = new Map([
    ['mem_a', { id: 'mem_a', content: 'alpha', context: 'ctx a' }],
    ['mem_b', { id: 'mem_b', content: 'beta', context: 'ctx b' }]
  ])
  const writes = []
  patch(t, getNeo4jService(), {
    isAvailable: async () => true,
    getMemory: async (id) => (nodes.has(id) ? { properties: nodes.get(id) } : null),
    upsertMemory: async (m) => { writes.push(m); return { properties: m } }
  })
  patch(t, getEmbeddingService(), { generateEmbedding: async () => null })
  t.mock.method(console, 'log', () => {})
  t.mock.method(console, 'error', () => {})
  return writes
}

test('an update with a body id naming another memory is a 400 and writes nothing', async (t) => {
  const writes = fakeGraph(t)
  await assert.rejects(
    memoryService.updateMemory('mem_a', { id: 'mem_b', content: { text: 'intruder' } }),
    (err) => err.status === 400 && /mem_b/.test(err.message)
  )
  assert.equal(writes.length, 0)
})

test('an update with no body id, or the same one, writes the path id', async (t) => {
  const writes = fakeGraph(t)
  assert.equal((await memoryService.updateMemory('mem_a', { importance: 0.9 })).success, true)
  assert.equal((await memoryService.updateMemory('mem_a', { id: 'mem_a', importance: 0.8 })).success, true)
  assert.deepEqual(writes.map(m => [m.id, m.importance]), [['mem_a', 0.9], ['mem_a', 0.8]])
})

test('PUT /api/memories/:id with a mismatching body id answers 400', async (t) => {
  const writes = fakeGraph(t)
  const app = express()
  app.use(express.json())
  app.use('/api/memories', require('../../server/routes/memories'))
  app.use(errorHandler)
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  t.after(() => new Promise(resolve => server.close(resolve)))

  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/memories/mem_a`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'mem_b', content: { text: 'intruder' } }),
    signal: AbortSignal.timeout(5000)
  })
  assert.equal(res.status, 400)
  assert.equal((await res.json()).success, false)
  assert.equal(writes.length, 0)
})

test('a plain-string content updates the text and keeps the other content fields', async (t) => {
  const writes = fakeGraph(t)
  const { memory } = await memoryService.updateMemory('mem_a', { content: 'alpha, revised' })
  assert.deepEqual(memory.content, { text: 'alpha, revised', context: 'ctx a', impact: '', significance: 'normal' })
  assert.equal(writes[0].content.text, 'alpha, revised')
})

test('an update without content keeps the stored content as it is', async (t) => {
  const writes = fakeGraph(t)
  await memoryService.updateMemory('mem_b', { tags: ['x'] })
  assert.deepEqual(writes[0].content, { text: 'beta', context: 'ctx b', impact: '', significance: 'normal' })
})
