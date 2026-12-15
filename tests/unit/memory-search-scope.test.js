// Scoped recall on every hybrid search path: vector index, full-text index and the in-process cosine
// fallback. Each path filters by scope inside its Cypher, and the results are filtered again in the server
// so a scoped memory cannot leak even if a query came back unfiltered.
const test = require('node:test')
const assert = require('node:assert/strict')

const { createHybridSearch } = require('../../server/services/memory-search')

const SCOPE_PREDICATE = /coalesce\((node|m)\.scope, 'shared'\) IN \$scopes/

// Rows: [id, score or embedding, scope]. `honourFilter` makes the fake behave like Neo4j: when the query
// carries the scope predicate, rows outside $scopes are dropped. Without it every row comes back.
const fakeDb = ({ vector = [], fulltext = [], cosine = [] } = {}, { honourFilter = true } = {}) => {
  const calls = []
  const node = (id, scope, extra = {}) => ({ properties: { id, content: `memory ${id}`, ...(scope && { scope }), ...extra } })
  const keep = (cypher, params) => ([, , scope]) =>
    !honourFilter || !SCOPE_PREDICATE.test(cypher) || params.scopes.includes(scope || 'shared')
  const read = async (cypher, params) => {
    calls.push({ cypher, params })
    if (cypher.includes('db.index.vector.queryNodes')) return vector.filter(keep(cypher, params)).map(([id, score, scope]) => ({ m: node(id, scope), score }))
    if (cypher.includes('db.index.fulltext.queryNodes')) return fulltext.filter(keep(cypher, params)).map(([id, score, scope]) => ({ m: node(id, scope), score }))
    if (cypher.includes('m.embedding IS NOT NULL')) return cosine.filter(keep(cypher, params)).map(([id, embedding, scope]) => ({ m: node(id, scope, { embedding }) }))
    throw new Error(`unexpected cypher: ${cypher}`)
  }
  return { calls, read, write: read }
}

const embedding = {
  isAvailable: async () => true,
  generateEmbedding: async () => [1, 0, 0],
  cosineSimilarity: (a, b) => a.reduce((sum, x, i) => sum + x * b[i], 0)
}
const indexes = (state = {}) => ({
  ready: async () => {},
  status: () => ({ fulltext: true, vectorSupported: true, vectorDimension: 3, ...state }),
  ensureVectorDimension: async () => {}
})
const silent = () => {}
const idsOf = (out) => out.results.map(r => r.memory.properties.id).sort()

const rows = {
  vector: [['shared-v', 0.9], ['work-v', 0.95, 'space:work'], ['home-v', 0.99, 'space:home']],
  fulltext: [['shared-t', 3], ['work-t', 4, 'space:work'], ['ana-t', 5, 'person:ana']],
  cosine: [['shared-c', [1, 0, 0]], ['work-c', [1, 0, 0], 'space:work'], ['home-c', [1, 0, 0], 'space:home']]
}

test('vector path: the index query filters by scope and passes the active scopes', async () => {
  const db = fakeDb({ vector: rows.vector })
  const out = await createHybridSearch({ db, embedding, indexes: indexes({ fulltext: false }), log: silent })
    .search('x', { scopes: ['shared', 'space:work'] })
  const call = db.calls.find(c => c.cypher.includes('db.index.vector.queryNodes'))
  assert.match(call.cypher, /YIELD node, score\s+WHERE coalesce\(node\.scope, 'shared'\) IN \$scopes/)
  assert.deepEqual(call.params.scopes, ['shared', 'space:work'])
  assert.deepEqual(idsOf(out), ['shared-v', 'work-v'])
})

test('full-text path: the index query filters by scope before its LIMIT', async () => {
  const db = fakeDb({ fulltext: rows.fulltext })
  const out = await createHybridSearch({ db, embedding: { ...embedding, isAvailable: async () => false }, indexes: indexes(), log: silent })
    .search('x', { scopes: ['shared', 'person:ana'] })
  const call = db.calls.find(c => c.cypher.includes('db.index.fulltext.queryNodes'))
  assert.match(call.cypher, /WHERE coalesce\(node\.scope, 'shared'\) IN \$scopes[\s\S]*LIMIT \$candidates/)
  assert.deepEqual(call.params.scopes, ['shared', 'person:ana'])
  assert.deepEqual(idsOf(out), ['ana-t', 'shared-t'])
})

test('in-process fallback: the embedding scan filters by scope', async () => {
  const db = fakeDb({ cosine: rows.cosine })
  const out = await createHybridSearch({ db, embedding, indexes: indexes({ fulltext: false, vectorSupported: false }), log: silent })
    .search('x', { scopes: ['shared', 'space:work'] })
  const call = db.calls.find(c => c.cypher.includes('m.embedding IS NOT NULL'))
  assert.match(call.cypher, /coalesce\(m\.scope, 'shared'\) IN \$scopes/)
  assert.deepEqual(call.params.scopes, ['shared', 'space:work'])
  assert.deepEqual(idsOf(out), ['shared-c', 'work-c'])
})

test('with no scopes named, every path returns shared memories only', async () => {
  const db = fakeDb(rows)
  const out = await createHybridSearch({ db, embedding, indexes: indexes(), log: silent }).search('x')
  for (const call of db.calls) assert.deepEqual(call.params.scopes, ['shared'])
  assert.deepEqual(idsOf(out), ['shared-t', 'shared-v'])

  const fallbackDb = fakeDb(rows)
  const fallback = await createHybridSearch({ db: fallbackDb, embedding, indexes: indexes({ vectorSupported: false }), log: silent }).search('x')
  assert.deepEqual(idsOf(fallback), ['shared-c', 'shared-t'])
})

test('a query that comes back unfiltered still cannot leak a scoped memory (vector, text, fallback)', async () => {
  const leaky = fakeDb(rows, { honourFilter: false })
  const out = await createHybridSearch({ db: leaky, embedding, indexes: indexes(), log: silent }).search('x', { scopes: ['shared', 'space:work'] })
  assert.deepEqual(idsOf(out), ['shared-t', 'shared-v', 'work-t', 'work-v'])

  const leakyFallback = fakeDb(rows, { honourFilter: false })
  const fallback = await createHybridSearch({ db: leakyFallback, embedding, indexes: indexes({ vectorSupported: false }), log: silent })
    .search('x', { scopes: ['shared'] })
  assert.deepEqual(idsOf(fallback), ['shared-c', 'shared-t'])
})

test('search rejects invalid scopes before querying', async () => {
  const db = fakeDb(rows)
  const search = createHybridSearch({ db, embedding, indexes: indexes(), log: silent })
  await assert.rejects(search.search('x', { scopes: ['space:work', 'DROP'] }), (err) => err.status === 400)
  assert.equal(db.calls.length, 0)
})

// ---------- withdrawn imported memories ----------

const WITHDRAWN_PREDICATE = /\(\$withdrawn OR NOT \(coalesce\((node|m)\.source, ''\) = 'record' AND \(\((node|m)\.recordWithdrawnAt IS NOT NULL AND (node|m)\.recordKeptAt IS NULL\) OR \((node|m)\.canonRemovedAt IS NOT NULL AND coalesce\((node|m)\.scope, ''\) STARTS WITH 'canon:'\)\)\)\)/
const at = '2026-12-11T00:00:05.000Z'
const goneProps = { source: 'record', recordWithdrawnAt: at }

// Answers every path with a withdrawn import and an own memory; with `honour` it applies the predicate the way
// Neo4j would (dropping the withdrawn import when $withdrawn is false).
const withdrawnDb = ({ honour = true } = {}) => {
  const calls = []
  const rowsFor = (cypher, params) => {
    const all = [{ id: 'gone', ...goneProps }, { id: 'kept', ...goneProps, recordKeptAt: at }, { id: 'own' }]
    return honour && WITHDRAWN_PREDICATE.test(cypher) && params.withdrawn === false
      ? all.filter(p => p.id !== 'gone')
      : all
  }
  const read = async (cypher, params) => {
    calls.push({ cypher, params })
    const rows = rowsFor(cypher, params)
    if (cypher.includes('m.embedding IS NOT NULL')) return rows.map(p => ({ m: { properties: { ...p, embedding: [1, 0, 0] } } }))
    return rows.map((p, i) => ({ m: { properties: p }, score: 0.9 - i / 10 }))
  }
  return { calls, read, write: read }
}

for (const [path, state, marker] of [
  ['vector', { fulltext: false }, 'db.index.vector.queryNodes'],
  ['full-text', {}, 'db.index.fulltext.queryNodes'],
  ['in-process', { fulltext: false, vectorSupported: false }, 'm.embedding IS NOT NULL']
]) {
  test(`${path} path: withdrawn: false leaves withdrawn imports out in the query; the default keeps them`, async () => {
    const emb = path === 'full-text' ? { ...embedding, isAvailable: async () => false } : embedding
    const db = withdrawnDb()
    const recall = await createHybridSearch({ db, embedding: emb, indexes: indexes(state), log: silent }).search('x', { withdrawn: false })
    const call = db.calls.find(c => c.cypher.includes(marker))
    assert.match(call.cypher, WITHDRAWN_PREDICATE)
    assert.equal(call.params.withdrawn, false)
    assert.deepEqual(idsOf(recall), ['kept', 'own'])

    const all = await createHybridSearch({ db: withdrawnDb(), embedding: emb, indexes: indexes(state), log: silent }).search('x')
    assert.deepEqual(idsOf(all), ['gone', 'kept', 'own'], 'the owner\'s search still finds them')
  })
}

test('a withdrawn import that a query returns anyway is dropped when withdrawn: false', async () => {
  const out = await createHybridSearch({ db: withdrawnDb({ honour: false }), embedding, indexes: indexes(), log: silent })
    .search('x', { withdrawn: false })
  assert.deepEqual(idsOf(out), ['kept', 'own'])
})

test('only: true searches the named scopes alone, without shared memories', async () => {
  const db = fakeDb({ vector: rows.vector, fulltext: rows.fulltext })
  const search = createHybridSearch({ db, embedding, indexes: indexes(), log: silent })
  const out = await search.search('x', { scopes: ['space:work'], only: true })
  for (const call of db.calls) assert.deepEqual(call.params.scopes, ['space:work'])
  assert.deepEqual(idsOf(out), ['work-t', 'work-v'])
  await assert.rejects(search.search('x', { scopes: [], only: true }), (err) => err.status === 400)
  await assert.rejects(search.search('x', { scopes: ['bogus'], only: true }), (err) => err.status === 400)
})
