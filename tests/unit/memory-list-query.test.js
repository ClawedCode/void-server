// Memory list filters: every filter (stage 0 included) is part of the Cypher query, so pages and totals
// cover all matching memories. The builder is pure; listMemories and GET /filter run against stubs only.
process.env.NEO4J_URI = 'bolt://127.0.0.1:9'
process.env.OLLAMA_URL = 'http://127.0.0.1:9'
const os = require('os')
const fs = require('fs')
const path = require('path')
// Own data dir: this file writes a memories.json backup that other test files must not see
process.env.VOID_DATA_DIR = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mem-list-')), 'data')

const test = require('node:test')
const assert = require('node:assert/strict')
const express = require('express')

const {
  parseMemoryFilters,
  parseMemorySort,
  buildMemoryListQuery,
  matchesMemoryFilters,
  compareMemories
} = require('../../server/services/memory-list-query')
const memoryService = require('../../server/services/memory-service')
const { getNeo4jService } = require('../../server/services/neo4j-service')
const { errorHandler } = require('../../server/middleware/error-handler')
const { dataPath } = require('../../server/utils/data-dir')

const num = (value) => (typeof value === 'object' ? value.toNumber() : value)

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

test('parseMemoryFilters keeps stage 0 and leaves absent filters out', () => {
  assert.deepEqual(parseMemoryFilters({}), {})
  assert.deepEqual(parseMemoryFilters({ stage: '0' }), { stage: 0 })
  assert.deepEqual(
    parseMemoryFilters({ category: 'void', stage: '3', tags: 'cat, void,,cat', minImportance: '0.7', scope: 'space:work' }),
    { category: 'void', stage: 3, tags: ['cat', 'void'], minImportance: 0.7, scope: 'space:work' }
  )
  assert.deepEqual(parseMemoryFilters({ minImportance: '0' }), { minImportance: 0 })
})

test('parseMemoryFilters rejects malformed and repeated values with 400', () => {
  for (const query of [{ stage: '-1' }, { stage: 'abc' }, { stage: '1.5' }, { minImportance: 'high' }, { scope: 'space:' }, { category: ['a', 'b'] }]) {
    assert.throws(() => parseMemoryFilters(query), (err) => err.status === 400, JSON.stringify(query))
  }
})

test('parseMemorySort falls back for unknown fields and defaults to descending', () => {
  assert.deepEqual(parseMemorySort({}), { sort: 'timestamp', order: 'DESC' })
  assert.deepEqual(parseMemorySort({}, 'importance'), { sort: 'importance', order: 'DESC' })
  assert.deepEqual(parseMemorySort({ sort: 'category', order: 'ASC' }), { sort: 'category', order: 'ASC' })
  assert.deepEqual(parseMemorySort({ sort: 'constructor', order: 'sideways' }), { sort: 'timestamp', order: 'DESC' })
})

test('buildMemoryListQuery puts every filter in the WHERE clause, as parameters', () => {
  const filters = { category: 'void', stage: 0, tags: ['cat'], minImportance: 0.5, scope: 'shared' }
  const q = buildMemoryListQuery(filters, { sort: 'importance', order: 'DESC', limit: 50, offset: 100 })
  for (const clause of ['m.category = $category', 'm.stage = $stage', 'm.importance >= $minImportance', 'keyword IN $tags', "coalesce(m.scope, 'shared') = $scope"]) {
    assert.ok(q.cypher.includes(clause), clause)
    assert.ok(q.countCypher.includes(clause), clause)
  }
  assert.match(q.cypher, /ORDER BY m\.importance DESC, toString\(m\.timestamp\) DESC, m\.id ASC\nSKIP \$offset LIMIT \$limit$/)
  assert.match(q.countCypher, /RETURN count\(m\) AS total$/)
  assert.equal(num(q.params.stage), 0)
  assert.equal(num(q.params.limit), 50)
  assert.equal(num(q.params.offset), 100)
  assert.deepEqual(q.params.tags, ['cat'])
  assert.equal(q.countParams.limit, undefined, 'the count is not paged')
  assert.equal(q.countParams.offset, undefined)
})

test('buildMemoryListQuery without filters or a limit lists everything newest first', () => {
  const q = buildMemoryListQuery()
  assert.equal(q.cypher, 'MATCH (m:Memory)\nRETURN m\nORDER BY toString(m.timestamp) DESC, m.id ASC')
  assert.deepEqual(q.params, {})
})

test('buildMemoryListQuery never interpolates an unknown sort field', () => {
  const q = buildMemoryListQuery({}, { sort: 'x) DETACH DELETE m //', order: 'ASC; DROP' })
  assert.match(q.cypher, /ORDER BY toString\(m\.timestamp\) DESC, m\.id ASC/)
  assert.doesNotMatch(q.cypher, /DELETE|DROP/)
})

test('matchesMemoryFilters applies the same rules to file-backup memories', () => {
  const memory = { id: 'a', category: 'void', stage: 0, importance: 0.6, tags: ['Cats'], content: { text: 'Into the abyss' } }
  assert.ok(matchesMemoryFilters(memory, {}))
  assert.ok(matchesMemoryFilters(memory, { stage: 0, category: 'void', minImportance: 0.6, scope: 'shared' }))
  assert.ok(matchesMemoryFilters(memory, { tags: ['cat'] }), 'tag substring, case-insensitive')
  assert.ok(matchesMemoryFilters(memory, { tags: ['ABYSS'] }), 'text match')
  assert.ok(!matchesMemoryFilters(memory, { stage: 1 }))
  assert.ok(!matchesMemoryFilters(memory, { minImportance: 0.7 }))
  assert.ok(!matchesMemoryFilters(memory, { scope: 'space:work' }))
  assert.ok(!matchesMemoryFilters(memory, { tags: ['dog'] }))
})

test('compareMemories orders like the query: field, then newest, then id; missing values as in Cypher', () => {
  const list = [
    { id: 'b', importance: 0.5, timestamp: '2026-01-01' },
    { id: 'a', importance: 0.5, timestamp: '2026-01-01' },
    { id: 'c', importance: 0.9, timestamp: '2025-01-01' },
    { id: 'd', importance: 0.5, timestamp: '2026-06-01' },
    { id: 'e', timestamp: '2026-01-01' }
  ]
  assert.deepEqual([...list].sort(compareMemories('importance', 'DESC')).map(m => m.id), ['e', 'c', 'd', 'a', 'b'])
  assert.deepEqual([...list].sort(compareMemories('importance', 'ASC')).map(m => m.id), ['d', 'a', 'b', 'c', 'e'])
  assert.deepEqual([...list].sort(compareMemories()).map(m => m.id), ['d', 'a', 'b', 'e', 'c'])
})

test('listMemories reads one page and the total of all matches from the graph', async (t) => {
  const reads = []
  patch(t, getNeo4jService(), {
    isAvailable: async () => true,
    read: async (cypher, params) => {
      reads.push({ cypher, params })
      return cypher.includes('count(m)')
        ? [{ total: { toNumber: () => 120 } }]
        : [{ m: { properties: { id: 'mem_1', content: 'x', stage: 0, category: 'void' } } }]
    }
  })
  const { memories, total } = await memoryService.listMemories({ stage: 0 }, { limit: 1, offset: 5 })
  assert.equal(total, 120)
  assert.deepEqual(memories.map(m => [m.id, m.stage]), [['mem_1', 0]])
  assert.equal(reads.length, 2)
  assert.ok(reads.every(r => r.cypher.includes('m.stage = $stage')))
})

test('listMemories filters, sorts and pages the file backup when the graph is down', async (t) => {
  patch(t, getNeo4jService(), { isAvailable: async () => false })
  const file = dataPath('memories', 'memories.json')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const memories = Array.from({ length: 7 }, (_, i) => ({
    id: `mem_${i}`, stage: i % 2, importance: i / 10, category: 'void', timestamp: `2026-01-0${i + 1}`, content: { text: 't' }
  }))
  fs.writeFileSync(file, JSON.stringify({ version: '2.0', memories }))
  t.after(() => fs.rmSync(file, { force: true }))

  const page = await memoryService.listMemories({ stage: 0 }, { sort: 'importance', order: 'DESC', limit: 2, offset: 1 })
  assert.equal(page.total, 4)
  assert.deepEqual(page.memories.map(m => m.id), ['mem_4', 'mem_2'])
  assert.equal((await memoryService.listMemories({}, { limit: 0 })).memories.length, 7, 'limit 0 means everything')
})

const startApp = async (t, service) => {
  const servicePath = require.resolve('../../server/services/memory-service')
  const routesPath = require.resolve('../../server/routes/memories')
  const saved = require.cache[servicePath]
  require.cache[servicePath] = { id: servicePath, filename: servicePath, loaded: true, exports: { ...saved.exports, ...service } }
  delete require.cache[routesPath]
  const router = require(routesPath)
  require.cache[servicePath] = saved
  delete require.cache[routesPath]

  const app = express()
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

test('GET /filter passes every filter to one query, stage 0 included, and reports the total', async (t) => {
  const calls = []
  const get = await startApp(t, {
    listMemories: async (filters, page) => { calls.push({ filters, page }); return { memories: [{ id: 'mem_1' }], total: 75 } }
  })
  const res = await get('/filter?category=void&stage=0&minImportance=0.5&tags=cat&offset=10&limit=1')
  assert.equal(res.status, 200)
  assert.deepEqual(calls[0].filters, { category: 'void', stage: 0, tags: ['cat'], minImportance: 0.5 })
  assert.deepEqual(calls[0].page, { sort: 'importance', order: 'DESC', limit: 1, offset: 10 })
  assert.deepEqual(res.body, {
    success: true,
    filters: { category: 'void', stage: 0, tags: ['cat'], minImportance: 0.5 },
    count: 1,
    memories: [{ id: 'mem_1' }],
    total: 75,
    limit: 1,
    offset: 10,
    hasMore: true
  })
})

test('GET /filter answers 400 for a malformed filter or page', async (t) => {
  const get = await startApp(t, { listMemories: async () => assert.fail('should not list') })
  for (const query of ['stage=x', 'minImportance=lots', 'limit=0', 'limit=501', 'offset=-1', 'scope=nowhere']) {
    assert.equal((await get(`/filter?${query}`)).status, 400, query)
  }
})

test('countMemories counts every memory in the graph, by category, stage and type', async (t) => {
  const int = (n) => ({ toNumber: () => n })
  patch(t, getNeo4jService(), {
    isAvailable: async () => true,
    read: async (cypher) => {
      assert.doesNotMatch(cypher, /LIMIT/)
      return [
        { category: 'void', stage: int(1), type: 'observation', count: int(3000) },
        { category: 'void', stage: int(0), type: 'event', count: int(2) },
        { category: 'glitch', stage: int(1), type: 'observation', count: int(5) }
      ]
    }
  })
  assert.deepEqual(await memoryService.countMemories(), {
    total: 3007,
    byCategory: { void: 3002, glitch: 5 },
    byStage: { 1: 3005, 0: 2 },
    byType: { observation: 3005, event: 2 }
  })
})

test('GET / pages the list with filters, keeps limit=0 as everything, and counts every memory', async (t) => {
  const calls = []
  const statistics = { total: 900, byCategory: { void: 900 }, byStage: {}, byType: {} }
  const get = await startApp(t, {
    listMemories: async (filters, page) => { calls.push({ filters, page }); return { memories: [{ id: 'mem_1' }, { id: 'mem_2' }], total: 300 } },
    countMemories: async () => statistics
  })

  const first = await get('/?limit=2&offset=4&category=void&scope=shared&sort=importance&order=ASC')
  assert.equal(first.status, 200)
  assert.deepEqual(calls[0], { filters: { category: 'void', scope: 'shared' }, page: { sort: 'importance', order: 'ASC', limit: 2, offset: 4 } })
  assert.equal(first.body.total, 300)
  assert.equal(first.body.hasMore, true)
  assert.deepEqual(first.body.statistics, statistics, 'statistics cover every memory, not the page')
  assert.ok(first.body.categories && first.body.stages)

  await get('/')
  assert.deepEqual(calls[1].page, { sort: 'timestamp', order: 'DESC', limit: 100, offset: 0 })
  await get('/?limit=0')
  assert.equal(calls[2].page.limit, 0, 'limit=0 still means every memory')

  for (const query of ['limit=abc', 'limit=10001', 'offset=x', 'stage=-2']) {
    assert.equal((await get(`/?${query}`)).status, 400, query)
  }
})
