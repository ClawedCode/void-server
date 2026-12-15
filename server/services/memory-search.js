/**
 * Hybrid memory search
 *
 * Runs a query against the Neo4j vector index (semantic) and the full-text index (lexical), then
 * merges the two ranked lists with reciprocal rank fusion:
 *
 *   fusedScore(memory) = sum over lists of 1 / (k + rank)      (rank is 1-based, k defaults to 60)
 *
 * Every result carries its provenance: which lists it came from, its rank and score in each, and
 * the fused score. The search as a whole reports a `mode` and `notes` so callers can tell when it
 * ran degraded:
 * - no embedding (embedding model unreachable, or no answer within QUERY_EMBEDDING_TIMEOUT_MS): full-text
 *   only, note `embedding-unavailable`
 * - query embedding size differs from the index: full-text only, note `vector-dimension-mismatch`;
 *   the index is rebuilt for the new size in the background
 * - Neo4j without vector indexes: in-process cosine similarity over stored embeddings (fallback
 *   only; it loads every embedding), note `vector-index-unsupported`
 * - some stored embeddings have another size or come from another model (model changed): the vector list
 *   only covers memories embedded with the current model (memory-indexes.sameModel; another size is not in the
 *   index at all), the rest are found by text only until they are re-embedded, note `reembed-needed`
 *
 * Scoped recall (memory-scope.js): every path returns only `shared` memories and memories whose scope is in
 * the call's active scopes. The filter is part of each Cypher query (vector, full-text and the in-process
 * fallback) and the hits are checked again here, so a scoped memory cannot come back through any path.
 * The vector index picks its nearest neighbours before the filter runs, so it is asked for twice the
 * candidates to leave room for the memories the filter drops.
 *
 * `withdrawn: false` (recall, MCP search) also leaves out imported memories whose record was withdrawn
 * (memory-record-state.isWithdrawnImport) in the same queries, so they do not take a result's place.
 *
 * Graph signal (on unless the recall settings turn it off, memory-retrieval-settings.js): the best `seeds` results
 * of the vector and text fusion are followed `hops` steps along RELATES_TO, CITES, SUPERSEDES and CONTRADICTS (not revoked). Their neighbours, scored by
 * the seed's share of the best fused score times the path's edge scores, form a third ranked list, fused like the
 * other two but counted `weight` times (weighted RRF: weight / (k + rank)). A memory can come in through the graph
 * alone; its provenance says which seed it was reached from, in how many steps and along which relationships.
 * Every memory on a path must pass the same scope and withdrawn filters as a result.
 */

const neo4j = require('neo4j-driver')
const { getNeo4jService } = require('./neo4j-service')
const { getEmbeddingService } = require('./embedding-service')
const { getMemoryIndexes, VECTOR_INDEX_NAME, FULLTEXT_INDEX_NAME, sameModel, modelParams, vectorCandidates } = require('./memory-indexes')
const { activeScopes, onlyScopes, isVisible, scopeFilter } = require('./memory-scope')
const { isWithdrawnImport, notWithdrawnImport } = require('./memory-record-state')
const { getRetrievalSettings } = require('./memory-retrieval-settings')

const DEFAULT_RRF_K = 60
// Graph off: what a search does when no settings are given (tests, callers that want plain hybrid search)
const DEFAULT_SEARCH_SETTINGS = Object.freeze({ graph: Object.freeze({ enabled: false, hops: 1, seeds: 5, weight: 0 }) })
const MAX_QUERY_TERMS = 64
const MIN_CANDIDATES = 20
const VECTOR_OVERSAMPLE = 2

// Lucene query-syntax characters; && and || are covered by escaping & and |.
const LUCENE_SPECIAL = /[+\-&|!(){}[\]^"~*?:\\/]/g

const escapeLucene = (text) => String(text)
  .replace(LUCENE_SPECIAL, (c) => `\\${c}`)
  .replace(/\b(AND|OR|NOT)\b/g, (w) => w.toLowerCase())

// Free text -> a safe Lucene query: escaped terms joined by spaces (the index ORs them).
const buildFulltextQuery = (text) => {
  if (typeof text !== 'string') return null
  const terms = text.trim().split(/\s+/).filter(Boolean).slice(0, MAX_QUERY_TERMS)
  return terms.length ? terms.map(escapeLucene).join(' ') : null
}

// Neo4j reports cosine vector scores normalised to [0, 1] as (1 + cos) / 2.
const scoreToCosine = (score) => 2 * score - 1

const resolveRrfK = (env = process.env, warn = console.log) => {
  const raw = env.MEMORY_RRF_K
  if (raw === undefined || raw === '') return DEFAULT_RRF_K
  const k = Number(raw)
  if (Number.isInteger(k) && k >= 1) return k
  warn(`⚠️ MEMORY_RRF_K="${raw}" is not a positive integer; using ${DEFAULT_RRF_K}`)
  return DEFAULT_RRF_K
}

const DEFAULT_WEIGHTS = Object.freeze({ vector: 1, text: 1, graph: 0 })

/**
 * Weighted reciprocal rank fusion of ranked hit lists ({ id, score, item, via? }), best first: each list adds
 * weight / (k + rank). Vector and text weigh 1 unless told otherwise; the graph list weighs what the settings say.
 * Ties on the fused score go to the better single rank, then the smaller id.
 */
function reciprocalRankFusion({ vector = [], fulltext = [], graph = [] } = {}, { k = DEFAULT_RRF_K, weights = {} } = {}) {
  if (typeof k !== 'number' || !Number.isFinite(k) || k < 0) {
    throw new TypeError(`RRF k must be a non-negative number, got ${k}`)
  }
  const w = { ...DEFAULT_WEIGHTS, ...weights }
  const entries = new Map()

  const add = (list, name, weight) => {
    const seen = new Set()
    list.forEach((hit, i) => {
      if (seen.has(hit.id)) return
      seen.add(hit.id)
      if (!entries.has(hit.id)) {
        entries.set(hit.id, {
          id: hit.id, item: hit.item, vectorRank: null, vectorScore: null, textRank: null, textScore: null,
          graphRank: null, graphScore: null, graphVia: null, fusedScore: 0
        })
      }
      const entry = entries.get(hit.id)
      entry[`${name}Rank`] = i + 1
      entry[`${name}Score`] = hit.score
      if (name === 'graph') entry.graphVia = hit.via || null
      entry.fusedScore += weight / (k + i + 1)
    })
  }
  add(vector, 'vector', w.vector)
  add(fulltext, 'text', w.text)
  add(graph, 'graph', w.graph)

  const bestRank = (e) => Math.min(e.vectorRank ?? Infinity, e.textRank ?? Infinity, e.graphRank ?? Infinity)
  return [...entries.values()]
    .sort((a, b) => (b.fusedScore - a.fusedScore) || (bestRank(a) - bestRank(b)) || String(a.id).localeCompare(String(b.id)))
    .map(({ id, item, fusedScore, ...ranks }) => ({
      id,
      item,
      provenance: {
        sources: [ranks.vectorRank !== null && 'vector', ranks.textRank !== null && 'fulltext', ranks.graphRank !== null && 'graph'].filter(Boolean),
        ...ranks,
        fusedScore
      }
    }))
}

const VECTOR_QUERY = `
  CALL db.index.vector.queryNodes($indexName, $candidates, $embedding) YIELD node, score
  WHERE ${scopeFilter('node')} AND ($withdrawn OR ${notWithdrawnImport('node')}) AND ${sameModel('node')}
  RETURN node { .*, embedding: null } AS m, score`

const FULLTEXT_QUERY = `
  CALL db.index.fulltext.queryNodes($indexName, $query) YIELD node, score
  WHERE ${scopeFilter('node')} AND ($withdrawn OR ${notWithdrawnImport('node')})
  RETURN node { .*, embedding: null } AS m, score
  LIMIT $candidates`

// Fallback only (no vector index support): loads every embedding of the query's size.
const IN_PROCESS_QUERY = `
  MATCH (m:Memory)
  WHERE m.embedding IS NOT NULL AND size(m.embedding) = $dimension AND ${scopeFilter('m')}
    AND ($withdrawn OR ${notWithdrawnImport('m')}) AND ${sameModel('m')}
  RETURN m`

// Memory-to-memory relationships search follows, and the weight of an edge without a score of its own (smart
// connect writes RELATES_TO with a similarity score; a citation between memories is an explicit link; a
// supersession leads from an old understanding to the one that replaced it and back; a recorded contradiction
// brings the other side). A link the owner revoked (memory-links.js) is not followed.
const GRAPH_RELATIONS = 'RELATES_TO|CITES|SUPERSEDES|CONTRADICTS'
const MAX_GRAPH_HOPS = 2
// Neighbours kept per seed at each step. The cap bounds the work as well as the rows: a second step expands
// only the best first-step neighbours, so a hub costs its degree once, never degree squared.
const GRAPH_NEIGHBOURS_PER_SEED = 20

const edgeWeight = (r) => `coalesce(${r}.score, CASE type(${r}) WHEN 'CITES' THEN 1.0 WHEN 'SUPERSEDES' THEN 1.0 ELSE 0.5 END)`
// A memory recall may return: in the active scopes, and not a withdrawn import when those are left out
const recallable = (v) => `${scopeFilter(v)} AND ($withdrawn OR ${notWithdrawnImport(v)})`

// Neighbours of each seed within `hops` steps, the best path per (seed, neighbour), at most $perSeed per seed.
// Each step runs per seed in its own subquery and keeps only the $perSeed best neighbours (several edges to one
// neighbour count once, by the best), and the second step starts from those alone. A path's weight is the product
// of its edge scores, so a two-step neighbour weighs at most its middle memory. Every memory on a path must be
// recallable, so a memory recall would leave out never links two others.
const graphQuery = (hops) => {
  if (!Number.isInteger(hops) || hops < 1 || hops > MAX_GRAPH_HOPS) throw new RangeError(`graph hops must be 1 to ${MAX_GRAPH_HOPS}`)
  const firstStep = `
    MATCH (s:Memory {id: seedId}) WHERE ${recallable('s')}
    MATCH (s)-[r:${GRAPH_RELATIONS}]-(n:Memory)
    WHERE n.id <> seedId AND r.revokedAt IS NULL AND ${recallable('n')}
    WITH seedId, n, ${edgeWeight('r')} AS w, type(r) AS rel
    ORDER BY w DESC
    WITH seedId, n, collect({ w: w, rel: rel })[0] AS best
    ORDER BY best.w DESC, n.id ASC
    LIMIT $perSeed
    WITH seedId, collect({ n: n, w: best.w, rels: [best.rel], hops: 1 }) AS near`
  const secondStep = hops < 2 ? 'WITH near AS found' : `
    CALL {
      WITH seedId, near
      UNWIND near AS x
      WITH seedId, x, x.n AS mid
      MATCH (mid)-[r:${GRAPH_RELATIONS}]-(n:Memory)
      WHERE n.id <> seedId AND r.revokedAt IS NULL AND ${recallable('n')}
      WITH x, n, x.w * ${edgeWeight('r')} AS w, x.rels + type(r) AS rels
      ORDER BY w DESC, n.id ASC
      LIMIT $perSeed
      RETURN collect({ n: n, w: w, rels: rels, hops: 2 }) AS far
    }
    WITH near + far AS found`
  return `
  UNWIND $seedIds AS seedId
  CALL {
    WITH seedId
    ${firstStep}
    ${secondStep}
    UNWIND found AS c
    WITH c ORDER BY c.w DESC, c.hops ASC
    WITH c.n AS n, collect(c)[0] AS best
    RETURN n, best.w AS weight, best.hops AS hops, best.rels AS relations
    ORDER BY weight DESC, n.id ASC
    LIMIT $perSeed
  }
  RETURN seedId, n { .*, embedding: null } AS m, hops, relations, weight`
}

const propsOf = (m) => m?.properties || m || {}
const toHit = (row, score) => {
  const props = propsOf(row.m)
  return { id: props.id, score, item: { properties: props } }
}

// Second check after the Cypher filter: a hit outside the active scopes (or a withdrawn import, when those are
// left out) is dropped.
const visibleTo = ({ scopes, withdrawn }) => (hit) =>
  isVisible(hit.item.properties, scopes) && (withdrawn || !isWithdrawnImport(hit.item.properties))

const modeOf = (vectorUsed, inProcess, textUsed) => {
  if (vectorUsed && textUsed) return inProcess ? 'hybrid-in-process-vector' : 'hybrid'
  if (vectorUsed) return inProcess ? 'in-process-vector-only' : 'vector-only'
  return textUsed ? 'fulltext-only' : 'none'
}

// How long a search waits for the query embedding before it goes on with full-text only. A model server
// that is loading the model, or busy with another one, can take minutes to answer.
const QUERY_EMBEDDING_TIMEOUT_MS = 10000

/**
 * @param {object} deps
 * @param {{read: Function}} deps.db
 * @param {{isAvailable: Function, generateEmbedding: Function, cosineSimilarity: Function}} deps.embedding
 * @param {{ready: Function, status: Function, ensureVectorDimension: Function}} deps.indexes
 * @param {number} [deps.k] RRF constant
 * @param {number} [deps.queryEmbeddingTimeoutMs] how long a search waits for its query embedding
 * @param {Function} [deps.settings] returns the recall settings ({ graph: { enabled, hops, seeds, weight } }),
 *   read on every search (memory-retrieval-settings.js)
 */
function createHybridSearch({
  db, embedding, indexes, k = DEFAULT_RRF_K, queryEmbeddingTimeoutMs = QUERY_EMBEDDING_TIMEOUT_MS, log = console.log,
  settings = () => DEFAULT_SEARCH_SETTINGS
}) {
  let warnedInProcess = false

  // The query's embedding, or null when the model is unreachable, fails or is too slow. A slow request
  // is left to finish: it loads the model for the next search.
  const embedQuery = async (text) => {
    if (!await embedding.isAvailable()) return null
    let timer
    const timedOut = new Promise((resolve) => {
      timer = setTimeout(() => {
        log(`⚠️ Embedding model did not answer within ${queryEmbeddingTimeoutMs}ms: searching memories by text only`)
        resolve(null)
      }, queryEmbeddingTimeoutMs)
    })
    const embedded = embedding.generateEmbedding(text).catch((err) => {
      log(`⚠️ Query embedding failed (${err.message}): searching memories by text only`)
      return null
    })
    return Promise.race([embedded, timedOut]).finally(() => clearTimeout(timer))
  }

  const rebuildFor = (dimension) => {
    indexes.ensureVectorDimension(dimension)
      .catch((err) => log(`⚠️ Memory vector index rebuild for ${dimension} dimensions failed: ${err.message}`))
  }

  const inProcessHits = async (queryVector, candidates, { scopes, withdrawn }) => {
    if (!warnedInProcess) {
      log('⚠️ Neo4j has no usable vector index: ranking memories by in-process cosine similarity over every stored embedding (slow on large graphs)')
      warnedInProcess = true
    }
    const rows = await db.read(IN_PROCESS_QUERY, { dimension: queryVector.length, scopes, withdrawn, ...modelParams(embedding, indexes.status()) })
    return rows
      .map((row) => {
        const { embedding: vector, ...props } = propsOf(row.m)
        return { id: props.id, score: embedding.cosineSimilarity(queryVector, vector), item: { properties: props } }
      })
      .sort((a, b) => b.score - a.score)
      .slice(0, candidates)
  }

  const vectorHits = async (text, candidates, status, filter) => {
    const queryVector = await embedQuery(text)
    if (!queryVector) return { hits: [], note: 'embedding-unavailable' }

    if (status.vectorSupported === false) {
      return { hits: await inProcessHits(queryVector, candidates, filter), used: true, inProcess: true, note: 'vector-index-unsupported' }
    }
    if (status.vectorDimension == null) {
      rebuildFor(queryVector.length)
      return { hits: [], note: 'vector-index-pending' }
    }
    if (status.vectorDimension !== queryVector.length) {
      log(`⚠️ Query embedding has ${queryVector.length} dimensions but the memory vector index has ${status.vectorDimension}: skipping vector search and rebuilding the index`)
      rebuildFor(queryVector.length)
      return { hits: [], note: 'vector-dimension-mismatch' }
    }

    const rows = await db.read(VECTOR_QUERY, {
      indexName: VECTOR_INDEX_NAME,
      // Oversampled for the scope filter, and widened while part of the index is another model's
      candidates: neo4j.int(vectorCandidates(candidates * VECTOR_OVERSAMPLE, status)),
      embedding: queryVector,
      ...filter,
      ...modelParams(embedding, status)
    })
    // Memories embedded at another size or by another model are left out until re-embedded: the vector list is partial.
    const note = status.reembedNeeded ? 'reembed-needed' : undefined
    const hits = rows.map((row) => toHit(row, scoreToCosine(row.score))).filter(visibleTo(filter)).slice(0, candidates)
    return { hits, used: true, inProcess: false, note }
  }

  // The graph list: neighbours of the best `seeds` results, scored by the seed's share of the best fused score
  // times the path weight, best first. Each hit says which seed it was reached from and along what.
  const graphHits = async (seeds, graph, candidates, filter) => {
    if (!seeds.length) return []
    const top = seeds[0].provenance.fusedScore || 1
    const strength = new Map(seeds.map(r => [r.id, r.provenance.fusedScore / top]))
    const rows = await db.read(graphQuery(graph.hops), {
      seedIds: seeds.map(r => r.id),
      perSeed: neo4j.int(GRAPH_NEIGHBOURS_PER_SEED),
      ...filter
    })
    const best = new Map()
    for (const row of rows) {
      const props = propsOf(row.m)
      const score = (strength.get(row.seedId) || 0) * Math.min(1, Number(row.weight) || 0)
      const hops = Number(row.hops)
      if (!props.id || (best.has(props.id) && best.get(props.id).score >= score)) continue
      best.set(props.id, { id: props.id, score, item: { properties: props }, via: { id: row.seedId, hops, relations: row.relations || [] } })
    }
    return [...best.values()]
      .filter(visibleTo(filter))
      .sort((a, b) => (b.score - a.score) || a.id.localeCompare(b.id))
      .slice(0, candidates)
  }

  /**
   * @param {string} text
   * @param {{limit?: number, scopes?: string[], only?: boolean, withdrawn?: boolean}} [options] scopes: the active
   *   scopes besides shared (with only: true, the active scopes themselves, shared left out unless named); withdrawn:
   *   false leaves out imported memories whose record was withdrawn (default: kept)
   * @returns {Promise<{results: Array<{memory: {properties: object}, provenance: object}>, mode: string, notes: string[], k: number,
   *   weights: {vector: number, text: number, graph: number}, graph: {hops: number, seeds: number, neighbours: number}|null}>}
   */
  const search = async (text, { limit = 10, scopes: requested, only = false, withdrawn = true } = {}) => {
    const filter = { scopes: only ? onlyScopes(requested) : activeScopes(requested), withdrawn: withdrawn !== false }
    await indexes.ready()
    const status = indexes.status()
    const size = Math.max(1, Math.floor(limit))
    const candidates = Math.max(size * 4, MIN_CANDIDATES)
    const notes = []

    const textQuery = buildFulltextQuery(text)
    let textHits = []
    if (!status.fulltext) {
      notes.push('fulltext-index-unavailable')
    } else if (textQuery) {
      const rows = await db.read(FULLTEXT_QUERY, { indexName: FULLTEXT_INDEX_NAME, query: textQuery, candidates: neo4j.int(candidates), ...filter })
      textHits = rows.map((row) => toHit(row, row.score)).filter(visibleTo(filter))
    }

    const vector = await vectorHits(text, candidates, status, filter)
    vector.hits = vector.hits.filter(visibleTo(filter))
    if (vector.note) notes.push(vector.note)

    // Graph: follow the best first-pass results to their neighbours, then fuse all three lists
    const { graph } = settings()
    const graphOn = Boolean(graph?.enabled && graph.weight > 0)
    const weights = { vector: 1, text: 1, graph: graphOn ? graph.weight : 0 }
    const lists = { vector: vector.hits, fulltext: textHits, graph: [] }
    let seeds = []
    if (graphOn) {
      seeds = reciprocalRankFusion(lists, { k, weights }).slice(0, graph.seeds)
      lists.graph = await graphHits(seeds, graph, candidates, filter)
    }

    const fused = reciprocalRankFusion(lists, { k, weights })
    return {
      results: fused.slice(0, size).map(({ item, provenance }) => ({ memory: item, provenance })),
      mode: modeOf(Boolean(vector.used), Boolean(vector.inProcess), Boolean(status.fulltext && textQuery)),
      notes,
      k,
      weights,
      graph: graphOn ? { hops: graph.hops, seeds: seeds.length, neighbours: lists.graph.length } : null
    }
  }

  return { search }
}

let instance = null

function getHybridSearch() {
  if (!instance) {
    instance = createHybridSearch({
      db: getNeo4jService(),
      embedding: getEmbeddingService(),
      indexes: getMemoryIndexes(),
      k: resolveRrfK(),
      settings: getRetrievalSettings
    })
  }
  return instance
}

module.exports = {
  DEFAULT_RRF_K,
  escapeLucene,
  buildFulltextQuery,
  scoreToCosine,
  resolveRrfK,
  reciprocalRankFusion,
  graphQuery,
  createHybridSearch,
  getHybridSearch
}
