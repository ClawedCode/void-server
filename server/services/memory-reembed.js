/**
 * Memory re-embedding
 *
 * After the embedding model changes size, memories embedded with the old model are left out of vector
 * search, and so are memories saved while the model was down, which have no embedding at all
 * (memory-indexes.js counts both as reembedNeeded). This job embeds them with the current model, from
 * Memories > Hygiene.
 *
 * - Batched: BATCH_SIZE memories per model request and per graph write, yielding to the event loop
 *   between batches.
 * - Resumable: each batch selects memories that still have no embedding of the model's size, so a run
 *   that is cancelled, fails or is cut off by a restart keeps the batches it finished and the next run
 *   carries on with the rest.
 * - One at a time: starting while a run is active is refused (409).
 * - Nothing half-written: a batch is written only when the model returned a vector of the right size
 *   for every memory in it, in one statement; a memory whose text changed since it was read is skipped
 *   (its edit already embedded it).
 * - Progress goes to the owner's sockets as `memory:reembed` (the job state below).
 */

const neo4j = require('neo4j-driver')
const { HttpError } = require('../lib/http-error')
const { getNeo4jService } = require('./neo4j-service')
const { getEmbeddingService } = require('./embedding-service')
const { getMemoryIndexes, countStale, NEEDS_EMBEDDING } = require('./memory-indexes')
const { broadcastToOwner } = require('../utils/broadcast')

const BATCH_SIZE = 32
const EVENT = 'memory:reembed'
const UNREACHABLE = 'The embedding model is not reachable: start Ollama (or check the embeddings model in Settings > AI) and try again'

const STALE_BATCH = `
  MATCH (m:Memory)
  WHERE ${NEEDS_EMBEDDING} AND m.id > $after
  RETURN m.id AS id, m.content AS content
  ORDER BY m.id
  LIMIT $limit`

const WRITE_BATCH = `
  UNWIND $rows AS row
  MATCH (m:Memory {id: row.id})
  WHERE m.content = row.content AND ${NEEDS_EMBEDDING}
  SET m.embedding = row.embedding
  RETURN m.id AS id`

const idleState = () => ({
  status: 'idle',
  dimension: null,
  total: 0,
  processed: 0,
  updated: 0,
  skipped: 0,
  startedAt: null,
  finishedAt: null,
  error: null
})

const yieldToEventLoop = () => new Promise(resolve => setImmediate(resolve))

/**
 * @param {object} deps
 * @param {{read: Function, write: Function}} deps.db
 * @param {{isAvailable: Function, getDimension: Function, generateEmbeddingsBatch: Function}} deps.embedding
 * @param {{ready: Function, ensureVectorDimension: Function, recount: Function}} deps.indexes
 * @param {Function} [deps.notify]  (event, payload) to the owner
 */
function createMemoryReembed({ db, embedding, indexes, notify = () => {}, log = console.log, batchSize = BATCH_SIZE }) {
  let state = idleState()
  let cancelRequested = false
  let running = null

  const snapshot = () => ({ ...state })
  const publish = () => notify(EVENT, snapshot())

  const reembedBatch = async (rows) => {
    const texts = rows.filter(r => typeof r.content === 'string' && r.content.trim())
    state.skipped += rows.length - texts.length
    if (texts.length) {
      const vectors = await embedding.generateEmbeddingsBatch(texts.map(r => r.content), { batchSize })
      const complete = vectors.length === texts.length && vectors.every(v => Array.isArray(v) && v.length === state.dimension)
      if (!complete) {
        const sizes = [...new Set(vectors.filter(Array.isArray).map(v => v.length))]
        throw new Error(sizes.length && !sizes.includes(state.dimension)
          ? `The embedding model now returns ${sizes.join('/')}-dimensional vectors instead of ${state.dimension}: start re-embedding again to use it`
          : `${UNREACHABLE}. Memories already re-embedded keep their new embeddings; start again to continue`)
      }
      const written = await db.write(WRITE_BATCH, {
        dimension: neo4j.int(state.dimension),
        rows: texts.map((r, i) => ({ id: r.id, content: r.content, embedding: vectors[i] }))
      })
      state.updated += written.length
      state.skipped += texts.length - written.length
    }
    state.processed += rows.length
  }

  const run = async () => {
    let after = ''
    while (!cancelRequested) {
      const rows = await db.read(STALE_BATCH, { dimension: neo4j.int(state.dimension), after, limit: neo4j.int(batchSize) })
      if (!rows.length) return 'done'
      after = rows[rows.length - 1].id
      await reembedBatch(rows)
      publish()
      await yieldToEventLoop()
    }
    return 'cancelled'
  }

  const finish = async (status, error = null) => {
    state.status = status
    state.error = error
    state.finishedAt = new Date().toISOString()
    running = null
    const counts = `${state.updated} re-embedded, ${state.skipped} skipped of ${state.total ?? '?'}`
    log(status === 'failed' ? `❌ Memory re-embed failed (${counts}): ${error}` : `🧠 Memory re-embed ${status}: ${counts}`)
    await indexes.recount().catch(err => log(`⚠️ Could not recount memories to re-embed: ${err.message}`))
    publish()
  }

  const start = async () => {
    if (running) throw new HttpError(409, 'Re-embedding is already running')
    if (!await embedding.isAvailable()) throw new HttpError(503, UNREACHABLE)
    const dimension = await embedding.getDimension()
    if (!dimension) throw new HttpError(503, UNREACHABLE)
    // Another start may have begun while the model was probed
    if (running) throw new HttpError(409, 'Re-embedding is already running')

    // total stays null until the memories to re-embed are counted
    state = { ...idleState(), status: 'running', dimension, total: null, startedAt: new Date().toISOString() }
    cancelRequested = false
    running = (async () => {
      await indexes.ready()
      await indexes.ensureVectorDimension(dimension)
      state.total = await countStale(db, dimension)
      log(`🧠 Re-embedding ${state.total} memories with ${dimension}-dimensional embeddings`)
      publish()
      return run()
    })()
    running
      .then(status => finish(status), err => finish('failed', err.message))
      .catch(err => log(`⚠️ Memory re-embed could not report its result: ${err.message}`))
    return snapshot()
  }

  const cancel = () => {
    if (!running) throw new HttpError(409, 'Re-embedding is not running')
    cancelRequested = true
    log('🧠 Memory re-embed cancel requested: stopping after the current batch')
    return snapshot()
  }

  return { start, cancel, status: snapshot, isRunning: () => Boolean(running) }
}

let instance = null

function getMemoryReembed() {
  if (!instance) {
    instance = createMemoryReembed({
      db: getNeo4jService(),
      embedding: getEmbeddingService(),
      indexes: getMemoryIndexes(),
      notify: broadcastToOwner
    })
  }
  return instance
}

module.exports = { EVENT, STALE_BATCH, WRITE_BATCH, createMemoryReembed, getMemoryReembed }
