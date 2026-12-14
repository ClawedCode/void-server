// Hybrid memory search: reciprocal rank fusion, Lucene escaping, provenance and the fallbacks.
const test = require('node:test')
const assert = require('node:assert/strict')

const {
  reciprocalRankFusion,
  graphQuery,
  escapeLucene,
  buildFulltextQuery,
  scoreToCosine,
  resolveRrfK,
  createHybridSearch,
  DEFAULT_RRF_K
} = require('../../server/services/memory-search')
const { VECTOR_INDEX_NAME, FULLTEXT_INDEX_NAME } = require('../../server/services/memory-indexes')
const { fakeEmbed, createFakeEmbeddingService } = require('./helpers/fake-embedder')

const hits = (...ids) => ids.map((id, i) => ({ id, score: 1 - i / 10 }))

test('RRF sums 1/(k + rank) across lists with 1-based ranks', () => {
  const fused = reciprocalRankFusion({ vector: hits('a', 'b'), fulltext: hits('b', 'c') }, { k: 60 })
  const byId = Object.fromEntries(fused.map(r => [r.id, r.provenance.fusedScore]))
  assert.equal(byId.a, 1 / 61)
  assert.equal(byId.b, 1 / 62 + 1 / 61)
  assert.equal(byId.c, 1 / 62)
  assert.deepEqual(fused.map(r => r.id), ['b', 'a', 'c'])
})

test('RRF default k is 60 and k changes the scores', () => {
  assert.equal(DEFAULT_RRF_K, 60)
  const [def] = reciprocalRankFusion({ vector: hits('a') })
  assert.equal(def.provenance.fusedScore, 1 / 61)
  const [small] = reciprocalRankFusion({ vector: hits('a') }, { k: 0 })
  assert.equal(small.provenance.fusedScore, 1)
})

test('RRF ties break by best single rank, then by id, so order is deterministic', () => {
  // a is vector #1, c is text #1: equal fused scores; b is vector #2, d is text #2
  const fused = reciprocalRankFusion({ vector: hits('c', 'b'), fulltext: hits('a', 'd') })
  assert.equal(fused[0].provenance.fusedScore, fused[1].provenance.fusedScore)
  assert.deepEqual(fused.map(r => r.id), ['a', 'c', 'b', 'd'])
})

test('RRF counts only the first appearance of an id within one list', () => {
  const fused = reciprocalRankFusion({ fulltext: [{ id: 'a', score: 3 }, { id: 'a', score: 2 }, { id: 'b', score: 1 }] })
  assert.equal(fused.find(r => r.id === 'a').provenance.fusedScore, 1 / 61)
  assert.equal(fused.find(r => r.id === 'b').provenance.textRank, 3)
})

test('RRF rejects a negative or non-numeric k', () => {
  assert.throws(() => reciprocalRankFusion({}, { k: -1 }), /k/)
  assert.throws(() => reciprocalRankFusion({}, { k: 'x' }), /k/)
})

test('provenance names every list a result came from, with ranks and scores', () => {
  const fused = reciprocalRankFusion({
    vector: [{ id: 'a', score: 0.9 }, { id: 'b', score: 0.8 }],
    fulltext: [{ id: 'b', score: 4.2 }]
  })
  const noGraph = { graphRank: null, graphScore: null, graphVia: null }
  assert.deepEqual(fused.find(r => r.id === 'b').provenance, {
    sources: ['vector', 'fulltext'], vectorRank: 2, vectorScore: 0.8, textRank: 1, textScore: 4.2, ...noGraph, fusedScore: 1 / 62 + 1 / 61
  })
  assert.deepEqual(fused.find(r => r.id === 'a').provenance, {
    sources: ['vector'], vectorRank: 1, vectorScore: 0.9, textRank: null, textScore: null, ...noGraph, fusedScore: 1 / 61
  })
})

test('escapeLucene backslash-escapes every query-syntax character', () => {
  const special = '+-&|!(){}[]^"~*?:\\/'
  assert.equal(escapeLucene(special), special.split('').map(c => `\\${c}`).join(''))
  assert.equal(escapeLucene('a && b || c'), 'a \\&\\& b \\|\\| c')
  assert.equal(escapeLucene('plain words'), 'plain words')
})

test('escapeLucene defuses the AND, OR and NOT operators', () => {
  assert.equal(escapeLucene('cats AND dogs OR NOT birds'), 'cats and dogs or not birds')
  assert.equal(escapeLucene('ANDROID'), 'ANDROID')
})

test('buildFulltextQuery escapes, drops empty input and caps the term count', () => {
  assert.equal(buildFulltextQuery('  '), null)
  assert.equal(buildFulltextQuery(null), null)
  assert.equal(buildFulltextQuery('what is "void"?'), 'what is \\"void\\"\\?')
  const long = Array.from({ length: 200 }, (_, i) => `w${i}`).join(' ')
  assert.equal(buildFulltextQuery(long).split(' ').length, 64)
})

test('scoreToCosine undoes the index score normalisation (1 + cos) / 2', () => {
  assert.equal(scoreToCosine(1), 1)
  assert.equal(scoreToCosine(0.5), 0)
  assert.equal(scoreToCosine(0.9), 0.8)
})

test('resolveRrfK reads MEMORY_RRF_K and rejects bad values loudly', () => {
  const logs = []
  assert.equal(resolveRrfK({}), 60)
  assert.equal(resolveRrfK({ MEMORY_RRF_K: '20' }), 20)
  assert.equal(resolveRrfK({ MEMORY_RRF_K: 'nope' }, (m) => logs.push(m)), 60)
  assert.match(logs[0], /MEMORY_RRF_K/)
})

// ---------- search orchestration with fakes ----------

const node = (id, extra = {}) => ({ properties: { id, content: `memory ${id}`, ...extra } })

// A fake db that answers by the procedure a query calls.
const fakeDb = ({ vector = [], fulltext = [], cosine = [] } = {}) => {
  const calls = []
  const answer = (cypher, params) => {
    calls.push({ cypher, params })
    if (cypher.includes('db.index.vector.queryNodes')) return vector.map(([id, score]) => ({ m: node(id), score }))
    if (cypher.includes('db.index.fulltext.queryNodes')) return fulltext.map(([id, score]) => ({ m: node(id), score }))
    if (cypher.includes('m.embedding IS NOT NULL')) return cosine.map(([id, embedding]) => ({ m: node(id, { embedding }) }))
    throw new Error(`unexpected cypher: ${cypher}`)
  }
  return { calls, read: async (c, p) => answer(c, p), write: async (c, p) => answer(c, p) }
}

const fakeEmbedding = (vec) => ({
  isAvailable: async () => vec !== null,
  generateEmbedding: async () => vec,
  cosineSimilarity: (a, b) => {
    let dot = 0; let na = 0; let nb = 0
    a.forEach((x, i) => { dot += x * b[i]; na += x * x; nb += b[i] * b[i] })
    return dot / (Math.sqrt(na) * Math.sqrt(nb))
  }
})

const fakeIndexes = (state) => {
  const requested = []
  return {
    requested,
    ready: async () => {},
    status: () => ({ fulltext: true, vectorSupported: true, vectorDimension: 3, ...state }),
    ensureVectorDimension: async (dim) => { requested.push(dim) }
  }
}

const silent = () => {}

test('hybrid search queries both indexes by name and fuses the results', async () => {
  const db = fakeDb({ vector: [['a', 0.95], ['b', 0.9]], fulltext: [['b', 5], ['c', 2]] })
  const search = createHybridSearch({ db, embedding: fakeEmbedding([1, 0, 0]), indexes: fakeIndexes(), log: silent })
  const out = await search.search('void cats', { limit: 10 })
  assert.equal(out.mode, 'hybrid')
  assert.deepEqual(out.notes, [])
  assert.equal(out.k, 60)
  assert.deepEqual(out.results.map(r => r.memory.properties.id), ['b', 'a', 'c'])
  const b = out.results[0].provenance
  assert.deepEqual(b.sources, ['vector', 'fulltext'])
  assert.equal(b.vectorRank, 2)
  assert.ok(Math.abs(b.vectorScore - 0.8) < 1e-9, 'vector score reported as cosine similarity')
  assert.equal(b.textRank, 1)
  assert.equal(b.textScore, 5)
  const vectorCall = db.calls.find(c => c.cypher.includes('db.index.vector.queryNodes'))
  assert.equal(vectorCall.params.indexName, VECTOR_INDEX_NAME)
  assert.deepEqual(vectorCall.params.embedding, [1, 0, 0])
  const textCall = db.calls.find(c => c.cypher.includes('db.index.fulltext.queryNodes'))
  assert.equal(textCall.params.indexName, FULLTEXT_INDEX_NAME)
  assert.equal(textCall.params.query, 'void cats')
})

test('search never sends embeddings back: nodes are projected without them', async () => {
  const db = fakeDb({ vector: [['a', 0.9]], fulltext: [] })
  const search = createHybridSearch({ db, embedding: fakeEmbedding([1, 0, 0]), indexes: fakeIndexes(), log: silent })
  await search.search('x')
  for (const c of db.calls) assert.match(c.cypher, /embedding: null/)
})

test('with no embedding (Ollama down) search is full-text only and says so', async () => {
  const db = fakeDb({ fulltext: [['c', 2]] })
  const search = createHybridSearch({ db, embedding: fakeEmbedding(null), indexes: fakeIndexes(), log: silent })
  const out = await search.search('cats')
  assert.equal(out.mode, 'fulltext-only')
  assert.deepEqual(out.notes, ['embedding-unavailable'])
  assert.deepEqual(out.results[0].provenance.sources, ['fulltext'])
  assert.ok(!db.calls.some(c => c.cypher.includes('db.index.vector')))
})

test('a query embedding that does not arrive in time gives a full-text search instead of a hang', async () => {
  const logs = []
  const db = fakeDb({ vector: [['a', 0.9]], fulltext: [['c', 2]] })
  const stuck = { ...fakeEmbedding([1, 0, 0]), generateEmbedding: () => new Promise(() => {}) }
  const search = createHybridSearch({ db, embedding: stuck, indexes: fakeIndexes(), queryEmbeddingTimeoutMs: 20, log: (m) => logs.push(m) })
  const out = await search.search('cats')
  assert.equal(out.mode, 'fulltext-only')
  assert.deepEqual(out.notes, ['embedding-unavailable'])
  assert.deepEqual(out.results.map(r => r.memory.properties.id), ['c'])
  assert.ok(!db.calls.some(c => c.cypher.includes('db.index.vector')))
  assert.ok(logs.some(l => l.includes('⚠️') && l.includes('20ms')))
})

test('a failing query embedding gives a full-text search, not an error', async () => {
  const logs = []
  const db = fakeDb({ fulltext: [['c', 2]] })
  const failing = { ...fakeEmbedding([1, 0, 0]), generateEmbedding: async () => { throw new Error('fetch failed') } }
  const search = createHybridSearch({ db, embedding: failing, indexes: fakeIndexes(), log: (m) => logs.push(m) })
  const out = await search.search('cats')
  assert.equal(out.mode, 'fulltext-only')
  assert.deepEqual(out.notes, ['embedding-unavailable'])
  assert.ok(logs.some(l => l.includes('fetch failed')))
})

test('without vector index support search falls back to in-process cosine, with a warning', async () => {
  const logs = []
  const db = fakeDb({ fulltext: [['b', 1]], cosine: [['a', [1, 0, 0]], ['b', [0, 1, 0]]] })
  const search = createHybridSearch({
    db, embedding: fakeEmbedding([1, 0, 0]), indexes: fakeIndexes({ vectorSupported: false, vectorDimension: null }), log: (m) => logs.push(m)
  })
  const out = await search.search('cats')
  assert.equal(out.mode, 'hybrid-in-process-vector')
  assert.deepEqual(out.notes, ['vector-index-unsupported'])
  assert.ok(logs.some(l => l.includes('⚠️') && l.includes('cosine')))
  assert.ok(!db.calls.some(c => c.cypher.includes('db.index.vector')))
  const fallbackCall = db.calls.find(c => c.cypher.includes('m.embedding IS NOT NULL'))
  assert.match(fallbackCall.cypher, /size\(m\.embedding\) = \$dimension/)
  assert.equal(fallbackCall.params.dimension, 3)
  const a = out.results.find(r => r.memory.properties.id === 'a')
  assert.equal(a.provenance.vectorRank, 1)
  assert.equal(a.provenance.vectorScore, 1)
  assert.equal(a.memory.properties.embedding, undefined, 'fallback strips embeddings from results')
})

test('a query embedding whose dimension differs from the index is never sent to it', async () => {
  const db = fakeDb({ fulltext: [['c', 2]] })
  const indexes = fakeIndexes({ vectorDimension: 768 })
  const search = createHybridSearch({ db, embedding: fakeEmbedding([1, 0, 0]), indexes, log: silent })
  const out = await search.search('cats')
  assert.equal(out.mode, 'fulltext-only')
  assert.deepEqual(out.notes, ['vector-dimension-mismatch'])
  assert.ok(!db.calls.some(c => c.cypher.includes('db.index.vector')))
  assert.deepEqual(indexes.requested, [3], 'asks the index manager to rebuild for the new dimension')
})

test('a missing vector index (dimension unknown at connect) is created for the query dimension', async () => {
  const db = fakeDb({ fulltext: [] })
  const indexes = fakeIndexes({ vectorDimension: null })
  const search = createHybridSearch({ db, embedding: fakeEmbedding([1, 0, 0]), indexes, log: silent })
  const out = await search.search('cats')
  assert.deepEqual(out.notes, ['vector-index-pending'])
  assert.deepEqual(indexes.requested, [3])
})

test('without a full-text index the text list is skipped and noted', async () => {
  const db = fakeDb({ vector: [['a', 0.9]] })
  const search = createHybridSearch({ db, embedding: fakeEmbedding([1, 0, 0]), indexes: fakeIndexes({ fulltext: false }), log: silent })
  const out = await search.search('cats')
  assert.equal(out.mode, 'vector-only')
  assert.deepEqual(out.notes, ['fulltext-index-unavailable'])
  assert.ok(!db.calls.some(c => c.cypher.includes('fulltext')))
})

test('search honours the limit and passes integer candidate counts', async () => {
  const db = fakeDb({ vector: [['a', 0.9], ['b', 0.8], ['c', 0.7]], fulltext: [['d', 1]] })
  const search = createHybridSearch({ db, embedding: fakeEmbedding([1, 0, 0]), indexes: fakeIndexes(), log: silent })
  const out = await search.search('cats', { limit: 2 })
  assert.equal(out.results.length, 2)
  const vectorCall = db.calls.find(c => c.cypher.includes('db.index.vector.queryNodes'))
  assert.equal(typeof vectorCall.params.candidates.toNumber, 'function', 'driver integer, not a float')
})

test('vector search notes when stored embeddings of another size are left out (re-embed needed)', async () => {
  const db = fakeDb({ vector: [['a', 0.9]], fulltext: [] })
  const indexes = fakeIndexes({ reembedNeeded: { count: 4, dimension: 3, previousDimension: 768 } })
  const out = await createHybridSearch({ db, embedding: fakeEmbedding([1, 0, 0]), indexes, log: silent }).search('cats')
  assert.equal(out.mode, 'hybrid')
  assert.deepEqual(out.notes, ['reembed-needed'])
})

// ---------- vector ranking with the deterministic fake embedder ----------

const DIM = 64
const MEMORIES = {
  sofa: 'cats purring on the warm sofa',
  dog: 'a dog asleep on the sofa',
  tax: 'quarterly tax filing deadline'
}
const stored = Object.entries(MEMORIES).map(([id, content]) => ({ id, content, embedding: fakeEmbed(content, DIM) }))

// Behaves like Neo4j: the vector index scores (1 + cosine) / 2 and returns the best `candidates` nodes; the
// in-process fallback query returns every stored embedding of the query's size.
const graphDb = (embedder) => {
  const read = async (cypher, params) => {
    if (cypher.includes('db.index.vector.queryNodes')) {
      return stored
        .map(m => ({ m: { properties: { id: m.id, content: m.content } }, score: (1 + embedder.cosineSimilarity(params.embedding, m.embedding)) / 2 }))
        .sort((a, b) => b.score - a.score)
        .slice(0, params.candidates.toNumber())
    }
    if (cypher.includes('m.embedding IS NOT NULL')) {
      return stored.filter(m => m.embedding.length === params.dimension).map(m => ({ m: { properties: { ...m } } }))
    }
    throw new Error(`unexpected cypher: ${cypher}`)
  }
  return { read, write: read }
}

for (const [label, state, mode] of [
  ['the vector index', { vectorDimension: DIM }, 'vector-only'],
  ['the in-process fallback', { vectorSupported: false, vectorDimension: null }, 'in-process-vector-only']
]) {
  test(`vector search through ${label} ranks memories by embedding similarity to the query`, async () => {
    const embedder = createFakeEmbeddingService({ dimension: DIM })
    const search = createHybridSearch({ db: graphDb(embedder), embedding: embedder, indexes: fakeIndexes({ fulltext: false, ...state }), log: silent })
    const query = 'purring cats on the sofa'
    const out = await search.search(query, { limit: 3 })
    assert.equal(out.mode, mode)
    assert.deepEqual(out.results.map(r => r.memory.properties.id), ['sofa', 'dog', 'tax'])
    const q = fakeEmbed(query, DIM)
    for (const r of out.results) {
      const expected = embedder.cosineSimilarity(q, fakeEmbed(MEMORIES[r.memory.properties.id], DIM))
      assert.ok(Math.abs(r.provenance.vectorScore - expected) < 1e-9, `${r.memory.properties.id} scored by cosine similarity`)
    }
    const scores = out.results.map(r => r.provenance.vectorScore)
    assert.ok(scores[0] > scores[1] && scores[1] > scores[2], 'strictly decreasing similarity')
  })
}

// ---------- graph traversal ----------

test('weighted RRF counts the graph list at its weight and records where a graph hit came from', () => {
  const via = { id: 'a', hops: 1, relations: ['RELATES_TO'] }
  const fused = reciprocalRankFusion(
    { vector: hits('a'), graph: [{ id: 'n', score: 0.8, via }] },
    { k: 60, weights: { graph: 0.5 } }
  )
  const n = fused.find(r => r.id === 'n')
  assert.equal(n.provenance.fusedScore, 0.5 / 61)
  assert.deepEqual(n.provenance.sources, ['graph'])
  assert.equal(n.provenance.graphRank, 1)
  assert.equal(n.provenance.graphScore, 0.8)
  assert.deepEqual(n.provenance.graphVia, via)
  assert.deepEqual(fused.map(r => r.id), ['a', 'n'], 'a vector #1 outranks a graph #1 at half weight')
  assert.equal(reciprocalRankFusion({ graph: [{ id: 'n', score: 1 }] })[0].provenance.fusedScore, 0, 'graph weighs 0 unless told')
})

test('graphQuery bounds each step per seed and filters every memory on the path', () => {
  const one = graphQuery(1)
  assert.match(one, /UNWIND \$seedIds AS seedId\s+CALL \{\s+WITH seedId/, 'one subquery per seed')
  assert.match(one, /-\[r:RELATES_TO\|CITES\|SUPERSEDES\|CONTRADICTS\]-/, 'single steps, no variable-length path to enumerate')
  assert.match(one, /r\.revokedAt IS NULL/, 'a revoked link is not followed')
  assert.doesNotMatch(one, /\*1\.\./)
  assert.equal(one.match(/LIMIT \$perSeed/g).length, 2, 'the first step and the result are capped per seed')
  assert.doesNotMatch(one, /MATCH \(mid\)/, 'one hop: no second step')
  for (const v of ['s', 'n']) {
    assert.match(one, new RegExp(`coalesce\\(${v}\\.scope, 'shared'\\) IN \\$scopes AND \\(\\$withdrawn OR NOT \\(coalesce\\(${v}\\.source`))
  }
  assert.match(one, /collect\(c\)\[0\] AS best/, 'the best path per (seed, neighbour)')
  assert.match(one, /embedding: null/)

  const two = graphQuery(2)
  assert.match(two, /UNWIND near AS x[\s\S]*MATCH \(mid\)-\[r:RELATES_TO\|CITES\|SUPERSEDES\|CONTRADICTS\]-\(n:Memory\)/, 'the second step starts from the kept first-step neighbours only')
  assert.equal(two.match(/LIMIT \$perSeed/g).length, 3)
  for (const bad of [0, 3, 1.5, '1']) assert.throws(() => graphQuery(bad), RangeError)
})

const GRAPH_ON = () => ({ graph: { enabled: true, hops: 1, seeds: 2, weight: 0.5 } })

// fakeDb plus an answer for the traversal: rows of [seedId, neighbourId, hops, weight, relations]
const graphFakeDb = (lists, graphRows = []) => {
  const db = fakeDb(lists)
  const read = db.read
  db.read = async (cypher, params) => {
    if (cypher.includes('UNWIND $seedIds')) {
      db.calls.push({ cypher, params })
      return graphRows
        .filter(([seed]) => params.seedIds.includes(seed))
        .map(([seedId, id, hops, weight, relations = ['RELATES_TO']]) => ({ seedId, m: node(id), hops: neo4j.int(hops), weight, relations }))
    }
    return read(cypher, params)
  }
  return db
}
const neo4j = require('neo4j-driver')

test('search follows the best results into the graph and can bring in a memory found by no index', async () => {
  const db = graphFakeDb(
    { vector: [['a', 0.95], ['b', 0.9], ['c', 0.85]], fulltext: [['a', 5]] },
    [['a', 'n', 1, 0.8], ['b', 'n', 1, 0.9], ['c', 'never', 1, 1], ['a', 'b', 1, 0.6]]
  )
  const search = createHybridSearch({ db, embedding: fakeEmbedding([1, 0, 0]), indexes: fakeIndexes(), log: silent, settings: GRAPH_ON })
  const out = await search.search('void', { limit: 10, scopes: ['space:work'], withdrawn: false })

  const graphCall = db.calls.find(c => c.cypher.includes('UNWIND $seedIds'))
  assert.deepEqual(graphCall.params.seedIds, ['a', 'b'], 'the top `seeds` first-pass results')
  assert.deepEqual(graphCall.params.scopes, ['shared', 'space:work'])
  assert.equal(graphCall.params.withdrawn, false)
  assert.equal(graphCall.params.perSeed.toNumber(), 20)

  const n = out.results.find(r => r.memory.properties.id === 'n')
  assert.ok(n, 'a graph-only neighbour is a result')
  assert.deepEqual(n.provenance.sources, ['graph'])
  // Reached from a (strength 1, weight 0.8) and from b (strength < 1, weight 0.9): the stronger path is kept
  const strengthB = (1 / 62) / (2 / 61)
  const expected = Math.max(0.8, strengthB * 0.9)
  assert.ok(Math.abs(n.provenance.graphScore - expected) < 1e-12)
  assert.deepEqual(n.provenance.graphVia, { id: 'a', hops: 1, relations: ['RELATES_TO'] })
  assert.equal(out.results.find(r => r.memory.properties.id === 'never'), undefined, 'c was not a seed')
  assert.deepEqual(out.results.find(r => r.memory.properties.id === 'b').provenance.sources, ['vector', 'graph'], 'a seed linked to another seed is reinforced')
  assert.deepEqual(out.weights, { vector: 1, text: 1, graph: 0.5 })
  assert.deepEqual(out.graph, { hops: 1, seeds: 2, neighbours: 2 })
})

test('with the graph off (or at weight 0) no traversal runs and the search reports none', async () => {
  for (const settings of [() => ({ graph: { enabled: false, hops: 1, seeds: 5, weight: 0.5 } }), () => ({ graph: { enabled: true, hops: 1, seeds: 5, weight: 0 } })]) {
    const db = graphFakeDb({ vector: [['a', 0.9]], fulltext: [] }, [['a', 'n', 1, 1]])
    const out = await createHybridSearch({ db, embedding: fakeEmbedding([1, 0, 0]), indexes: fakeIndexes(), log: silent, settings }).search('x')
    assert.ok(!db.calls.some(c => c.cypher.includes('UNWIND $seedIds')))
    assert.equal(out.graph, null)
    assert.equal(out.weights.graph, 0)
  }
})

test('a graph neighbour outside the active scopes is dropped even if the query returned it', async () => {
  const db = graphFakeDb({ vector: [['a', 0.9]], fulltext: [] }, [])
  db.read = (orig => async (cypher, params) => {
    if (cypher.includes('UNWIND $seedIds')) return [{ seedId: 'a', m: node('secret', { scope: 'space:other' }), hops: neo4j.int(1), weight: 1, relations: ['RELATES_TO'] }]
    return orig(cypher, params)
  })(db.read)
  const out = await createHybridSearch({ db, embedding: fakeEmbedding([1, 0, 0]), indexes: fakeIndexes(), log: silent, settings: GRAPH_ON }).search('x')
  assert.deepEqual(out.results.map(r => r.memory.properties.id), ['a'])
})

test('with no first-pass results there is nothing to traverse', async () => {
  const db = graphFakeDb({ vector: [], fulltext: [] })
  const out = await createHybridSearch({ db, embedding: fakeEmbedding([1, 0, 0]), indexes: fakeIndexes(), log: silent, settings: GRAPH_ON }).search('x')
  assert.ok(!db.calls.some(c => c.cypher.includes('UNWIND $seedIds')))
  assert.deepEqual(out.graph, { hops: 1, seeds: 0, neighbours: 0 })
})

// ---------- vectors of another embedding model (#340) ----------

const { sameModel } = require('../../server/services/memory-indexes')

test('sameModel keeps embeddings of the current model or of no known model; unrecorded ones are the legacy model\'s', () => {
  assert.equal(sameModel('node'),
    '($model IS NULL OR coalesce(node.embeddingModel, $legacyModel) IS NULL OR coalesce(node.embeddingModel, $legacyModel) = $model)')
})

test('vector search leaves out memories embedded by another model, and says the vector list is partial', async () => {
  const db = fakeDb({ vector: [['a', 0.95]], fulltext: [['b', 2]] })
  const embedding = { ...fakeEmbedding([1, 0, 0]), modelKey: () => 'embeddinggemma' }
  const indexes = fakeIndexes({ legacyModel: 'nomic-embed-text', reembedNeeded: { count: 4 } })
  const out = await createHybridSearch({ db, embedding, indexes, log: silent }).search('cats')
  const vectorCall = db.calls.find(c => c.cypher.includes('db.index.vector.queryNodes'))
  assert.ok(vectorCall.cypher.includes(sameModel('node')))
  assert.equal(vectorCall.params.model, 'embeddinggemma')
  assert.equal(vectorCall.params.legacyModel, 'nomic-embed-text')
  assert.ok(out.notes.includes('reembed-needed'))
  const textCall = db.calls.find(c => c.cypher.includes('db.index.fulltext.queryNodes'))
  assert.ok(!textCall.cypher.includes('$model'), 'text search still finds them')
})

test('the in-process fallback compares only embeddings of the current model', async () => {
  const db = fakeDb({ cosine: [['a', [1, 0, 0]]] })
  const embedding = { ...fakeEmbedding([1, 0, 0]), modelKey: () => 'nomic-embed-text' }
  await createHybridSearch({ db, embedding, indexes: fakeIndexes({ vectorSupported: false, vectorDimension: null }), log: silent }).search('x')
  const fallbackCall = db.calls.find(c => c.cypher.includes('m.embedding IS NOT NULL'))
  assert.ok(fallbackCall.cypher.includes(sameModel('m')))
  assert.deepEqual([fallbackCall.params.model, fallbackCall.params.legacyModel], ['nomic-embed-text', null])
})

test('right after a switch the vector index is asked for enough neighbours to reach the current model\'s memories', async () => {
  const db = fakeDb({ vector: [] })
  const indexes = fakeIndexes({ legacyModel: 'nomic-embed-text', reembedNeeded: { count: 300 }, indexedCount: 312, otherModelCount: 300 })
  await createHybridSearch({ db, embedding: { ...fakeEmbedding([1, 0, 0]), modelKey: () => 'embeddinggemma' }, indexes, log: silent }).search('x', { limit: 10 })
  const vectorCall = db.calls.find(c => c.cypher.includes('db.index.vector.queryNodes'))
  // 40 candidates (limit 10 · 4), oversampled to 80, scaled by 312/12 = 26: past the cap
  assert.equal(vectorCall.params.candidates.toNumber(), 2000)
})
