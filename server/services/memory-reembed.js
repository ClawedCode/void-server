/**
 * Memory re-embedding
 *
 * After the embedding model changes size, memories embedded with the old model are left out of vector
 * search; after a switch to another model of the same size they are still searched but compared with
 * vectors of a different model; memories saved while the model was down, or by a bulk import that embeds
 * afterwards, have no embedding at all (memory-indexes.js counts all three as reembedNeeded). This job
 * embeds them with the current model and records the model on each (m.embeddingModel), from
 * Memories > Hygiene, and after a bulk import (backfill).
 *
 * - Batched: BATCH_SIZE memories per model request and per graph write, yielding to the event loop
 *   between batches.
 * - Resumable: each batch selects memories that still have no embedding of the model's size, so a run
 *   that is cancelled, fails or is cut off by a restart keeps the batches it finished and the next run
 *   carries on with the rest.
 * - One at a time: starting while a run is active is refused (409).
 * - Nothing half-written: each memory is written with a vector of the right size and the model's name, in
 *   one statement per batch; a memory whose text changed since it was read is skipped (its edit already
 *   embedded it, or left it for the next pass). A batch the model did not answer at all stops the run (the
 *   model is down); a memory the model refused on its own is counted as failed and left for the next run.
 *   A model that changes size or name mid-run stops it, so no vector is recorded under the wrong model.
 * - Backfill: backfill() starts a run when none is active, or makes the active run go over the graph once
 *   more when it reaches the end, so memories written during a run are not missed.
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
  SET m.embedding = row.embedding, m.embeddingModel = $model
  RETURN m.id AS id`

const idleState = () => ({
  status: 'idle',
  dimension: null,
  model: null,
  total: 0,
  processed: 0,
  updated: 0,
  skipped: 0,
  failed: 0,
  startedAt: null,
  finishedAt: null,
  error: null
})

const yieldToEventLoop = () => new Promise(resolve => setImmediate(resolve))

/**
 * @param {object} deps
 * @param {{read: Function, write: Function}} deps.db
 * @param {{isAvailable: Function, getDimension: Function, generateEmbeddingsBatch: Function, modelKey?: Function}} deps.embedding
 * @param {{ready: Function, ensureVectorDimension: Function, recount: Function}} deps.indexes
 * @param {Function} [deps.notify]  (event, payload) to the owner
 */
function createMemoryReembed({ db, embedding, indexes, notify = () => {}, log = console.log, batchSize = BATCH_SIZE }) {
  let state = idleState()
  let cancelRequested = false
  let again = false
  let running = null

  const modelOf = () => embedding.modelKey?.() || null
  // The model embeddings without a recorded one count as (memory-indexes.js), read once the indexes are set up
  let legacyModel = null
  const params = (extra) => ({ dimension: neo4j.int(state.dimension), model: state.model, legacyModel, ...extra })

  const snapshot = () => ({ ...state })
  const publish = () => notify(EVENT, snapshot())

  const reembedBatch = async (rows) => {
    const texts = rows.filter(r => typeof r.content === 'string' && r.content.trim())
    state.skipped += rows.length - texts.length
    if (texts.length) {
      const vectors = await embedding.generateEmbeddingsBatch(texts.map(r => r.content), { batchSize })
      const answered = vectors.filter(Array.isArray)
      if (answered.length === 0) {
        throw new Error(`${UNREACHABLE}. Memories already re-embedded keep their new embeddings; start again to continue`)
      }
      const sizes = [...new Set(answered.map(v => v.length))]
      if (sizes.some(size => size !== state.dimension)) {
        throw new Error(`The embedding model now returns ${sizes.join('/')}-dimensional vectors instead of ${state.dimension}: start re-embedding again to use it`)
      }
      if (modelOf() !== state.model) {
        throw new Error(`The embedding model changed from ${state.model} to ${modelOf()} while re-embedding: start again to use it`)
      }
      const rows = texts.flatMap((r, i) => (Array.isArray(vectors[i]) ? [{ id: r.id, content: r.content, embedding: vectors[i] }] : []))
      state.failed += texts.length - rows.length
      const written = await db.write(WRITE_BATCH, params({ rows }))
      state.updated += written.length
      state.skipped += rows.length - written.length
    }
    state.processed += rows.length
  }

  const run = async () => {
    let after = ''
    while (!cancelRequested) {
      const rows = await db.read(STALE_BATCH, params({ after, limit: neo4j.int(batchSize) }))
      if (!rows.length) {
        if (!again) return 'done'
        // Memories written during this pass may sort before the cursor: go over the graph once more
        again = false
        after = ''
        state.total = state.processed + await countStale(db, state.dimension, state.model, legacyModel)
        publish()
        continue
      }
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
    const counts = `${state.updated} re-embedded, ${state.skipped} skipped, ${state.failed} failed of ${state.total ?? '?'}`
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
    state = { ...idleState(), status: 'running', dimension, model: modelOf(), total: null, startedAt: new Date().toISOString() }
    cancelRequested = false
    again = false
    running = (async () => {
      await indexes.ready()
      await indexes.ensureVectorDimension(dimension)
      legacyModel = indexes.status?.().legacyModel || null
      state.total = await countStale(db, dimension, state.model, legacyModel)
      log(`🧠 Re-embedding ${state.total} memories with ${dimension}-dimensional embeddings from ${state.model || 'the current model'}`)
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

  /**
   * Embed whatever needs it, without the caller waiting: after a bulk import that saved memories unembedded.
   * Joins an active run (it goes over the graph once more at the end). Resolves 'started', 'joined' or
   * 'unavailable' (the model is down: the memories wait for a re-embed from Memories > Hygiene); never throws.
   */
  const backfill = async () => {
    if (running) {
      again = true
      return 'joined'
    }
    return start().then(() => 'started', (err) => {
      if (err.status === 409) {
        again = true
        return 'joined'
      }
      log(`📊 Embedding of imported memories deferred: ${err.message}`)
      return 'unavailable'
    })
  }

  return { start, cancel, backfill, status: snapshot, isRunning: () => Boolean(running) }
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
