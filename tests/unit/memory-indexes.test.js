// Memory index lifecycle: creation statements, version gating and embedding-dimension changes.
const test = require('node:test')
const assert = require('node:assert/strict')
const neo4jDriver = require('neo4j-driver')

const {
  VECTOR_INDEX_NAME,
  FULLTEXT_INDEX_NAME,
  vectorIndexStatement,
  fulltextIndexStatement,
  idIndexStatement,
  dropVectorIndexStatement,
  parseVersion,
  supportsVectorIndex,
  createMemoryIndexes
} = require('../../server/services/memory-indexes')

test('index names are fixed constants', () => {
  assert.equal(VECTOR_INDEX_NAME, 'memory_embedding_vector')
  assert.equal(FULLTEXT_INDEX_NAME, 'memory_text_fulltext')
})

test('vector index statement is idempotent, cosine, and uses the given dimension', () => {
  const cypher = vectorIndexStatement(1024)
  assert.match(cypher, /^CREATE VECTOR INDEX memory_embedding_vector IF NOT EXISTS/)
  assert.match(cypher, /FOR \(m:Memory\) ON \(m\.embedding\)/)
  assert.match(cypher, /`vector\.dimensions`: 1024/)
  assert.match(cypher, /`vector\.similarity_function`: 'cosine'/)
})

test('vector index statement refuses a dimension that is not a sane integer', () => {
  for (const bad of [0, -3, 1.5, '768', null, 100000]) {
    assert.throws(() => vectorIndexStatement(bad), /dimension/)
  }
})

test('full-text index statement is idempotent and covers the memory text fields', () => {
  assert.equal(
    fulltextIndexStatement(),
    'CREATE FULLTEXT INDEX memory_text_fulltext IF NOT EXISTS FOR (m:Memory) ON EACH [m.content, m.context, m.impact]'
  )
  assert.equal(dropVectorIndexStatement(), 'DROP INDEX memory_embedding_vector IF EXISTS')
})

test('vector indexes need Neo4j 5.11 or later', () => {
  assert.deepEqual(parseVersion('5.26.0'), [5, 26, 0])
  assert.deepEqual(parseVersion('2025.01.0'), [2025, 1, 0])
  assert.equal(supportsVectorIndex('5.11.0'), true)
  assert.equal(supportsVectorIndex('5.26.3'), true)
  assert.equal(supportsVectorIndex('2025.06.0'), true)
  assert.equal(supportsVectorIndex('5.10.0'), false)
  assert.equal(supportsVectorIndex('4.4.30'), false)
  assert.equal(supportsVectorIndex('garbage'), false)
})

// The stale breakdown of `stale` memories, all embedded at 768 dimensions by an older model
const breakdownRows = (stale) => (stale ? [{ model: 'old-embed', dimension: neo4jDriver.int(768), recorded: true, count: neo4jDriver.int(stale) }] : [])
const byModel = (count) => [{ model: 'old-embed', dimension: 768, recorded: true, count }]

// Fake db: answers dbms.components, SHOW INDEXES and the stored-dimension queries from `state`.
const fakeDb = (state = {}) => {
  const s = { version: '5.26.0', indexes: [], storedDimension: null, stale: 0, legacyModel: null, failCreateVector: false, ...state }
  const writes = []
  const reads = []
  const db = {
    writes,
    reads,
    read: async (cypher, params) => {
      reads.push({ cypher, params })
      if (cypher.includes('dbms.components')) return [{ versions: [s.version], edition: 'community' }]
      if (cypher.startsWith('SHOW INDEXES')) return s.indexes
      if (cypher.includes('size(m.embedding) AS dimension')) return s.storedDimension ? [{ dimension: neo4jDriver.int(s.storedDimension) }] : []
      if (cypher.includes('RETURN count(m) AS indexed')) return [{ indexed: neo4jDriver.int(s.indexed ?? 0) }]
      if (cypher.includes('RETURN model, dimension, recorded, count(*) AS count')) return breakdownRows(s.stale)
      if (cypher.includes('size(m.embedding) <> $dimension')) return [{ stale: neo4jDriver.int(s.stale) }]
      throw new Error(`unexpected read: ${cypher}`)
    },
    write: async (cypher, params) => {
      writes.push(cypher)
      if (cypher.startsWith('CREATE VECTOR INDEX') && s.failCreateVector) throw new Error('Invalid input VECTOR')
      if (cypher.startsWith('CREATE VECTOR INDEX')) {
        const dim = Number(cypher.match(/dimensions`: (\d+)/)[1])
        s.indexes = s.indexes.filter(i => i.name !== VECTOR_INDEX_NAME)
          .concat({ name: VECTOR_INDEX_NAME, type: 'VECTOR', state: 'ONLINE', options: { indexConfig: { 'vector.dimensions': neo4jDriver.int(dim) } } })
      }
      if (cypher.startsWith('DROP INDEX')) s.indexes = s.indexes.filter(i => i.name !== VECTOR_INDEX_NAME)
      if (cypher.startsWith('CALL db.awaitIndex')) return []
      if (cypher.includes('MERGE (v:EmbeddingVersioning')) {
        s.legacyModel = s.legacyModel ?? params.model
        return [{ model: s.legacyModel }]
      }
      return []
    }
  }
  db.state = s
  return db
}

const embeddingWith = (dimension) => ({ getDimension: async () => dimension })

const make = (db, dimension, logs = []) =>
  createMemoryIndexes({ db, embedding: embeddingWith(dimension), log: (m) => logs.push(m) })

test('ensure creates the full-text and vector indexes with the model dimension', async () => {
  const db = fakeDb()
  const idx = make(db, 768)
  await idx.ensure()
  assert.ok(db.writes.includes(fulltextIndexStatement()))
  assert.ok(db.writes.includes(vectorIndexStatement(768)))
  const s = idx.status()
  assert.equal(s.fulltext, true)
  assert.equal(s.vectorSupported, true)
  assert.equal(s.vectorDimension, 768)
  assert.equal(s.reembedNeeded, null)
})

test('ensure is idempotent: concurrent callers share one run', async () => {
  const db = fakeDb()
  const idx = make(db, 768)
  await Promise.all([idx.ensure(), idx.ensure(), idx.ready()])
  assert.equal(db.writes.filter(w => w.startsWith('CREATE FULLTEXT')).length, 1)
})

test('with Ollama down the dimension comes from a stored embedding', async () => {
  const db = fakeDb({ storedDimension: 384 })
  const idx = make(db, null)
  await idx.ensure()
  assert.ok(db.writes.includes(vectorIndexStatement(384)))
  assert.equal(idx.status().dimensionSource, 'stored-embedding')
})

test('a model that is slow to report its dimension does not hold up the setup', async () => {
  const logs = []
  const db = fakeDb({ storedDimension: 384 })
  const idx = createMemoryIndexes({ db, embedding: { getDimension: () => new Promise(() => {}) }, probeTimeoutMs: 20, log: (m) => logs.push(m) })
  await idx.ensure()
  assert.ok(db.writes.includes(vectorIndexStatement(384)))
  assert.equal(idx.status().dimensionSource, 'stored-embedding')
  assert.ok(logs.some(l => l.includes('⚠️') && l.includes('20ms')))
})

test('a failing dimension probe is treated like an unreachable model', async () => {
  const logs = []
  const db = fakeDb()
  const idx = createMemoryIndexes({ db, embedding: { getDimension: async () => { throw new Error('fetch failed') } }, log: (m) => logs.push(m) })
  await idx.ensure()
  assert.equal(idx.status().checked, true)
  assert.equal(idx.status().vectorDimension, null)
  assert.ok(logs.some(l => l.includes('fetch failed')))
})

test('with no dimension known the vector index is deferred, not guessed', async () => {
  const logs = []
  const db = fakeDb()
  const idx = make(db, null, logs)
  await idx.ensure()
  assert.ok(!db.writes.some(w => w.startsWith('CREATE VECTOR')))
  assert.equal(idx.status().vectorDimension, null)
  assert.ok(logs.some(l => l.includes('deferred')))
})

test('an old Neo4j skips the vector index and warns that search uses the fallback', async () => {
  const logs = []
  const db = fakeDb({ version: '5.10.0' })
  const idx = make(db, 768, logs)
  await idx.ensure()
  assert.ok(db.writes.includes(fulltextIndexStatement()))
  assert.ok(!db.writes.some(w => w.startsWith('CREATE VECTOR')))
  assert.equal(idx.status().vectorSupported, false)
  assert.ok(logs.some(l => l.startsWith('⚠️') && l.includes('5.10.0') && l.includes('5.11')))
})

test('a failed vector index creation is treated as unsupported, loudly', async () => {
  const logs = []
  const idx = make(fakeDb({ failCreateVector: true }), 768, logs)
  await idx.ensure()
  assert.equal(idx.status().vectorSupported, false)
  assert.ok(logs.some(l => l.startsWith('⚠️') && l.includes('Invalid input VECTOR')))
})

test('an existing index with the same dimension is left alone', async () => {
  const existing = { name: VECTOR_INDEX_NAME, type: 'VECTOR', state: 'ONLINE', options: { indexConfig: { 'vector.dimensions': neo4jDriver.int(768) } } }
  const db = fakeDb({ indexes: [existing] })
  await make(db, 768).ensure()
  assert.ok(!db.writes.some(w => w.startsWith('DROP INDEX')))
})

test('a dimension change drops and re-creates the index and reports re-embedding', async () => {
  const logs = []
  const existing = { name: VECTOR_INDEX_NAME, type: 'VECTOR', state: 'ONLINE', options: { indexConfig: { 'vector.dimensions': neo4jDriver.int(768) } } }
  const db = fakeDb({ indexes: [existing], stale: 42 })
  const idx = make(db, 1024, logs)
  await idx.ensure()
  const drop = db.writes.indexOf(dropVectorIndexStatement())
  const create = db.writes.indexOf(vectorIndexStatement(1024))
  assert.ok(drop >= 0 && create > drop, 'drop before create')
  assert.deepEqual(idx.status().reembedNeeded, { count: 42, dimension: 1024, model: null, previousDimension: 768, byModel: byModel(42) })
  assert.ok(logs.some(l => l.includes('768') && l.includes('1024')))
  assert.ok(logs.some(l => l.includes('42') && l.includes('re-embed')))
  const staleQuery = db.reads.find(r => r.cypher.includes('size(m.embedding) <> $dimension'))
  assert.equal(staleQuery.params.dimension.toNumber(), 1024)
})

test('ensureVectorDimension at query time rebuilds for a new dimension once', async () => {
  const existing = { name: VECTOR_INDEX_NAME, type: 'VECTOR', state: 'ONLINE', options: { indexConfig: { 'vector.dimensions': neo4jDriver.int(768) } } }
  const db = fakeDb({ indexes: [existing] })
  const idx = make(db, 768)
  await idx.ensure()
  await Promise.all([idx.ensureVectorDimension(3), idx.ensureVectorDimension(3)])
  assert.equal(db.writes.filter(w => w === vectorIndexStatement(3)).length, 1)
  assert.equal(idx.status().vectorDimension, 3)
})

test('reset forgets the state so the next ensure runs again (reconnect)', async () => {
  const db = fakeDb()
  const idx = make(db, 768)
  await idx.ensure()
  idx.reset()
  await idx.ensure()
  assert.equal(db.writes.filter(w => w.startsWith('CREATE FULLTEXT')).length, 2)
})

test('recount refreshes the re-embed count for the current dimension and keeps the previous one', async () => {
  const existing = { name: VECTOR_INDEX_NAME, type: 'VECTOR', state: 'ONLINE', options: { indexConfig: { 'vector.dimensions': neo4jDriver.int(768) } } }
  let stale = 42
  const db = fakeDb({ indexes: [existing] })
  const read = db.read
  db.read = async (cypher, params) =>
    cypher.includes('RETURN model, dimension, recorded, count(*) AS count') ? breakdownRows(stale) : read(cypher, params)
  const idx = make(db, 1024)
  await idx.ensure()
  assert.equal(idx.status().reembedNeeded.count, 42)
  stale = 5
  assert.deepEqual((await idx.recount()).reembedNeeded, { count: 5, dimension: 1024, model: null, previousDimension: 768, byModel: byModel(5) })
  stale = 0
  assert.equal((await idx.recount()).reembedNeeded, null)
})

test('recount does nothing before the vector dimension is known', async () => {
  const db = fakeDb()
  const idx = make(db, null)
  await idx.ensure()
  const reads = db.reads.length
  assert.equal((await idx.recount()).reembedNeeded, null)
  assert.equal(db.reads.length, reads)
})

test('a Memory.id index is created for id lookups, unless one exists under any name', async () => {
  assert.equal(idIndexStatement(), 'CREATE INDEX memory_id IF NOT EXISTS FOR (m:Memory) ON (m.id)')
  const fresh = fakeDb()
  await make(fresh, 768).ensure()
  assert.ok(fresh.writes.includes(idIndexStatement()))

  const constrained = fakeDb({ indexes: [{ name: 'constraint_memory_id', labelsOrTypes: ['Memory'], properties: ['id'] }] })
  await make(constrained, 768).ensure()
  assert.ok(!constrained.writes.includes(idIndexStatement()), 'an index a constraint brings is kept, not doubled')

  const logs = []
  const failing = fakeDb()
  const write = failing.write
  failing.write = async (cypher, params) => {
    if (cypher === idIndexStatement()) throw new Error('no permission')
    return write(cypher, params)
  }
  const idx = make(failing, 768, logs)
  await idx.ensure()
  assert.equal(idx.status().vectorDimension, 768, 'the other indexes are still set up')
  assert.ok(logs.some(l => l.includes('no permission')))
})

const {
  NEEDS_EMBEDDING,
  STALE_BREAKDOWN
} = require('../../server/services/memory-indexes')

// An embedding service stand-in whose model (name and size) the test can switch
const switchable = (model, dimension) => {
  const e = { model, dimension }
  return Object.assign(e, { getDimension: async () => e.dimension, modelKey: () => e.model })
}

test('a memory needs re-embedding when its recorded model is another one, even at the same size', () => {
  assert.match(NEEDS_EMBEDDING, /\$model IS NOT NULL AND coalesce\(m\.embeddingModel, \$legacyModel\) IS NOT NULL/)
  assert.match(STALE_BREAKDOWN, /coalesce\(m\.embeddingModel, \$legacyModel\) END AS model/)
})

test('embeddings without a recorded model count as the legacy model: the model of the first setup, kept in the graph', async () => {
  const db = fakeDb()
  const idx = createMemoryIndexes({ db, embedding: switchable('nomic-embed-text', 768), log: () => {} })
  await idx.ensure()
  assert.equal(idx.status().legacyModel, 'nomic-embed-text')
  const stale = db.reads.find(r => r.cypher === STALE_BREAKDOWN)
  assert.deepEqual([stale.params.model, stale.params.legacyModel], ['nomic-embed-text', 'nomic-embed-text'])
  assert.ok(!db.writes.some(w => /SET m\.embeddingModel/.test(w)), 'no memory is relabelled')
})

test('a boot probe that fails, then a switch of model, leaves old vectors counted for re-embedding', async () => {
  const db = fakeDb({ storedDimension: 768 })
  const embedding = switchable('nomic-embed-text', null)
  const idx = createMemoryIndexes({ db, embedding, log: () => {} })
  await idx.ensure()
  assert.equal(idx.status().dimensionSource, 'stored-embedding')
  assert.equal(idx.status().legacyModel, 'nomic-embed-text', 'decided at the first setup even without the model')

  // Ollama comes up with another model of the same size, after a restart too
  Object.assign(embedding, { model: 'embeddinggemma', dimension: 768 })
  idx.reset()
  await idx.ensure()
  await idx.recheck()
  assert.equal(idx.status().legacyModel, 'nomic-embed-text', 'never relabelled with the new model')
  const last = db.reads.filter(r => r.cypher === STALE_BREAKDOWN).at(-1)
  assert.deepEqual([last.params.model, last.params.legacyModel], ['embeddinggemma', 'nomic-embed-text'])
  assert.match(NEEDS_EMBEDDING, /coalesce\(m\.embeddingModel, \$legacyModel\) <> \$model/)
})

test('switching to another model of the same size counts its memories as needing re-embedding', async () => {
  const db = fakeDb()
  const embedding = switchable('nomic-embed-text', 768)
  const idx = createMemoryIndexes({ db, embedding, log: () => {} })
  await idx.ensure()
  assert.equal(idx.status().reembedNeeded, null)

  embedding.model = 'embeddinggemma'
  db.state.stale = 30
  const after = await idx.recheck()
  assert.equal(after.vectorDimension, 768)
  assert.ok(!db.writes.some(w => w.startsWith('DROP INDEX')), 'the index stays: same size')
  assert.equal(after.embeddingModel, 'embeddinggemma')
  assert.deepEqual(after.reembedNeeded, { count: 30, dimension: 768, model: 'embeddinggemma', previousDimension: null, byModel: byModel(30) })
  assert.equal(db.reads.filter(r => r.cypher === STALE_BREAKDOWN).at(-1).params.model, 'embeddinggemma')
})

test('switching to a model of another size re-creates the index through recheck', async () => {
  const db = fakeDb()
  const embedding = switchable('nomic-embed-text', 768)
  const idx = createMemoryIndexes({ db, embedding, log: () => {} })
  await idx.ensure()
  Object.assign(embedding, { model: 'mxbai-embed-large', dimension: 1024 })
  db.state.stale = 7
  const after = await idx.recheck()
  assert.ok(db.writes.includes(vectorIndexStatement(1024)))
  assert.equal(after.vectorDimension, 1024)
  assert.equal(after.reembedNeeded.previousDimension, 768)
  assert.equal(after.reembedNeeded.model, 'mxbai-embed-large')
})

test('recheck before the first setup does nothing: the setup reads the model itself', async () => {
  const db = fakeDb()
  const idx = createMemoryIndexes({ db, embedding: switchable('nomic-embed-text', 768), log: () => {} })
  await idx.recheck()
  assert.equal(db.reads.length, 0)
  assert.equal(db.writes.length, 0)
})

const { vectorCandidates, MAX_VECTOR_CANDIDATES } = require('../../server/services/memory-indexes')

test('vector candidates widen by the share of the index that is another model\'s, up to a cap', () => {
  assert.equal(vectorCandidates(40, { indexedCount: 312, otherModelCount: 0 }), 40, 'nothing stale: as asked')
  assert.equal(vectorCandidates(40, {}), 40)
  // 300 old-model and 12 current-model memories: 40 * 312 / 12
  assert.equal(vectorCandidates(40, { indexedCount: 312, otherModelCount: 300 }), 1040)
  assert.equal(vectorCandidates(10, { indexedCount: 1000, otherModelCount: 100 }), 12)
  assert.equal(vectorCandidates(40, { indexedCount: 100000, otherModelCount: 99990 }), MAX_VECTOR_CANDIDATES)
  assert.equal(vectorCandidates(40, { indexedCount: 300, otherModelCount: 300 }), 300, 'none current: the whole index, capped')
})

test('the index status counts the indexed memories and those of another model among them', async () => {
  const db = fakeDb({ stale: 300, indexed: 312 })
  const idx = createMemoryIndexes({ db, embedding: switchable('embeddinggemma', 768), log: () => {} })
  await idx.ensure()
  const s = idx.status()
  assert.equal(s.indexedCount, 312)
  assert.equal(s.otherModelCount, 300, 'the 768-dim stale group is in the index')
  assert.equal(vectorCandidates(40, s), 1040)
})
