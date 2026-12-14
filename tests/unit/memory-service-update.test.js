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
// (plus any `extra` nodes, keyed by id)
const fakeGraph = (t, extra = {}) => {
  const nodes = new Map([
    ['mem_a', { id: 'mem_a', content: 'alpha', context: 'ctx a' }],
    ['mem_b', { id: 'mem_b', content: 'beta', context: 'ctx b' }],
    ...Object.entries(extra).map(([id, props]) => [id, { id, content: id, ...props }])
  ])
  const writes = []
  patch(t, getNeo4jService(), {
    isAvailable: async () => true,
    getMemory: async (id) => (nodes.has(id) ? { properties: nodes.get(id) } : null),
    upsertMemory: async (m) => { writes.push(m); return { properties: m } }
  })
  patch(t, getEmbeddingService(), { generateEmbedding: async () => null, embed: async () => null })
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

// PUT /api/memories/:id through the real router and error handler
const put = async (t, id, body) => {
  const app = express()
  app.use(express.json())
  app.use('/api/memories', require('../../server/routes/memories'))
  app.use(errorHandler)
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  t.after(() => new Promise(resolve => server.close(resolve)))
  return fetch(`http://127.0.0.1:${server.address().port}/api/memories/${id}`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(5000)
  })
}

test('PUT /api/memories/:id with a mismatching body id answers 400', async (t) => {
  const writes = fakeGraph(t)
  const res = await put(t, 'mem_a', { id: 'mem_b', content: { text: 'intruder' } })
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

// ---------- source ----------

const imported = {
  mem_rec: { source: 'record', recordRoot: 'bafkreiroot', recordAuthor: 'author-a' },
  mem_fed: { source: 'federation' },
  mem_mkt: { source: 'marketplace' }
}

test('the source of a memory from someone else cannot be changed or cleared, and nothing is written', async (t) => {
  const writes = fakeGraph(t, imported)
  for (const [id, { source }] of Object.entries(imported)) {
    for (const next of ['manual', 'chat', null, '']) {
      await assert.rejects(
        memoryService.updateMemory(id, { source: next, content: { text: 'laundered' } }),
        (err) => err.status === 400 && err.message.includes(source),
        `${id}: ${source} -> ${JSON.stringify(next)}`
      )
    }
  }
  assert.equal(writes.length, 0)
})

test('an imported memory sent back with its own source updates and keeps that source', async (t) => {
  const writes = fakeGraph(t, imported)
  const { memory } = await memoryService.updateMemory('mem_rec', { source: 'record', importance: 0.9 })
  assert.equal(memory.source, 'record')
  assert.equal(writes[0].source, 'record')
  await memoryService.updateMemory('mem_fed', { tags: ['x'] })
  assert.equal(writes[1].source, 'federation', 'an update without a source keeps it')
})

test('an update cannot give a memory the record source; other source changes of own memories still work', async (t) => {
  const writes = fakeGraph(t, { mem_own: { source: 'chat' } })
  await assert.rejects(memoryService.updateMemory('mem_own', { source: 'record' }), (err) => err.status === 400)
  await assert.rejects(memoryService.updateMemory('mem_a', { source: 'record' }), (err) => err.status === 400)
  assert.equal(writes.length, 0)
  await memoryService.updateMemory('mem_own', { source: 'manual' })
  assert.equal(writes[0].source, 'manual')
})

test('PUT /api/memories/:id answers 400 to a source change of an imported memory', async (t) => {
  const writes = fakeGraph(t, imported)
  const res = await put(t, 'mem_rec', { source: 'manual', content: { text: 'mine now' } })
  assert.equal(res.status, 400)
  assert.match((await res.json()).error, /record/)
  assert.equal(writes.length, 0)
})
