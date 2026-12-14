/**
 * Memory indexes
 *
 * Owns the two Neo4j indexes memory search runs on:
 * - a native vector index on Memory.embedding (cosine), sized to the embedding model's dimension
 * - a full-text index on the memory text fields
 *
 * Both are created with IF NOT EXISTS when Neo4j connects, so running this again is harmless.
 * The vector dimension comes from the embedding model (a probe embedding) or, when the model is
 * unreachable, from the most common stored embedding size. It is never guessed. When the model's
 * dimension differs from the index, the index is dropped and re-created for the new dimension and
 * the number of memories that need re-embedding is logged and kept in status().
 *
 * Every memory records the model that embedded it (m.embeddingModel). A memory embedded by another model
 * needs re-embedding even when the vector size is the same, so switching models is caught too: the
 * embedding service announces a change and recheck() counts again. Memories embedded before models were
 * recorded have no embeddingModel; when the model answers, those whose vector has the model's size are
 * recorded as the current model's (adoptLegacy), the best guess there is.
 */

const neo4j = require('neo4j-driver')
const { getNeo4jService, onNeo4jConnect } = require('./neo4j-service')
const { getEmbeddingService } = require('./embedding-service')
const { toNumber } = require('../lib/neo4j-number')

const VECTOR_INDEX_NAME = 'memory_embedding_vector'
const FULLTEXT_INDEX_NAME = 'memory_text_fulltext'
const FULLTEXT_PROPERTIES = ['content', 'context', 'impact']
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
// A memory that needs (re-)embedding: one with no embedding (written while the model was down, or by a
// bulk import that embeds afterwards), with an embedding of another size than $dimension, or with one
// recorded as another model's than $model ($model null: the model is not checked). A memory with no text
// and no embedding is not counted: there is nothing to embed, so it would never stop being counted. One
// with no recorded model (embedded before models were recorded) is judged by its size only.
const NEEDS_EMBEDDING = `((m.embedding IS NULL AND trim(coalesce(m.content, '')) <> '') OR size(m.embedding) <> $dimension` +
  ` OR ($model IS NOT NULL AND m.embeddingModel IS NOT NULL AND m.embeddingModel <> $model))`
const STALE_COUNT = `
  MATCH (m:Memory) WHERE ${NEEDS_EMBEDDING}
  RETURN count(m) AS stale`
// The same memories grouped by what they were embedded with (model and size null: no embedding)
const STALE_BREAKDOWN = `
  MATCH (m:Memory) WHERE ${NEEDS_EMBEDDING}
  WITH CASE WHEN m.embedding IS NULL THEN null ELSE m.embeddingModel END AS model,
       CASE WHEN m.embedding IS NULL THEN null ELSE size(m.embedding) END AS dimension
  RETURN model, dimension, count(*) AS count
  ORDER BY count DESC`
const ADOPT_LEGACY = `
  MATCH (m:Memory)
  WHERE m.embedding IS NOT NULL AND m.embeddingModel IS NULL AND size(m.embedding) = $dimension
  SET m.embeddingModel = $model
  RETURN count(m) AS adopted`

const staleParams = (dimension, model) => ({ dimension: neo4j.int(dimension), model: model || null })

// Memories with no embedding, or one of another size than `dimension` or by another model than `model`
const countStale = async (db, dimension, model = null) => {
  const [row] = await db.read(STALE_COUNT, staleParams(dimension, model))
  return toNumber(row?.stale) || 0
}

// { count, byModel: [{ model, dimension, count }] } of the memories countStale counts
const staleBreakdown = async (db, dimension, model = null) => {
  const rows = await db.read(STALE_BREAKDOWN, staleParams(dimension, model))
  const byModel = rows.map(r => ({ model: r.model ?? null, dimension: r.dimension == null ? null : toNumber(r.dimension), count: toNumber(r.count) || 0 }))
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
    const { count, byModel } = await staleBreakdown(db, dimension, model)
    state.embeddingModel = model
    state.reembedNeeded = count > 0 ? { count, dimension, model, previousDimension, byModel } : null
    return count
  }

  // Record the current model on embeddings from before models were recorded, when their size is the model's
  const adoptLegacy = async (dimension) => {
    const model = currentModel()
    if (!model) return
    const [row] = await db.write(ADOPT_LEGACY, { dimension: neo4j.int(dimension), model })
    const adopted = toNumber(row?.adopted) || 0
    if (adopted > 0) log(`🧠 Recorded ${model} as the embedding model of ${adopted} memories embedded before models were recorded`)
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

    // A size measured from the model itself (not from stored vectors) tells which old vectors it made
    if (source !== 'stored-embedding') await adoptLegacy(dimension)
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

  const run = async () => {
    const rows = await db.read(VERSION_QUERY)
    const version = (rows.find(r => r.name === 'Neo4j Kernel') || rows[0])?.versions?.[0] || 'unknown'
    state.neo4jVersion = version

    state.fulltext = await db.write(fulltextIndexStatement()).then(() => true, (err) => {
      log(`⚠️ Memory full-text index unavailable (${err.message}): memory search skips text matching`)
      return false
    })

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
  dropVectorIndexStatement,
  parseVersion,
  supportsVectorIndex,
  NEEDS_EMBEDDING,
  STALE_COUNT,
  STALE_BREAKDOWN,
  ADOPT_LEGACY,
  countStale,
  staleBreakdown,
  createMemoryIndexes,
  getMemoryIndexes
}
