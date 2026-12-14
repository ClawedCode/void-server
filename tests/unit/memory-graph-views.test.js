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
  buildOverview,
  MAX_BUCKETS,
  MAX_EVENTS,
  MAX_OVERVIEW_GROUPS
} = require('../../server/services/memory-graph-views')
const { createGraphRouter } = require('../../server/routes/memory-graph')
const { errorHandler } = require('../../server/middleware/error-handler')
const { seededRandom } = require('../../server/lib/kmeans')
const { buildRecord } = require('../../server/services/federation/records/record-format')
const nacl = require('tweetnacl')
const { utcInstant } = require('../../server/lib/neo4j-time')
const { parseGraphScope, scopeWhere, MAX_CATEGORY_LENGTH } = require('../../server/services/memory-graph-scope')
// A scope as the client sends it: only the parts that are set
const graphScopeQuery = (scope) => Object.fromEntries(Object.entries(scope).filter(([, v]) => v !== null))
const bs58Pkg = require('bs58')
const bs58 = bs58Pkg.default || bs58Pkg

const num = (value) => (typeof value === 'object' && value !== null ? value.toNumber() : value)

// ---------- parsing ----------

test('timeline, cluster and path queries are validated with 400', () => {
  assert.deepEqual(parseTimelineQuery({}), { bucket: 'auto', from: null, to: null })
  assert.deepEqual(parseTimelineQuery({ bucket: 'week', from: '2026-01-01', to: '2026-02-01' }), { bucket: 'week', from: '2026-01-01', to: '2026-02-01' })
  for (const q of [{ bucket: 'hour' }, { from: '2026-02-30' }, { from: '2026-1-1' }, { from: '2026-02-01', to: '2026-01-01' }, { bucket: ['day', 'week'] }]) {
    assert.throws(() => parseTimelineQuery(q), (err) => err.status === 400, JSON.stringify(q))
  }

  const everything = { category: null, from: null, to: null }
  assert.deepEqual(parseClusterQuery({}), { k: null, limit: 2000, scope: everything })
  assert.deepEqual(parseClusterQuery({ k: 'auto', limit: '5000' }), { k: null, limit: 5000, scope: everything })
  assert.deepEqual(parseClusterQuery({ k: '8', category: 'void' }), { k: 8, limit: 2000, scope: { ...everything, category: 'void' } })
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

// Signed records, as the store holds them
const keys = (n) => {
  const { publicKey, secretKey } = nacl.sign.keyPair.fromSeed(Buffer.alloc(32, n))
  return { author: bs58.encode(publicKey), sign: (m) => bs58.encode(nacl.sign.detached(Buffer.from(m, 'utf-8'), secretKey)) }
}
const alice = keys(7)
const mallory = keys(9)
const recordMemory = (text) => ({ text, context: '', category: 'void', tags: [], importance: 0.5, stage: 1, timestamp: '2026-03-01T00:00:00.000Z' })
const signed = (who, fields) => buildRecord({ prev: null, root: null, target: null, memory: null, note: null, author: who.author, ...fields }, who.sign)
const stamp = (n) => `2026-03-${String(n).padStart(2, '0')}T00:00:00.000Z`
const publishRec = (text, t) => signed(alice, { kind: 'publish', createdAt: stamp(t), memory: recordMemory(text) })
const patchRec = (root, target, text, t, who = alice) => signed(who, { kind: 'patch', root: root.cid, target: target.cid, createdAt: stamp(t), memory: recordMemory(text) })
const withdrawRec = (root, t, who = alice) => signed(who, { kind: 'invalidate', root: root.cid, target: root.cid, createdAt: stamp(t), note: 'gone' })
const noteRec = (root, target, t, who) => signed(who, { kind: 'annotate', root: root.cid, target: target.cid, createdAt: stamp(t), note: 'a note' })
const logEntry = ({ cid, record }, at = record.createdAt) => ({ cid, kind: record.kind, author: record.author, root: record.root, target: record.target, origin: 'own', at })

// Two lineages: A patched twice and annotated by a stranger; B withdrawn, then patched (too late). Mallory signs a
// withdrawal of A and a patch of B: both are held, neither belongs to the lineage.
const recordFixture = () => {
  const rootA = publishRec('a', 1)
  const p1 = patchRec(rootA, rootA, 'a1', 2)
  const p2 = patchRec(rootA, p1, 'a2', 3)
  const note = noteRec(rootA, p2, 4, mallory)
  const forgedWithdrawal = withdrawRec(rootA, 5, mallory)
  const rootB = publishRec('b', 6)
  const withdrawal = withdrawRec(rootB, 7)
  const late = patchRec(rootB, rootB, 'b1', 8)
  const forgedPatch = patchRec(rootB, rootB, 'b-forged', 9, mallory)
  const stranger = publishRec('c', 10)
  const records = { rootA, p1, p2, note, forgedWithdrawal, rootB, withdrawal, late, forgedPatch, stranger }
  const recorded = [
    { id: 'mem_a', root: rootA.cid, head: p2.cid, category: 'void', preview: 'a', imported: false },
    { id: 'mem_b', root: rootB.cid, head: null, category: 'glitch', preview: 'b', imported: true }
  ]
  return { records, recorded, entries: Object.values(records).map((r) => logEntry(r)) }
}

test('the timeline reaches year 9999: its last bucket has no end, later years are not dated', () => {
  const t = buildTimeline({
    days: [{ day: '9999-12-15', category: 'void', count: 1 }, { day: '+10000-01', category: 'void', count: 1 }, { day: '9999-06-01', category: 'void', count: 1 }],
    events: [],
    bucket: 'month'
  })
  assert.equal(t.total, 2)
  assert.deepEqual(t.buckets.at(-1), { start: '9999-12-01', end: null, total: 1, categories: { void: 1 }, events: {} })
  const years = buildTimeline({ days: [{ day: '9999-12-15', category: 'void', count: 1 }], events: [], bucket: 'year' })
  assert.equal(years.buckets[0].end, null)
})

test('an open-ended date scope stops where four-digit years do', () => {
  const { where } = scopeWhere({ category: null, from: '9999-12-01', to: null })
  assert.ok(where.includes(`${utcInstant('m')} >= datetime($scopeFrom) AND ${utcInstant('m')} < datetime({year: 10000, month: 1, day: 1, timezone: 'UTC'})`))
  assert.doesNotMatch(scopeWhere({ category: 'void', from: null, to: null }).where, /10000/)
})

test('record events follow the lineage: the author\'s versions, withdrawal and notes; nothing a stranger signs but notes', () => {
  const { records: r, recorded, entries } = recordFixture()
  const held = new Map(Object.values(r).map((x) => [x.cid, x.record]))
  const events = recordEvents(entries, (cid) => held.get(cid) ?? null, recorded)
  const name = new Map(Object.entries(r).map(([k, x]) => [x.cid, k]))
  assert.deepEqual(events.map((e) => [name.get(e.cid), e.kind, e.memoryId, e.status ?? null]), [
    ['rootA', 'publish', 'mem_a', 'superseded'],
    ['p1', 'patch', 'mem_a', 'superseded'],
    ['p2', 'patch', 'mem_a', 'current'],
    ['note', 'note', 'mem_a', null],
    ['rootB', 'publish', 'mem_b', 'current'],
    ['withdrawal', 'withdraw', 'mem_b', null]
  ], 'the stranger\'s withdrawal and patch and the patch after the withdrawal are not events')
  assert.equal(events[2].replaces, r.p1.cid)
  assert.equal(events[3].author, mallory.author, 'a note carries its signer')
  assert.equal(events[3].byAuthor, false)
  assert.equal(events[4].imported, true)
  assert.equal(events[0].at, stamp(1), 'dated when the record reached this server')

  // A record that cannot be read leaves out what rests on it; a root that cannot be read, its lineage
  const missing = recordEvents(entries, (cid) => (cid === r.rootA.cid ? null : held.get(cid) ?? null), recorded)
  assert.deepEqual([...new Set(missing.map((e) => e.memoryId))], ['mem_b'])
})

test('the timeline reads and verifies each held record once, and skips one that does not verify', async () => {
  const { records: r, recorded, entries } = recordFixture()
  const bytesOf = new Map(Object.values(r).map((x) => [x.cid, Buffer.from(x.bytes)]))
  bytesOf.set(r.p2.cid, Buffer.from(JSON.stringify({ ...r.p2.record, note: 'tampered' })))
  let reads = 0
  const store = {
    list: async () => entries,
    get: async (cid) => {
      reads++
      if (!bytesOf.has(cid)) throw Object.assign(new Error('gone'), { code: 'ENOENT' })
      return { bytes: bytesOf.get(cid), record: JSON.parse(bytesOf.get(cid)), origin: 'own' }
    }
  }
  const db = stubDb({ reads: { 'AS day': [], 'm.mergedAt IS NOT NULL': [], 'm.recordRoot IS NOT NULL': recorded } })
  const views = createMemoryGraphViews({ db, recordStore: () => store })
  const t = await views.timeline({})
  const kinds = t.events.map((e) => [e.kind, e.status ?? null]).sort()
  assert.deepEqual(kinds, [['patch', 'current'], ['publish', 'current'], ['publish', 'superseded'], ['withdraw', null]].sort(),
    'the tampered patch is left out, so the note on it and its place as current go with it')
  const first = reads
  assert.equal(first, entries.length - 1, 'the stranger root no memory points at is not read')
  await views.timeline({})
  assert.equal(reads - first, 1, 'only the record that failed is read again')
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

test('clusters read only the newest memories, share one run between callers and reuse it until the memories change', async () => {
  const rows = clusterFixture(2, 6)
  let release
  const gate = new Promise((resolve) => { release = resolve })
  let fingerprintRows = rows.map((r) => ({ id: r.id, model: null, size: r.embedding.length, first: r.embedding[0], last: r.embedding.at(-1), category: r.category, tags: r.tags, preview: r.preview }))
  const db = stubDb({
    reads: {
      'AS first': () => fingerprintRows,
      'm.embedding AS embedding': async () => { await gate; return rows }
    }
  })
  const views = createMemoryGraphViews({ db })
  const embeddingReads = () => db.calls.filter((c) => c.cypher.includes('m.embedding AS embedding')).length
  const first = views.clusters({ k: 2, limit: 100 })
  const second = views.clusters({ k: 2, limit: 100 })
  release()
  const [a, b] = await Promise.all([first, second])
  assert.equal(a, b)
  assert.equal(embeddingReads(), 1)
  for (const { cypher, params } of db.calls) {
    assert.match(cypher, /ORDER BY m\.timestamp DESC LIMIT \$limit/)
    assert.equal(num(params.limit), 100)
  }
  assert.doesNotMatch(db.calls[0].cypher, /m\.embedding AS/, 'the fingerprint does not read embeddings')
  assert.equal(a.limit, 100)
  assert.equal(a.k, 2)

  assert.equal(await views.clusters({ k: 2, limit: 100 }), a, 'unchanged memories: the cached answer')
  assert.equal(embeddingReads(), 1)
  await views.clusters({ k: 3, limit: 100 })
  assert.equal(embeddingReads(), 2, 'another k is another clustering')

  fingerprintRows = fingerprintRows.map((r, i) => (i ? r : { ...r, first: r.first + 0.5 })) // re-embedded
  const fresh = await views.clusters({ k: 2, limit: 100 })
  assert.notEqual(fresh, a)
  assert.equal(embeddingReads(), 3, 'a changed embedding clusters again')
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
  // Entities (ADR 0021) are not steps of this graph, and a link the owner revoked is never followed
  assert.match(db.calls[1].cypher, /all\(n IN nodes\(p\) WHERE n:Memory OR n:User\)/)
  assert.match(db.calls[1].cypher, /all\(r IN relationships\(p\) WHERE r\.revokedAt IS NULL\)/)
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

// ---------- overview ----------

test('the overview groups by category, keeps the largest groups and folds links both ways', () => {
  const groupRows = [
    { key: 'void', count: neo4jDriver.int(10), first: '2026-01-01T00:00:00Z', last: '2026-03-01T00:00:00Z' },
    { key: 'glitch', count: neo4jDriver.int(5), first: '2026-02-01T00:00:00Z', last: '2026-02-02T00:00:00Z' },
    ...Array.from({ length: MAX_OVERVIEW_GROUPS }, (_, i) => ({ key: `tiny${String(i).padStart(3, '0')}`, count: 1 }))
  ]
  const linkRows = [
    { x: 'void', y: 'glitch', count: neo4jDriver.int(3) },
    { x: 'glitch', y: 'void', count: neo4jDriver.int(2) },
    { x: 'void', y: 'void', count: 7 },
    { x: 'void', y: 'tiny119', count: 1 } // tiny119 is not kept
  ]
  const o = buildOverview({ by: 'category', groupRows, linkRows })
  assert.equal(o.groups.length, MAX_OVERVIEW_GROUPS)
  assert.deepEqual(o.groups.slice(0, 2).map((g) => [g.id, g.count, g.internal]), [['void', 10, 7], ['glitch', 5, 0]])
  assert.deepEqual(o.groups[0].scope, { category: 'void', from: null, to: null })
  assert.deepEqual(o.others, { groups: 2, memories: 2 })
  assert.equal(o.total, 15 + MAX_OVERVIEW_GROUPS)
  assert.deepEqual(o.links, [{ source: 'glitch', target: 'void', count: 5 }])
})

test('period groups run oldest first and open their month or year', () => {
  const o = buildOverview({
    by: 'period',
    unit: 'month',
    groupRows: [{ key: '2026-12', count: 2 }, { key: '2026-11', count: 1 }, { key: null, count: 4 }, { key: 'bad', count: 1 }],
    linkRows: [{ x: '2026-12', y: '2026-11', count: 1 }]
  })
  assert.deepEqual(o.groups.map((g) => [g.id, g.scope]), [
    ['2026-11', { category: null, from: '2026-11-01', to: '2026-12-01' }],
    ['2026-12', { category: null, from: '2026-12-01', to: '2027-01-01' }]
  ])
  assert.equal(o.unit, 'month')
  assert.equal(o.links[0].count, 1)
  const years = buildOverview({ by: 'period', unit: 'year', groupRows: [{ key: '2025', count: 1 }], linkRows: [] })
  assert.deepEqual(years.groups[0].scope, { category: null, from: '2025-01-01', to: '2026-01-01' })
})

test('the overview service aggregates in Cypher, moves to years when months do not fit, and reuses its links', async () => {
  const months = Array.from({ length: MAX_OVERVIEW_GROUPS + 1 }, (_, i) => {
    const year = 2000 + Math.floor(i / 12)
    return { key: `${year}-${String((i % 12) + 1).padStart(2, '0')}`, count: 1, first: `${year}-01-05T00:00:00Z[UTC]`, last: `${year}-12-05T00:00:00Z[UTC]` }
  })
  let relationships = 2
  const db = stubDb({
    reads: {
      'count(r) AS count': () => [{ count: neo4jDriver.int(relationships) }],
      'left(toString(at), 7) AS key': () => [...months, { key: null, count: 3, first: null, last: null }],
      '$keyLength': (params) => {
        assert.equal(num(params.keyLength), 4)
        return [{ x: '2000', y: '2001', count: 2 }]
      },
      'AS key, count(m)': [{ key: 'void', count: 3 }],
      '$uncategorized': [{ x: 'void', y: 'void', count: 1 }]
    }
  })
  const views = createMemoryGraphViews({ db })
  const linkReads = () => db.calls.filter((c) => /\(a:Memory\)-\[:RELATES_TO\]/.test(c.cypher)).length
  const periods = await views.overview({ by: 'period' })
  assert.equal(periods.unit, 'year')
  assert.equal(periods.groups.length, 11)
  assert.equal(periods.groups[0].count, 12)
  assert.equal(periods.groups[0].first, '2000-01-05T00:00:00Z', 'dates are ISO 8601, without the zone name')
  assert.equal(periods.undated, 3, 'memories with no readable date are counted, not grouped')
  assert.equal(periods.total, MAX_OVERVIEW_GROUPS + 1 + 3)
  assert.deepEqual(periods.links, [{ source: '2000', target: '2001', count: 2 }])
  const categories = await views.overview({ by: 'category' })
  assert.deepEqual(categories.groups.map((g) => [g.id, g.internal]), [['void', 1]])
  for (const { cypher, params } of db.calls) {
    assert.doesNotMatch(cypher, /embedding|RETURN m(?![.\w])|datetime\(toString/)
    if (/\(a:Memory\)-\[:RELATES_TO\]/.test(cypher)) assert.equal(num(params.maxRows), 20000)
  }

  // Unchanged groups and relationship count: the links are not counted again
  assert.equal(linkReads(), 2)
  assert.equal(await views.overview({ by: 'period' }), periods)
  assert.equal(linkReads(), 2)
  relationships = 3
  assert.notEqual(await views.overview({ by: 'period' }), periods)
  assert.equal(linkReads(), 3)

  // Callers at the same time share one run
  const [a, b] = await Promise.all([views.overview({ by: 'category' }), views.overview({ by: 'category' })])
  assert.equal(a, b)
})

test('every group the overview offers opens: year 9999 is open ended, overlong categories are counted aside', () => {
  const periods = buildOverview({ by: 'period', unit: 'month', groupRows: [{ key: '9999-12', count: 1 }, { key: '+10000-', count: 2 }], linkRows: [] })
  assert.deepEqual(periods.groups[0].scope, { category: null, from: '9999-12-01', to: null })
  assert.equal(periods.undated, 2)
  assert.deepEqual(parseGraphScope(graphScopeQuery(periods.groups[0].scope)), periods.groups[0].scope)
  const years = buildOverview({ by: 'period', unit: 'year', groupRows: [{ key: '9999', count: 1 }, { key: '0000', count: 1 }], linkRows: [] })
  assert.deepEqual(years.groups.map((g) => g.scope), [
    { category: null, from: '0000-01-01', to: '0001-01-01' },
    { category: null, from: '9999-01-01', to: null }
  ])
  for (const g of years.groups) assert.deepEqual(parseGraphScope(graphScopeQuery(g.scope)), g.scope)

  const long = 'x'.repeat(MAX_CATEGORY_LENGTH + 1)
  const categories = buildOverview({ by: 'category', groupRows: [{ key: 'void', count: 2 }, { key: long, count: 5 }, { key: 'x'.repeat(MAX_CATEGORY_LENGTH), count: 1 }], linkRows: [] })
  assert.deepEqual(categories.groups.map((g) => g.id.length), [4, MAX_CATEGORY_LENGTH])
  assert.deepEqual(categories.others, { groups: 1, memories: 5 })
  for (const g of categories.groups) assert.deepEqual(parseGraphScope(graphScopeQuery(g.scope)), g.scope)
})

test('clusters read only the memories of their scope', async () => {
  const rows = clusterFixture(2, 6)
  const db = stubDb({ reads: { 'AS first': [], 'm.embedding AS embedding': rows } })
  const views = createMemoryGraphViews({ db })
  const scope = { category: 'void', from: '2026-01-01', to: null }
  const result = await views.clusters({ k: 2, limit: 50, scope })
  assert.deepEqual(result.scope, scope)
  for (const { cypher, params } of db.calls) {
    assert.ok(cypher.includes(`WHERE coalesce(m.category, 'uncategorized') = $scopeCategory AND ${utcInstant('m')} >= datetime($scopeFrom)`))
    assert.match(cypher, /timezone: 'UTC'\}\)\s+WITH m ORDER BY/, 'the scope filters before the newest are taken')
    assert.equal(params.scopeCategory, 'void')
  }
  await views.clusters({ k: 2, limit: 50, scope: null })
  assert.equal(db.calls.filter((c) => c.cypher.includes('m.embedding AS embedding')).length, 2, 'another scope is another clustering')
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
      overview: record('overview', { by: 'category', groups: [], links: [] }),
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
  assert.equal((await get('/?limit=100&category=void&from=2026-01-01&to=2026-02-01')).status, 200)
  assert.deepEqual(calls.map((c) => c.args[0]), [
    { limit: 2000, scope: null },
    { limit: 5000, scope: null },
    { limit: 100, scope: { category: 'void', from: '2026-01-01', to: '2026-02-01' } }
  ])
  for (const route of ['/?limit=5001', '/?from=2026-13-01', '/?from=2026-02-01&to=2026-01-01', `/?category=${'x'.repeat(1001)}`, '/?category=a&category=b']) {
    assert.equal((await get(route)).status, 400, route)
  }

  assert.equal((await get('/overview?by=period')).status, 200)
  assert.deepEqual(calls.at(-1), { name: 'overview', args: [{ by: 'period' }] })
  assert.equal((await get('/overview')).status, 200)
  assert.deepEqual(calls.at(-1), { name: 'overview', args: [{ by: 'category' }] })

  const timeline = await get('/timeline?bucket=month&from=2026-01-01')
  assert.equal(timeline.status, 200)
  assert.equal(timeline.body.success, true)
  assert.deepEqual(calls.at(-1), { name: 'timeline', args: [{ bucket: 'month', from: '2026-01-01', to: null }] })

  assert.equal((await get('/clusters?k=6')).status, 200)
  assert.deepEqual(calls.at(-1), { name: 'clusters', args: [{ k: 6, limit: 2000, scope: { category: null, from: null, to: null } }] })
  assert.equal((await get('/clusters?category=void&limit=5000')).status, 200)
  assert.deepEqual(calls.at(-1).args[0].scope, { category: 'void', from: null, to: null })
  assert.equal((await get('/path?from=a&to=b')).status, 200)
  assert.deepEqual(calls.at(-1), { name: 'path', args: [{ from: 'a', to: 'b', maxDepth: 6 }] })

  const before = calls.length
  for (const route of ['/timeline?bucket=hour', '/clusters?k=99', '/clusters?to=2026-1-1', '/path?from=a', '/path?from=a&to=a', '/overview?by=topic']) {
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

test('the graph view leaves out links the owner revoked, and Entity nodes (ADR 0021)', async () => {
  const { Neo4jService } = require('../../server/services/neo4j-service')
  const calls = []
  const service = Object.create(Neo4jService.prototype)
  service.read = async (cypher, params) => { calls.push({ cypher, params }); return [] }
  await service.getGraphData(10)
  assert.match(calls[0].cypher, /OPTIONAL MATCH \(m\)-\[r:RELATES_TO\|MENTIONS\]->\(target\) WHERE r\.revokedAt IS NULL/)
  assert.match(calls[0].cypher, /CASE WHEN target:Memory OR target:User THEN/)
})

test('a new memory records when this server received it', async () => {
  const { Neo4jService } = require('../../server/services/neo4j-service')
  const calls = []
  const service = Object.create(Neo4jService.prototype)
  service.write = async (cypher, params) => { calls.push({ cypher, params }); return [{ m: { properties: params } }] }
  await service.createMemory({ id: 'mem_1', content: { text: 'x' }, timestamp: '2099-01-01T00:00:00Z', source: 'federation' })
  assert.match(calls[0].cypher, /SET m\.receivedAt = datetime\(\)/)
  assert.equal(calls[0].params.timestamp, '2099-01-01T00:00:00Z', 'the sender\'s date is kept as it was')
})
