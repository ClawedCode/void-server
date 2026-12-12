// Memory re-embed job: batches, progress events, one run at a time, resume after a cancel or a model
// outage, and nothing written for a batch the model did not fully answer. No Neo4j or model server:
// an in-memory graph and the fake embedder stand in.
const test = require('node:test')
const assert = require('node:assert/strict')

const { createMemoryReembed, EVENT, STALE_BATCH, WRITE_BATCH } = require('../../server/services/memory-reembed')
const { STALE_COUNT } = require('../../server/services/memory-indexes')
const { EmbeddingService } = require('../../server/services/embedding-service')
const { fakeOllamaFetch, fakeEmbed } = require('./helpers/fake-embedder')

const DIM = 8
const num = (v) => (v && typeof v.toNumber === 'function' ? v.toNumber() : v)

// Memories m01..mNN with old 4-dimensional embeddings (or none); answers the job's queries and the stale
// count the way NEEDS_EMBEDDING selects: no embedding (and some text), or an embedding of another size.
const fakeGraph = (count, { content = (i) => `memory number ${i}`, embedding = () => [0, 0, 0, 1] } = {}) => {
  const memories = new Map()
  for (let i = 1; i <= count; i++) {
    const id = `m${String(i).padStart(2, '0')}`
    memories.set(id, { id, content: content(i), embedding: embedding(i) })
  }
  const stale = (m, dimension) => (m.embedding == null ? m.content.trim() !== '' : m.embedding.length !== dimension)
  const db = {
    memories,
    writes: 0,
    onRead: null,
    read: async (cypher, params) => {
      const dimension = num(params.dimension)
      if (cypher.includes('AS stale')) return [{ stale: [...memories.values()].filter(m => stale(m, dimension)).length }]
      if (cypher.includes('m.id > $after')) {
        await db.onRead?.()
        return [...memories.values()]
          .filter(m => stale(m, dimension) && m.id > params.after)
          .sort((a, b) => a.id.localeCompare(b.id))
          .slice(0, num(params.limit))
          .map(({ id, content }) => ({ id, content }))
      }
      throw new Error(`unexpected read: ${cypher}`)
    },
    write: async (cypher, params) => {
      assert.match(cypher, /UNWIND \$rows/)
      db.writes++
      const dimension = num(params.dimension)
      return params.rows.flatMap(row => {
        const m = memories.get(row.id)
        if (!m || m.content !== row.content || !stale(m, dimension)) return []
        m.embedding = row.embedding
        return [{ id: m.id }]
      })
    }
  }
  return db
}

// A real EmbeddingService over the fake Ollama; `fail()` makes the model stop answering embeddings.
const fakeEmbedding = ({ dimension = DIM } = {}) => {
  const ollama = fakeOllamaFetch({ dimension })
  const control = { down: false, dimension }
  const fetchImpl = async (url, opts = {}) => {
    if (control.down) throw new Error('ECONNREFUSED')
    if ((opts.method || 'GET') === 'POST' && control.dimension !== dimension) {
      const { input } = JSON.parse(opts.body)
      return { ok: true, json: async () => ({ data: [].concat(input).map((t, index) => ({ index, embedding: fakeEmbed(t, control.dimension) })) }) }
    }
    return ollama(url, opts)
  }
  const service = new EmbeddingService({ env: {}, getConfig: () => ({ presets: {}, assignments: {}, runtimes: {} }), fetchImpl })
  return { service, control }
}

const fakeIndexes = () => ({
  calls: [],
  async ready () { this.calls.push('ready') },
  async ensureVectorDimension (d) { this.calls.push(`dimension:${d}`) },
  async recount () { this.calls.push('recount') }
})

const setup = ({ count = 5, batchSize = 2, graph, dimension } = {}) => {
  const db = graph || fakeGraph(count)
  const { service, control } = fakeEmbedding({ dimension })
  const indexes = fakeIndexes()
  const events = []
  const waiters = []
  const notify = (event, payload) => {
    assert.equal(event, EVENT)
    events.push(payload)
    waiters.filter(w => w.status === payload.status).forEach(w => w.resolve(payload))
  }
  const job = createMemoryReembed({ db, embedding: service, indexes, notify, log: () => {}, batchSize })
  const ended = () => new Promise(resolve => {
    for (const status of ['done', 'failed', 'cancelled']) waiters.push({ status, resolve })
  })
  return { db, job, control, indexes, events, ended }
}

const embeddedNow = (db) => [...db.memories.values()].filter(m => m.embedding?.length === DIM).map(m => m.id)

test('the count, the batch read and the batch write all select memories with no embedding as well as stale ones', () => {
  for (const cypher of [STALE_COUNT, STALE_BATCH, WRITE_BATCH]) {
    assert.match(cypher, /m\.embedding IS NULL AND trim\(coalesce\(m\.content, ''\)\) <> ''/)
    assert.match(cypher, /OR size\(m\.embedding\) <> \$dimension/)
    assert.doesNotMatch(cypher, /m\.embedding IS NOT NULL/)
  }
})

test('memories saved without an embedding are embedded too; one with no text is neither counted nor touched', async () => {
  const graph = fakeGraph(4, {
    content: (i) => (i === 4 ? '' : `memory number ${i}`),
    embedding: (i) => (i === 2 ? [0, 0, 0, 1] : null)
  })
  const { db, job, ended } = setup({ graph, batchSize: 10 })
  await job.start()
  const done = await ended()
  assert.equal(done.status, 'done')
  assert.equal(done.total, 3)
  assert.equal(done.updated, 3)
  assert.deepEqual(embeddedNow(db), ['m01', 'm02', 'm03'])
  assert.equal(db.memories.get('m04').embedding, null)
})

test('re-embeds every stale memory in batches, reporting progress to the owner', async () => {
  const { db, job, indexes, events, ended } = setup({ count: 5, batchSize: 2 })
  const started = await job.start()
  assert.equal(started.status, 'running')
  assert.equal(started.dimension, DIM)
  assert.equal(job.isRunning(), true)
  const final = await ended()
  assert.equal(final.status, 'done')
  assert.equal(final.total, 5)
  assert.equal(final.processed, 5)
  assert.equal(final.updated, 5)
  assert.equal(final.error, null)
  assert.ok(final.finishedAt)
  assert.equal(embeddedNow(db).length, 5)
  assert.deepEqual(db.memories.get('m01').embedding, fakeEmbed('memory number 1', DIM))
  assert.equal(db.writes, 3, 'one write per batch of 2')
  assert.deepEqual(events.filter(e => e.status === 'running').map(e => e.processed), [0, 2, 4, 5])
  assert.deepEqual(indexes.calls, ['ready', `dimension:${DIM}`, 'recount'])
  assert.equal(job.isRunning(), false)
  assert.equal(job.status().status, 'done')
})

test('a second start while a run is active is refused with 409', async () => {
  const { job, ended } = setup()
  await job.start()
  await assert.rejects(job.start(), (err) => err.status === 409)
  await ended()
})

test('an unreachable embedding model is a clear 503 before anything is touched', async () => {
  const { db, job, control, events } = setup()
  control.down = true
  await assert.rejects(job.start(), (err) => err.status === 503 && /embedding model is not reachable/.test(err.message))
  assert.equal(db.writes, 0)
  assert.equal(events.length, 0)
  assert.equal(job.status().status, 'idle')
})

test('a model outage mid-run fails clearly, keeps finished batches, writes nothing for the failed one, and a new run resumes', async () => {
  const { db, job, control, ended } = setup({ count: 5, batchSize: 2 })
  let reads = 0
  db.onRead = async () => { if (++reads === 2) control.down = true }
  await job.start()
  const failed = await ended()
  assert.equal(failed.status, 'failed')
  assert.match(failed.error, /not reachable/)
  assert.equal(failed.updated, 2)
  assert.deepEqual(embeddedNow(db), ['m01', 'm02'])
  assert.equal(db.writes, 1)

  control.down = false
  db.onRead = null
  await job.start()
  const done = await ended()
  assert.equal(done.status, 'done')
  assert.equal(done.total, 3, 'only the rest is left')
  assert.equal(embeddedNow(db).length, 5)
})

test('a model that changes size mid-run stops the job without writing the odd vectors', async () => {
  const { db, job, control, ended } = setup({ count: 4, batchSize: 2 })
  let reads = 0
  db.onRead = async () => { if (++reads === 2) control.dimension = DIM * 2 }
  await job.start()
  const failed = await ended()
  assert.equal(failed.status, 'failed')
  assert.match(failed.error, /16-dimensional vectors instead of 8/)
  assert.deepEqual(embeddedNow(db), ['m01', 'm02'])
  assert.ok([...db.memories.values()].every(m => m.embedding.length !== DIM * 2))
})

test('cancel stops after the current batch and the next run picks up the rest', async () => {
  const { db, job, ended } = setup({ count: 6, batchSize: 2 })
  let reads = 0
  db.onRead = async () => { if (++reads === 1) job.cancel() }
  await job.start()
  const cancelled = await ended()
  assert.equal(cancelled.status, 'cancelled')
  assert.equal(cancelled.updated, 2)
  assert.throws(() => job.cancel(), (err) => err.status === 409)

  db.onRead = null
  await job.start()
  assert.equal((await ended()).updated, 4)
  assert.equal(embeddedNow(db).length, 6)
})

test('memories with no text, or edited since they were read, are skipped rather than overwritten', async () => {
  const graph = fakeGraph(4, { content: (i) => (i === 2 ? '   ' : `memory number ${i}`) })
  const { db, job, ended } = setup({ graph, batchSize: 10 })
  // An edit lands between the read and the write: its own save re-embedded it
  const write = graph.write
  graph.write = async (cypher, params) => {
    graph.memories.get('m03').content = 'edited'
    return write(cypher, params)
  }
  await job.start()
  const done = await ended()
  assert.equal(done.status, 'done')
  assert.equal(done.updated, 2)
  assert.equal(done.skipped, 2)
  assert.equal(done.processed, 4)
  assert.deepEqual(embeddedNow(db), ['m01', 'm04'])
})

test('nothing to re-embed finishes at once with zero counts', async () => {
  const { job, ended } = setup({ count: 0 })
  await job.start()
  const done = await ended()
  assert.equal(done.status, 'done')
  assert.equal(done.total, 0)
  assert.equal(done.updated, 0)
})

test('the job yields to the event loop between batches', async () => {
  const { job, ended } = setup({ count: 6, batchSize: 1 })
  let ticks = 0
  const tick = () => { ticks++; if (job.isRunning()) setImmediate(tick) }
  await job.start()
  setImmediate(tick)
  await ended()
  assert.ok(ticks >= 3, `other work ran during the job (${ticks} ticks)`)
})
