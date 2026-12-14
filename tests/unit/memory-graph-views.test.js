// Memory graph views (server/services/memory-graph-views.js) and their routes (server/routes/memory-graph.js):
// timeline buckets and record/merge events, topic clusters and their labels, the shortest path between two
// memories, query validation (400), Neo4j offline (503) and the bounds every answer keeps. Neo4j is a stub.
process.env.NEO4J_URI = 'bolt://127.0.0.1:9'
process.env.OLLAMA_URL = 'http://127.0.0.1:9'
const os = require('os')
const fs = require('fs')
const path = require('path')
if (!process.env.VOID_DATA_DIR) process.env.VOID_DATA_DIR = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mem-graph-views-')), 'data')

const test = require('node:test')
const assert = require('node:assert/strict')
const express = require('express')
const neo4jDriver = require('neo4j-driver')

const {
  createMemoryGraphViews,
  parseTimelineQuery,
  parseClusterQuery,
  parsePathQuery,
  buildTimeline,
  recordEvents,
  clusterRows,
  bucketStart,
  chooseUnit,
  MAX_BUCKETS,
  MAX_EVENTS
} = require('../../server/services/memory-graph-views')
const { createGraphRouter } = require('../../server/routes/memory-graph')
const { errorHandler } = require('../../server/middleware/error-handler')
const { seededRandom } = require('../../server/lib/kmeans')

const num = (value) => (typeof value === 'object' && value !== null ? value.toNumber() : value)

// ---------- parsing ----------

test('timeline, cluster and path queries are validated with 400', () => {
  assert.deepEqual(parseTimelineQuery({}), { bucket: 'auto', from: null, to: null })
  assert.deepEqual(parseTimelineQuery({ bucket: 'week', from: '2026-01-01', to: '2026-02-01' }), { bucket: 'week', from: '2026-01-01', to: '2026-02-01' })
  for (const q of [{ bucket: 'hour' }, { from: '2026-02-30' }, { from: '2026-1-1' }, { from: '2026-02-01', to: '2026-01-01' }, { bucket: ['day', 'week'] }]) {
    assert.throws(() => parseTimelineQuery(q), (err) => err.status === 400, JSON.stringify(q))
  }

  assert.deepEqual(parseClusterQuery({}), { k: null, limit: 2000 })
  assert.deepEqual(parseClusterQuery({ k: 'auto', limit: '5000' }), { k: null, limit: 5000 })
  assert.deepEqual(parseClusterQuery({ k: '8' }), { k: 8, limit: 2000 })
  for (const q of [{ k: '1' }, { k: '25' }, { k: 'x' }, { limit: '0' }, { limit: '5001' }]) {
    assert.throws(() => parseClusterQuery(q), (err) => err.status === 400, JSON.stringify(q))
  }

  assert.deepEqual(parsePathQuery({ from: 'a', to: 'b' }), { from: 'a', to: 'b', maxDepth: 6 })
  assert.deepEqual(parsePathQuery({ from: 'a', to: 'b', maxDepth: '8' }), { from: 'a', to: 'b', maxDepth: 8 })
  for (const q of [{ from: 'a' }, { to: 'b' }, { from: 'a', to: 'a' }, { from: 'a', to: 'b', maxDepth: '9' }, { from: 'a', to: 'b', maxDepth: '0' }, { from: 'x'.repeat(201), to: 'b' }]) {
    assert.throws(() => parsePathQuery(q), (err) => err.status === 400, JSON.stringify(q))
  }
})

// ---------- timeline ----------

test('buckets start on the day, the Monday, the first of the month or of the year', () => {
  assert.equal(bucketStart('2026-03-05', 'day'), '2026-03-05')
  assert.equal(bucketStart('2026-03-05', 'week'), '2026-03-02') // Thursday -> Monday
  assert.equal(bucketStart('2026-03-08', 'week'), '2026-03-02') // Sunday -> Monday before
  assert.equal(bucketStart('2026-03-05', 'month'), '2026-03-01')
  assert.equal(bucketStart('2026-03-05', 'year'), '2026-01-01')
  assert.equal(chooseUnit('2026-01-01', '2026-03-01', 'auto'), 'day')
  assert.equal(chooseUnit('2025-01-01', '2026-03-01', 'auto'), 'week')
  assert.equal(chooseUnit('2020-01-01', '2026-03-01', 'auto'), 'month')
  // Days over more than MAX_BUCKETS days move up to weeks
  assert.equal(chooseUnit('2024-01-01', '2026-03-01', 'day'), 'week')
})

test('the timeline counts memories per bucket and category, with empty buckets in between and event counts', () => {
  const days = [
    { day: '2026-03-02', category: 'void', count: 2 },
    { day: '2026-03-02', category: 'glitch', count: 1 },
    { day: '2026-03-04', category: 'void', count: 3 }
  ]
  const events = [
    { at: '2026-03-04T10:00:00.000Z', kind: 'patch', memoryId: 'a' },
    { at: '2026-03-02T09:00:00.000Z', kind: 'publish', memoryId: 'a' }
  ]
  const t = buildTimeline({ days, events })
  assert.equal(t.bucket, 'day')
  assert.equal(t.total, 6)
  assert.deepEqual(t.buckets.map((b) => [b.start, b.total]), [['2026-03-02', 3], ['2026-03-03', 0], ['2026-03-04', 3]])
  assert.deepEqual(t.buckets[0].categories, { void: 2, glitch: 1 })
  assert.deepEqual(t.buckets[0].events, { publish: 1 })
  assert.deepEqual(t.buckets[2].events, { patch: 1 })
  assert.equal(t.buckets[0].end, '2026-03-03')
  assert.deepEqual(t.events.map((e) => e.kind), ['patch', 'publish'], 'newest first')
  assert.equal(t.eventsTotal, 2)

  const ranged = buildTimeline({ days, events, from: '2026-03-03' })
  assert.equal(ranged.before, 3, 'memories before the range, for the running total')
  assert.equal(ranged.total, 3)
  assert.deepEqual(ranged.events.map((e) => e.kind), ['patch'])

  const weekly = buildTimeline({ days, events, bucket: 'week' })
  assert.deepEqual(weekly.buckets.map((b) => [b.start, b.total, b.end]), [['2026-03-02', 6, '2026-03-09']])

  assert.deepEqual(buildTimeline({ days: [], events: [] }).buckets, [])
})

test('the timeline is bounded: at most MAX_BUCKETS buckets and MAX_EVENTS events', () => {
  const days = [{ day: '0001-01-01', category: 'void', count: 1 }, { day: '2026-03-02', category: 'void', count: 1 }]
  const events = Array.from({ length: MAX_EVENTS + 50 }, (_, i) => ({ at: new Date(Date.UTC(2026, 0, 1) + i * 60000).toISOString(), kind: 'note' }))
  const t = buildTimeline({ days, events })
  assert.equal(t.bucket, 'year')
  assert.ok(t.buckets.length <= MAX_BUCKETS)
  assert.equal(t.clipped, true)
  assert.equal(t.before, 1, 'the clipped memory counts as before the first bucket')
  assert.equal(t.events.length, MAX_EVENTS)
  assert.equal(t.eventsTotal, MAX_EVENTS + 50)
})

test('record events name the memory and mark the version it points at as current, the rest superseded', () => {
  const recorded = [
    { id: 'mem_a', root: 'cidRoot', head: 'cidP2', category: 'void', preview: 'a', imported: false },
    { id: 'mem_b', root: 'cidOther', head: null, category: 'glitch', preview: 'b', imported: true }
  ]
  const entries = [
    { cid: 'cidRoot', kind: 'publish', root: null, target: null, at: '2026-03-01T00:00:00.000Z' },
    { cid: 'cidP1', kind: 'patch', root: 'cidRoot', target: 'cidRoot', at: '2026-03-02T00:00:00.000Z' },
    { cid: 'cidP2', kind: 'patch', root: 'cidRoot', target: 'cidP1', at: '2026-03-03T00:00:00.000Z' },
    { cid: 'cidN', kind: 'annotate', root: 'cidRoot', target: 'cidP2', at: '2026-03-04T00:00:00.000Z' },
    { cid: 'cidOther', kind: 'publish', root: null, target: null, at: '2026-03-05T00:00:00.000Z' },
    { cid: 'cidW', kind: 'invalidate', root: 'cidOther', target: 'cidOther', at: '2026-03-06T00:00:00.000Z' },
    { cid: 'cidStranger', kind: 'publish', root: null, target: null, at: '2026-03-07T00:00:00.000Z' }
  ]
  const events = recordEvents(entries, recorded)
  assert.deepEqual(events.map((e) => [e.cid, e.kind, e.memoryId, e.status ?? null]), [
    ['cidRoot', 'publish', 'mem_a', 'superseded'],
    ['cidP1', 'patch', 'mem_a', 'superseded'],
    ['cidP2', 'patch', 'mem_a', 'current'],
    ['cidN', 'note', 'mem_a', null],
    ['cidOther', 'publish', 'mem_b', 'current'],
    ['cidW', 'withdraw', 'mem_b', null]
  ])
  assert.equal(events[2].replaces, 'cidP1')
  assert.equal(events[4].imported, true)
})

// ---------- clusters ----------

// Rows in `groups` embedding directions; each group shares a tag
const clusterFixture = (groups, each, dim = 12) => {
  const random = seededRandom(5)
  const rows = []
  for (let g = 0; g < groups; g++) {
    for (let i = 0; i < each; i++) {
      const embedding = Array.from({ length: dim }, () => (random() - 0.5) * 0.2)
      embedding[g] += 1
      rows.push({ id: `mem_${g}_${i}`, category: g % 2 ? 'void' : 'glitch', tags: [`topic${g}`, 'common'], preview: `text about subject${g} here`, embedding })
    }
  }
  return rows
}

test('clusters group memories by embedding and are named by the tags that set them apart', async () => {
  const rows = clusterFixture(3, 20)
  const result = await clusterRows(rows, { k: 3 })
  assert.equal(result.k, 3)
  assert.equal(result.clustered, 60)
  assert.equal(result.unclustered, 0)
  const labels = result.clusters.map((c) => c.label).sort()
  assert.deepEqual(labels, ['topic0', 'topic1', 'topic2'], 'the shared tag says nothing about a cluster')
  for (const c of result.clusters) {
    assert.equal(c.size, 20)
    assert.equal(c.termSource, 'tags')
    assert.ok(c.cohesion > 0.8)
    assert.equal(c.sample.length, 3)
    assert.ok(!('embedding' in c.sample[0]))
  }
  // Every memory of one group lands in the same cluster
  for (let g = 0; g < 3; g++) {
    assert.equal(new Set(rows.filter((r) => r.id.startsWith(`mem_${g}_`)).map((r) => result.assignments[r.id])).size, 1)
  }
})

test('clusters fall back to words, skip embeddings of another size and need a few memories', async () => {
  const rows = clusterFixture(2, 10).map((r) => ({ ...r, tags: [] }))
  rows.push({ id: 'old', category: 'void', tags: [], preview: 'x', embedding: [1, 0, 0] })
  rows.push({ id: 'none', category: 'void', tags: [], preview: 'y', embedding: null })
  // Same size, another model: its vector does not compare with the rest
  rows.push({ id: 'other-model', category: 'void', tags: [], preview: 'z', embedding: rows[0].embedding, model: 'other' })
  const result = await clusterRows(rows, { k: 2 })
  assert.equal(result.dimension, 12)
  assert.equal(result.model, null)
  assert.equal(result.unclustered, 3)
  assert.equal(result.assignments.old, undefined)
  assert.equal(result.assignments['other-model'], undefined)
  assert.deepEqual(result.clusters.map((c) => c.termSource), ['words', 'words'])
  assert.deepEqual(result.clusters.map((c) => c.label).sort(), ['subject0', 'subject1'])

  const few = await clusterRows(rows.slice(0, 3), {})
  assert.equal(few.note, 'too-few-embedded')
  assert.deepEqual(few.clusters, [])
})

// ---------- service over a stub graph ----------

const stubDb = ({ available = true, reads = {} } = {}) => {
  const calls = []
  return {
    calls,
    isAvailable: async () => available,
    read: async (cypher, params = {}) => {
      calls.push({ cypher, params })
      for (const [marker, answer] of Object.entries(reads)) {
        if (cypher.includes(marker)) return typeof answer === 'function' ? answer(params, cypher) : answer
      }
      throw new Error(`unexpected read: ${cypher}`)
    }
  }
}

test('every view answers 503 while Neo4j is offline', async () => {
  const views = createMemoryGraphViews({ db: stubDb({ available: false }), recordStore: () => ({ list: async () => [] }) })
  for (const run of [() => views.timeline({}), () => views.clusters({}), () => views.path({ from: 'a', to: 'b' })]) {
    await assert.rejects(run(), (err) => err.status === 503 && /Neo4j is not connected/.test(err.message))
  }
})

test('the timeline reads day counts, merges and record pointers, and reads the record log only when needed', async () => {
  let listed = 0
  const db = stubDb({
    reads: {
      'AS day': [{ day: '2026-03-02', category: 'void', count: neo4jDriver.int(4) }],
      'm.mergedAt IS NOT NULL': [{ id: 'mem_s', at: '2026-03-02T08:00:00Z', merged: neo4jDriver.int(2), category: 'void', preview: 's' }, { id: 'bad', at: 'not a date', merged: 1 }],
      'm.recordRoot IS NOT NULL': []
    }
  })
  const views = createMemoryGraphViews({ db, recordStore: () => ({ list: async () => { listed++; return [] } }) })
  const t = await views.timeline({ bucket: 'auto' })
  assert.equal(listed, 0, 'no published memory: the record log is not read')
  assert.equal(t.total, 4)
  assert.deepEqual(t.events.map((e) => [e.kind, e.memoryId, e.merged]), [['merge', 'mem_s', 2]])
  for (const { cypher } of db.calls) assert.doesNotMatch(cypher, /embedding|RETURN m(?![.\w])/)
})

test('clusters read only the newest memories, without whole nodes, and share one run between callers', async () => {
  const rows = clusterFixture(2, 6)
  let release
  const gate = new Promise((resolve) => { release = resolve })
  const db = stubDb({ reads: { 'm.embedding AS embedding': async () => { await gate; return rows } } })
  const views = createMemoryGraphViews({ db })
  const first = views.clusters({ k: 2, limit: 100 })
  const second = views.clusters({ k: 2, limit: 100 })
  release()
  const [a, b] = await Promise.all([first, second])
  assert.equal(a, b)
  assert.equal(db.calls.length, 1)
  assert.match(db.calls[0].cypher, /ORDER BY m\.timestamp DESC LIMIT \$limit/)
  assert.equal(num(db.calls[0].params.limit), 100)
  assert.equal(a.limit, 100)
  assert.equal(a.k, 2)
})

test('the path is a bounded shortest path; missing memories are 404 and no path is an answer', async () => {
  const embedding = [1, 0, 0]
  const pathRow = {
    nodes: [
      { kind: 'memory', id: 'a', category: 'void', stage: neo4jDriver.int(2), timestamp: '2026-03-01T00:00:00Z', preview: 'A' },
      { kind: 'user', id: '@ana' },
      { kind: 'memory', id: 'b', category: 'glitch', stage: neo4jDriver.int(1), timestamp: '2026-03-02T00:00:00Z', preview: 'B' }
    ],
    steps: [{ type: 'mentions', start: 'a' }, { type: 'mentions', start: 'b' }]
  }
  let answer = [pathRow]
  const db = stubDb({
    reads: {
      'WHERE m.id IN [$from, $to]': (params) => [params.from, params.to].filter((id) => id !== 'ghost').map((id) => ({ id, embedding })),
      shortestPath: () => answer
    }
  })
  const views = createMemoryGraphViews({ db })
  const found = await views.path({ from: 'a', to: 'b', maxDepth: 99 })
  assert.match(db.calls[1].cypher, /\[:RELATES_TO\|MENTIONS\*\.\.8\]/, 'depth clamped to 8 and written as a literal')
  assert.equal(found.found, true)
  assert.equal(found.length, 2)
  assert.deepEqual(found.steps, [{ type: 'mentions', forward: true }, { type: 'mentions', forward: false }])
  assert.equal(found.nodes[0].stage, 2)
  assert.equal(found.similarity, 1)

  answer = []
  const none = await views.path({ from: 'a', to: 'b', maxDepth: 3 })
  assert.equal(none.found, false)
  assert.equal(none.maxDepth, 3)
  assert.deepEqual(none.nodes, [])

  await assert.rejects(views.path({ from: 'a', to: 'ghost' }), (err) => err.status === 404 && /ghost/.test(err.message))
})

// ---------- routes ----------

const startApp = async (t, { views = {}, graph } = {}) => {
  const calls = []
  const record = (name, result) => async (...args) => {
    calls.push({ name, args })
    if (result instanceof Error) throw result
    return result
  }
  const app = express()
  app.use('/api/memories/graph', createGraphRouter({
    graph: graph || record('graph', { nodes: [], edges: [], truncated: false, limit: 2000 }),
    views: {
      timeline: record('timeline', { bucket: 'day', buckets: [] }),
      clusters: record('clusters', { k: 0, clustered: 0, clusters: [] }),
      path: record('path', { found: false }),
      ...views
    }
  }))
  app.use(errorHandler)
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  t.after(() => new Promise((resolve) => server.close(resolve)))
  const base = `http://127.0.0.1:${server.address().port}/api/memories/graph`
  const get = async (route) => {
    const res = await fetch(base + route, { signal: AbortSignal.timeout(5000) })
    return { status: res.status, body: await res.json() }
  }
  return { get, calls }
}

test('graph routes pass parsed options, cap the graph size and refuse bad input before any work', async (t) => {
  const { get, calls } = await startApp(t)
  assert.equal((await get('/')).status, 200)
  assert.equal((await get('/?limit=5000')).status, 200)
  assert.deepEqual(calls.map((c) => c.args[0]), [{ limit: 2000 }, { limit: 5000 }])
  assert.equal((await get('/?limit=5001')).status, 400)

  const timeline = await get('/timeline?bucket=month&from=2026-01-01')
  assert.equal(timeline.status, 200)
  assert.equal(timeline.body.success, true)
  assert.deepEqual(calls.at(-1), { name: 'timeline', args: [{ bucket: 'month', from: '2026-01-01', to: null }] })

  assert.equal((await get('/clusters?k=6')).status, 200)
  assert.deepEqual(calls.at(-1), { name: 'clusters', args: [{ k: 6, limit: 2000 }] })
  assert.equal((await get('/path?from=a&to=b')).status, 200)
  assert.deepEqual(calls.at(-1), { name: 'path', args: [{ from: 'a', to: 'b', maxDepth: 6 }] })

  const before = calls.length
  for (const route of ['/timeline?bucket=hour', '/clusters?k=99', '/path?from=a', '/path?from=a&to=a']) {
    assert.equal((await get(route)).status, 400, route)
  }
  assert.equal(calls.length, before)
})

test('graph routes pass a 503 through with its message', async (t) => {
  const { HttpError } = require('../../server/lib/http-error')
  const down = new HttpError(503, 'Neo4j is not connected: the memory timeline needs the graph database')
  const { get } = await startApp(t, { views: { timeline: async () => { throw down } } })
  const res = await get('/timeline')
  assert.equal(res.status, 503)
  assert.match(res.body.error, /Neo4j is not connected/)
})
