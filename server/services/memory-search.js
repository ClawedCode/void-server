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
 * - some stored embeddings have another size (model changed): the vector list only covers memories
 *   embedded with the current model, note `reembed-needed`
 *
 * Scoped recall (memory-scope.js): every path returns only `shared` memories and memories whose scope is in
 * the call's active scopes. The filter is part of each Cypher query (vector, full-text and the in-process
 * fallback) and the hits are checked again here, so a scoped memory cannot come back through any path.
 * The vector index picks its nearest neighbours before the filter runs, so it is asked for twice the
 * candidates to leave room for the memories the filter drops.
 *
 * `withdrawn: false` (recall, MCP search) also leaves out imported memories whose record was withdrawn
 * (memory-record-state.isWithdrawnImport) in the same queries, so they do not take a result's place.
 */

const neo4j = require('neo4j-driver')
const { getNeo4jService } = require('./neo4j-service')
const { getEmbeddingService } = require('./embedding-service')
const { getMemoryIndexes, VECTOR_INDEX_NAME, FULLTEXT_INDEX_NAME } = require('./memory-indexes')
const { activeScopes, isVisible, scopeFilter } = require('./memory-scope')
const { isWithdrawnImport, notWithdrawnImport } = require('./memory-record-state')

const DEFAULT_RRF_K = 60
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

/**
 * Reciprocal rank fusion of ranked hit lists ({ id, score, item }), best first.
 * Ties on the fused score go to the better single rank, then the smaller id.
 */
function reciprocalRankFusion({ vector = [], fulltext = [] } = {}, { k = DEFAULT_RRF_K } = {}) {
  if (typeof k !== 'number' || !Number.isFinite(k) || k < 0) {
    throw new TypeError(`RRF k must be a non-negative number, got ${k}`)
  }
  const entries = new Map()

  const add = (list, rankKey, scoreKey) => {
    const seen = new Set()
    list.forEach((hit, i) => {
      if (seen.has(hit.id)) return
      seen.add(hit.id)
      if (!entries.has(hit.id)) {
        entries.set(hit.id, { id: hit.id, item: hit.item, vectorRank: null, vectorScore: null, textRank: null, textScore: null, fusedScore: 0 })
      }
      const entry = entries.get(hit.id)
      entry[rankKey] = i + 1
      entry[scoreKey] = hit.score
      entry.fusedScore += 1 / (k + i + 1)
    })
  }
  add(vector, 'vectorRank', 'vectorScore')
  add(fulltext, 'textRank', 'textScore')

  const bestRank = (e) => Math.min(e.vectorRank ?? Infinity, e.textRank ?? Infinity)
  return [...entries.values()]
    .sort((a, b) => (b.fusedScore - a.fusedScore) || (bestRank(a) - bestRank(b)) || String(a.id).localeCompare(String(b.id)))
    .map(({ id, item, vectorRank, vectorScore, textRank, textScore, fusedScore }) => ({
      id,
      item,
      provenance: {
        sources: [vectorRank !== null && 'vector', textRank !== null && 'fulltext'].filter(Boolean),
        vectorRank,
        vectorScore,
        textRank,
        textScore,
        fusedScore
      }
    }))
}

const VECTOR_QUERY = `
  CALL db.index.vector.queryNodes($indexName, $candidates, $embedding) YIELD node, score
  WHERE ${scopeFilter('node')} AND ($withdrawn OR ${notWithdrawnImport('node')})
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
    AND ($withdrawn OR ${notWithdrawnImport('m')})
  RETURN m`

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
 */
function createHybridSearch({ db, embedding, indexes, k = DEFAULT_RRF_K, queryEmbeddingTimeoutMs = QUERY_EMBEDDING_TIMEOUT_MS, log = console.log }) {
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
    const rows = await db.read(IN_PROCESS_QUERY, { dimension: queryVector.length, scopes, withdrawn })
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
      candidates: neo4j.int(candidates * VECTOR_OVERSAMPLE),
      embedding: queryVector,
      ...filter
    })
    // Memories embedded at another size are not in the index until re-embedded: say the vector list is partial.
    const note = status.reembedNeeded ? 'reembed-needed' : undefined
    const hits = rows.map((row) => toHit(row, scoreToCosine(row.score))).filter(visibleTo(filter)).slice(0, candidates)
    return { hits, used: true, inProcess: false, note }
  }

  /**
   * @param {string} text
   * @param {{limit?: number, scopes?: string[], withdrawn?: boolean}} [options] scopes: the active scopes besides
   *   shared; withdrawn: false leaves out imported memories whose record was withdrawn (default: kept)
   * @returns {Promise<{results: Array<{memory: {properties: object}, provenance: object}>, mode: string, notes: string[], k: number}>}
   */
  const search = async (text, { limit = 10, scopes: requested, withdrawn = true } = {}) => {
    const filter = { scopes: activeScopes(requested), withdrawn: withdrawn !== false }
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

    const fused = reciprocalRankFusion({ vector: vector.hits, fulltext: textHits }, { k })
    return {
      results: fused.slice(0, size).map(({ item, provenance }) => ({ memory: item, provenance })),
      mode: modeOf(Boolean(vector.used), Boolean(vector.inProcess), Boolean(status.fulltext && textQuery)),
      notes,
      k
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
      k: resolveRrfK()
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
  createHybridSearch,
  getHybridSearch
}
