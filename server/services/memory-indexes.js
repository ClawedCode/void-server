/**
 * Memory indexes
 *
 * Owns the Neo4j indexes memory search runs on:
 * - a native vector index on Memory.embedding (cosine), sized to the embedding model's dimension
 * - a full-text index on the memory text fields
 * - a range index on Memory.id, which the graph step of search starts from (one lookup per seed); skipped when
 *   an index or constraint on Memory.id already exists under another name
 *
 * All are created with IF NOT EXISTS when Neo4j connects, so running this again is harmless.
 * The vector dimension comes from the embedding model (a probe embedding) or, when the model is
 * unreachable, from the most common stored embedding size. It is never guessed. When the model's
 * dimension differs from the index, the index is dropped and re-created for the new dimension and
 * the number of memories that need re-embedding is logged and kept in status().
 *
 * Every memory records the model that embedded it (m.embeddingModel). A memory embedded by another model
 * needs re-embedding even when the vector size is the same, so switching models is caught too: the
 * embedding service announces a change and recheck() counts again. Memories embedded before models were
 * recorded have no embeddingModel: they are taken to be the legacy model's, the model configured when this
 * graph was first set up with model recording. That is decided once and kept in the graph (an
 * EmbeddingVersioning node, MERGE ... ON CREATE), so a later switch never relabels old vectors, whether or
 * not the model answered at that first setup.
 */

const neo4j = require('neo4j-driver')
const { getNeo4jService, onNeo4jConnect } = require('./neo4j-service')
const { getEmbeddingService } = require('./embedding-service')
const { toNumber } = require('../lib/neo4j-number')

const VECTOR_INDEX_NAME = 'memory_embedding_vector'
const FULLTEXT_INDEX_NAME = 'memory_text_fulltext'
const FULLTEXT_PROPERTIES = ['content', 'context', 'impact']
const ID_INDEX_NAME = 'memory_id'
// Native vector indexes arrived in Neo4j 5.11
const VECTOR_MIN_VERSION = [5, 11]
const MAX_DIMENSION = 8192
const AWAIT_INDEX_SECONDS = 300

const vectorIndexStatement = (dimension) => {
  if (!Number.isInteger(dimension) || dimension < 1 || dimension > MAX_DIMENSION) {
    throw new TypeError(`Invalid vector index dimension: ${dimension}`)
  }
  return `CREATE VECTOR INDEX ${VECTOR_INDEX_NAME} IF NOT EXISTS FOR (m:Memory) ON (m.embedding) ` +
    `OPTIONS { indexConfig: { \`vector.dimensions\`: ${dimension}, \`vector.similarity_function\`: 'cosine' } }`
}

const fulltextIndexStatement = () =>
  `CREATE FULLTEXT INDEX ${FULLTEXT_INDEX_NAME} IF NOT EXISTS FOR (m:Memory) ON EACH [${FULLTEXT_PROPERTIES.map(p => `m.${p}`).join(', ')}]`

const idIndexStatement = () => `CREATE INDEX ${ID_INDEX_NAME} IF NOT EXISTS FOR (m:Memory) ON (m.id)`
// Any index on Memory.id, whatever its name (a uniqueness constraint brings one)
const SHOW_ID_INDEXES = 'SHOW INDEXES YIELD name, labelsOrTypes, properties'
const isIdIndex = (row) => Array.isArray(row?.labelsOrTypes) && row.labelsOrTypes.includes('Memory') &&
  Array.isArray(row.properties) && row.properties.length === 1 && row.properties[0] === 'id'

const dropVectorIndexStatement = () => `DROP INDEX ${VECTOR_INDEX_NAME} IF EXISTS`

const parseVersion = (version) => {
  const m = /^(\d+)\.(\d+)(?:\.(\d+))?/.exec(String(version || ''))
  return m ? [Number(m[1]), Number(m[2]), Number(m[3] || 0)] : null
}

const supportsVectorIndex = (version) => {
  const v = parseVersion(version)
  if (!v) return false
  const [major, minor] = v
  return major > VECTOR_MIN_VERSION[0] || (major === VECTOR_MIN_VERSION[0] && minor >= VECTOR_MIN_VERSION[1])
}

const VERSION_QUERY = 'CALL dbms.components() YIELD name, versions, edition RETURN name, versions, edition'
const SHOW_VECTOR_INDEX = 'SHOW INDEXES YIELD name, type, state, options WHERE name = $name RETURN name, type, state, options'
const STORED_DIMENSION = `
  MATCH (m:Memory) WHERE m.embedding IS NOT NULL
  RETURN size(m.embedding) AS dimension, count(*) AS n
  ORDER BY n DESC LIMIT 1`
// The model an embedding is from: the recorded one, else the legacy model (null when neither is known)
const embeddedBy = (alias) => `coalesce(${alias}.embeddingModel, $legacyModel)`
const EMBEDDED_BY = embeddedBy('m')

// A memory whose embedding may be compared with the current model's vectors ($model): one from that model, or
// one whose model is not known at all. Search and duplicate detection leave the others out until they are
// re-embedded: vectors of two models are not comparable, even at the same size.
const sameModel = (alias) =>
  `($model IS NULL OR ${embeddedBy(alias)} IS NULL OR ${embeddedBy(alias)} = $model)`

// The vector index picks its nearest neighbours before sameModel runs. Right after a switch most of them can be
// the old model's (300 old and 12 current memories: the 40 nearest are all old), so a query asks the index for
// `wanted` scaled by how much of the index is still the old model's, up to MAX_VECTOR_CANDIDATES.
const MAX_VECTOR_CANDIDATES = 2000
const vectorCandidates = (wanted, status, cap = MAX_VECTOR_CANDIDATES) => {
  const indexed = status?.indexedCount || 0
  const otherModel = status?.otherModelCount || 0
  if (!otherModel || !indexed) return Math.min(wanted, cap)
  const current = indexed - otherModel
  if (current <= 0) return Math.min(Math.max(wanted, indexed), cap)
  return Math.min(Math.ceil(wanted * indexed / current), cap)
}

// The $model and $legacyModel parameters of sameModel: the model the query vectors come from, and the index
// status' legacy model
const modelParams = (embedding, status) => ({
  model: embedding.modelKey?.() || status?.embeddingModel || null,
  legacyModel: status?.legacyModel || null
})
// A memory that needs (re-)embedding: one with no embedding (written while the model was down, or by a
// bulk import that embeds afterwards), with an embedding of another size than $dimension, or with one
// from another model than $model ($model null: the model is not checked). A memory with no text and no
// embedding is not counted: there is nothing to embed, so it would never stop being counted. One with no
// recorded model counts as the legacy model's; with no legacy model either, it is judged by its size only.
const NEEDS_EMBEDDING = `((m.embedding IS NULL AND trim(coalesce(m.content, '')) <> '') OR size(m.embedding) <> $dimension` +
  ` OR ($model IS NOT NULL AND ${EMBEDDED_BY} IS NOT NULL AND ${EMBEDDED_BY} <> $model))`
const STALE_COUNT = `
  MATCH (m:Memory) WHERE ${NEEDS_EMBEDDING}
  RETURN count(m) AS stale`
// The same memories grouped by what they were embedded with (model and size null: no embedding;
// recorded false: the model is the legacy one, assumed)
const STALE_BREAKDOWN = `
  MATCH (m:Memory) WHERE ${NEEDS_EMBEDDING}
  WITH CASE WHEN m.embedding IS NULL THEN null ELSE ${EMBEDDED_BY} END AS model,
       CASE WHEN m.embedding IS NULL THEN null ELSE size(m.embedding) END AS dimension,
       m.embedding IS NULL OR m.embeddingModel IS NOT NULL AS recorded
  RETURN model, dimension, recorded, count(*) AS count
  ORDER BY count DESC`
// Memories in the vector index: an embedding of the index's size
const INDEXED_COUNT = `
  MATCH (m:Memory) WHERE m.embedding IS NOT NULL AND size(m.embedding) = $dimension
  RETURN count(m) AS indexed`
// The legacy model: set by the first setup that knows a model, then only read
const LEGACY_MODEL = `
  MERGE (v:EmbeddingVersioning {key: 'legacy'})
  ON CREATE SET v.model = $model, v.since = datetime()
  RETURN v.model AS model`

const staleParams = (dimension, model, legacyModel) =>
  ({ dimension: neo4j.int(dimension), model: model || null, legacyModel: legacyModel || null })

// Memories with no embedding, or one of another size than `dimension` or from another model than `model`
// (an embedding with no recorded model is `legacyModel`'s)
const countStale = async (db, dimension, model = null, legacyModel = null) => {
  const [row] = await db.read(STALE_COUNT, staleParams(dimension, model, legacyModel))
  return toNumber(row?.stale) || 0
}

// { count, byModel: [{ model, dimension, recorded, count }] } of the memories countStale counts
const staleBreakdown = async (db, dimension, model = null, legacyModel = null) => {
  const rows = await db.read(STALE_BREAKDOWN, staleParams(dimension, model, legacyModel))
  const byModel = rows.map(r => ({
    model: r.model ?? null,
    dimension: r.dimension == null ? null : toNumber(r.dimension),
    recorded: r.recorded !== false,
    count: toNumber(r.count) || 0
  }))
  return { count: byModel.reduce((sum, r) => sum + r.count, 0), byModel }
}

// How long the index setup waits for the embedding model to report its dimension. A model server that
// is loading the model, or busy with another one, can take minutes; the index is then sized from the
// stored embeddings, or by the first search that gets an embedding.
const DIMENSION_PROBE_TIMEOUT_MS = 10000

const initialState = () => ({
  checked: false,
  neo4jVersion: null,
  fulltext: false,
  vectorSupported: null,
  vectorDimension: null,
  dimensionSource: null,
  embeddingModel: null,
  legacyModel: null,
  indexedCount: null,
  otherModelCount: 0,
  reembedNeeded: null
})

/**
 * @param {object} deps
 * @param {{read: Function, write: Function}} deps.db  Neo4j access (neo4j-service shape)
 * @param {{getDimension: Function, modelKey?: Function}} deps.embedding  the model's dimension (or null) and name
 * @param {number} [deps.probeTimeoutMs]               how long the setup waits for the model's dimension
 * @param {Function} [deps.log]
 */
function createMemoryIndexes({ db, embedding, probeTimeoutMs = DIMENSION_PROBE_TIMEOUT_MS, log = console.log }) {
  let state = initialState()
  let running = null
  const rebuilds = new Map()

  // The model's dimension, or null when the model is unreachable, fails or is too slow. Searches wait
  // for this setup, so it must not wait on a model that is still loading.
  const modelDimensionSoon = () => {
    let timer
    const timedOut = new Promise((resolve) => {
      timer = setTimeout(() => {
        log(`⚠️ Embedding model did not answer within ${probeTimeoutMs}ms: sizing the memory vector index without it`)
        resolve(null)
      }, probeTimeoutMs)
    })
    const probed = embedding.getDimension().catch((err) => {
      log(`⚠️ Embedding dimension probe failed (${err.message}): sizing the memory vector index without it`)
      return null
    })
    return Promise.race([probed, timedOut]).finally(() => clearTimeout(timer))
  }

  const readVectorIndex = async () => {
    const rows = await db.read(SHOW_VECTOR_INDEX, { name: VECTOR_INDEX_NAME })
    const row = rows.find(r => r.name === VECTOR_INDEX_NAME)
    if (!row) return null
    return { dimension: toNumber(row.options?.indexConfig?.['vector.dimensions']), state: row.state }
  }

  const storedDimension = async () => {
    const [row] = await db.read(STORED_DIMENSION)
    return row ? toNumber(row.dimension) : null
  }

  const currentModel = () => embedding.modelKey?.() || null

  // Count the memories to re-embed for `dimension` and the current model into state.reembedNeeded
  const countNeeded = async (dimension, previousDimension) => {
    const model = currentModel()
    const { count, byModel } = await staleBreakdown(db, dimension, model, state.legacyModel)
    const [indexed] = await db.read(INDEXED_COUNT, { dimension: neo4j.int(dimension) })
    state.indexedCount = toNumber(indexed?.indexed) || 0
    // In the index but another model's: what sameModel drops after the index picked its neighbours
    state.otherModelCount = byModel.filter(r => r.dimension === dimension).reduce((sum, r) => sum + r.count, 0)
    state.embeddingModel = model
    state.reembedNeeded = count > 0 ? { count, dimension, model, previousDimension, byModel } : null
    return count
  }

  // The legacy model: the one this graph first recorded, else (first setup) the current one, kept from now on
  const readLegacyModel = async () => {
    const model = currentModel()
    if (!model) return null
    const [row] = await db.write(LEGACY_MODEL, { model })
    return row?.model || null
  }

  const unsupported = (reason) => {
    state.vectorSupported = false
    state.vectorDimension = null
    log(`⚠️ Memory vector index unavailable (${reason}): memory search falls back to in-process cosine similarity, which loads every embedding`)
  }

  // Make the vector index match `dimension`, re-creating it when the size changed.
  const applyDimension = async (dimension, source) => {
    const existing = await readVectorIndex()
    if (existing && existing.dimension !== dimension) {
      log(`⚠️ Memory embedding dimension changed from ${existing.dimension} to ${dimension}: re-creating the vector index`)
      await db.write(dropVectorIndexStatement())
    }
    if (!existing || existing.dimension !== dimension) {
      const created = await db.write(vectorIndexStatement(dimension))
        .then(() => db.write('CALL db.awaitIndex($name, $seconds)', { name: VECTOR_INDEX_NAME, seconds: neo4j.int(AWAIT_INDEX_SECONDS) }))
        .then(() => true, (err) => { unsupported(err.message); return false })
      if (!created) return
      console.log(`🧠 Memory vector index ${VECTOR_INDEX_NAME} ready (${dimension} dimensions, from ${source})`)
    }
    state.vectorDimension = dimension
    state.dimensionSource = source

    const previousDimension = existing && existing.dimension !== dimension
      ? existing.dimension
      : state.reembedNeeded?.previousDimension ?? null
    const stale = await countNeeded(dimension, previousDimension)
    if (stale > 0) {
      log(`⚠️ ${stale} memories have no embedding, one that is not ${dimension}-dimensional or one by another model than ${state.embeddingModel || 'the current one'}: they are left out of vector search or ranked by the old model until you re-embed them`)
    }
  }

  // Count the memories left to re-embed again (after a re-embed run or an import); the previous dimension is kept.
  const recount = async () => {
    if (!state.vectorDimension) return status()
    await countNeeded(state.vectorDimension, state.reembedNeeded?.previousDimension ?? null)
    return status()
  }

  // After the embedding model, endpoint or size changed: size the index for the new model (re-creating it
  // when the size changed) and count again what needs re-embedding. Waits for a running setup; does nothing
  // before the first setup (that one reads the new model anyway).
  const recheck = async () => {
    if (!running) return status()
    await running
    if (state.vectorSupported === false) return status()
    const dimension = await modelDimensionSoon()
    if (!dimension) return recount()
    if (dimension !== state.vectorDimension) await ensureVectorDimension(dimension)
    else await applyDimension(dimension, 'model')
    return status()
  }

  const status = () => ({ ...state })

  // Lookups by id (the graph step's seeds, single reads) use an index; an existing one of another name is kept
  const ensureIdIndex = async () => {
    const existing = (await db.read(SHOW_ID_INDEXES)).find(isIdIndex)
    if (existing) return
    await db.write(idIndexStatement()).then(
      () => console.log(`🧠 Memory id index ${ID_INDEX_NAME} created`),
      (err) => log(`⚠️ Memory id index unavailable (${err.message}): lookups by memory id scan every memory`)
    )
  }

  const run = async () => {
    const rows = await db.read(VERSION_QUERY)
    const version = (rows.find(r => r.name === 'Neo4j Kernel') || rows[0])?.versions?.[0] || 'unknown'
    state.neo4jVersion = version

    state.legacyModel = await readLegacyModel()

    state.fulltext = await db.write(fulltextIndexStatement()).then(() => true, (err) => {
      log(`⚠️ Memory full-text index unavailable (${err.message}): memory search skips text matching`)
      return false
    })

    await ensureIdIndex()

    if (!supportsVectorIndex(version)) {
      unsupported(`Neo4j ${version}; vector indexes need ${VECTOR_MIN_VERSION.join('.')}+`)
      state.checked = true
      return
    }
    state.vectorSupported = true

    const modelDimension = await modelDimensionSoon()
    const dimension = modelDimension || await storedDimension()
    if (!dimension) {
      log('📊 Memory vector index deferred: no embedding model reachable and no stored embeddings to size it')
    } else {
      await applyDimension(dimension, modelDimension ? 'model' : 'stored-embedding')
    }
    state.checked = true
  }

  const ensure = () => {
    if (!running) {
      running = run().catch((err) => {
        running = null
        throw err
      })
    }
    return running
  }

  // Called by search when a query embedding's size differs from the index (or no index exists yet).
  const ensureVectorDimension = async (dimension) => {
    await ensure()
    if (state.vectorSupported === false || state.vectorDimension === dimension) return
    if (!rebuilds.has(dimension)) {
      rebuilds.set(dimension, applyDimension(dimension, 'query-embedding').finally(() => rebuilds.delete(dimension)))
    }
    return rebuilds.get(dimension)
  }

  return {
    ensure,
    ready: ensure,
    ensureVectorDimension,
    recount,
    recheck,
    status,
    reset: () => {
      state = initialState()
      running = null
      rebuilds.clear()
    }
  }
}

let instance = null

function getMemoryIndexes() {
  if (!instance) {
    const embedding = getEmbeddingService()
    instance = createMemoryIndexes({ db: getNeo4jService(), embedding })
    embedding.onChange(() => instance.recheck())
  }
  return instance
}

// Index setup runs each time the shared Neo4j service (re)connects; every statement is idempotent.
onNeo4jConnect((service) => {
  if (service !== getNeo4jService()) return
  const indexes = getMemoryIndexes()
  indexes.reset()
  return indexes.ensure()
})

module.exports = {
  VECTOR_INDEX_NAME,
  FULLTEXT_INDEX_NAME,
  vectorIndexStatement,
  fulltextIndexStatement,
  idIndexStatement,
  dropVectorIndexStatement,
  parseVersion,
  supportsVectorIndex,
  NEEDS_EMBEDDING,
  STALE_COUNT,
  STALE_BREAKDOWN,
  LEGACY_MODEL,
  sameModel,
  modelParams,
  vectorCandidates,
  MAX_VECTOR_CANDIDATES,
  INDEXED_COUNT,
  countStale,
  staleBreakdown,
  createMemoryIndexes,
  getMemoryIndexes
}
