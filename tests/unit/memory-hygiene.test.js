// Memory hygiene: duplicate grouping, the merge transaction, missing sources and backfill validation.
const test = require('node:test')
const assert = require('node:assert/strict')
const neo4jDriver = require('neo4j-driver')

const {
  normalizeText,
  groupDuplicatePairs,
  parseThreshold,
  validateMerge,
  validateBackfill,
  createMemoryHygiene,
  MERGE_STATEMENTS
} = require('../../server/services/memory-hygiene')
const { VECTOR_INDEX_NAME } = require('../../server/services/memory-indexes')

const status400 = (fn) => assert.throws(fn, (err) => err.status === 400)

// ---------- pure helpers ----------

test('normalizeText folds case, punctuation and whitespace', () => {
  assert.equal(normalizeText('  The VOID, whispers!\n\n'), 'the void whispers')
  assert.equal(normalizeText('Café'), normalizeText('CAFÉ'))
  assert.equal(normalizeText('...'), '')
  assert.equal(normalizeText(null), '')
})

test('groupDuplicatePairs joins chains into one group and keeps every reason', () => {
  const groups = groupDuplicatePairs([
    { a: 'm1', b: 'm2', similarity: 0.97, reason: 'vector' },
    { a: 'm2', b: 'm3', similarity: 1, reason: 'text' },
    { a: 'm5', b: 'm4', similarity: 0.96, reason: 'vector' }
  ])
  assert.deepEqual(groups, [
    { ids: ['m1', 'm2', 'm3'], reasons: ['text', 'vector'], maxSimilarity: 1 },
    { ids: ['m4', 'm5'], reasons: ['vector'], maxSimilarity: 0.96 }
  ])
})

test('groupDuplicatePairs with no pairs gives no groups', () => {
  assert.deepEqual(groupDuplicatePairs([]), [])
})

test('parseThreshold defaults to 0.95 and rejects anything outside [0.5, 1]', () => {
  assert.equal(parseThreshold(undefined), 0.95)
  assert.equal(parseThreshold('0.9'), 0.9)
  assert.equal(parseThreshold('1'), 1)
  for (const bad of ['', 'abc', '0.2', '1.5', '-1', 'NaN', ['0.9']]) status400(() => parseThreshold(bad))
})

test('validateMerge needs a survivor and distinct duplicates that exclude it', () => {
  assert.deepEqual(validateMerge({ survivorId: 'a', duplicateIds: ['b', 'c'] }), { survivorId: 'a', duplicateIds: ['b', 'c'] })
  status400(() => validateMerge(undefined))
  status400(() => validateMerge({ duplicateIds: ['b'] }))
  status400(() => validateMerge({ survivorId: '', duplicateIds: ['b'] }))
  status400(() => validateMerge({ survivorId: 'a', duplicateIds: [] }))
  status400(() => validateMerge({ survivorId: 'a', duplicateIds: 'b' }))
  status400(() => validateMerge({ survivorId: 'a', duplicateIds: ['a', 'b'] }))
  status400(() => validateMerge({ survivorId: 'a', duplicateIds: ['b', 'b'] }))
  status400(() => validateMerge({ survivorId: 'a', duplicateIds: [42] }))
  status400(() => validateMerge({ survivorId: 'a', duplicateIds: ['x'.repeat(201)] }))
  status400(() => validateMerge({ survivorId: 'a', duplicateIds: Array.from({ length: 101 }, (_, i) => `m${i}`) }))
})

test('validateBackfill needs ids and a plain source label', () => {
  assert.deepEqual(validateBackfill({ ids: ['a', 'b', 'a'], source: '  imported ' }), { ids: ['a', 'b'], source: 'imported' })
  assert.equal(validateBackfill({ ids: ['a'], source: 'manual' }).source, 'manual')
  status400(() => validateBackfill({ ids: [], source: 'manual' }))
  status400(() => validateBackfill({ ids: 'a', source: 'manual' }))
  status400(() => validateBackfill({ ids: [''], source: 'manual' }))
  status400(() => validateBackfill({ ids: ['a'] }))
  status400(() => validateBackfill({ ids: ['a'], source: '' }))
  status400(() => validateBackfill({ ids: ['a'], source: '<script>' }))
  status400(() => validateBackfill({ ids: ['a'], source: 'record' })) // only importing a record sets it
  status400(() => validateBackfill({ ids: ['a'], source: 'x'.repeat(65) }))
  status400(() => validateBackfill({ ids: Array.from({ length: 501 }, (_, i) => `m${i}`), source: 'manual' }))
})

// ---------- duplicates ----------

const member = (id, importance, timestamp) => ({ id, content: `text ${id}`, importance, source: null, category: 'void', timestamp })

const fakeDb = ({ texts = [], vectorPairs = [], embeddings = [], members = [] } = {}) => {
  const calls = []
  return {
    calls,
    read: async (cypher, params) => {
      calls.push({ cypher, params })
      if (cypher.includes('db.index.vector.queryNodes')) return vectorPairs.map(([a, b, score]) => ({ a, b, score }))
      if (cypher.includes('RETURN m.id AS id, m.content AS content') && !cypher.includes('WHERE m.id IN $ids')) return texts.map(([id, content]) => ({ id, content }))
      if (cypher.includes('m.embedding AS embedding')) return embeddings.map(([id, embedding]) => ({ id, embedding }))
      if (cypher.includes('WHERE m.id IN $ids')) return members.filter(m => params.ids.includes(m.id))
      throw new Error(`unexpected read: ${cypher}`)
    }
  }
}

const cosine = (a, b) => {
  let dot = 0; let na = 0; let nb = 0
  a.forEach((x, i) => { dot += x * b[i]; na += x * x; nb += b[i] * b[i] })
  return dot / (Math.sqrt(na) * Math.sqrt(nb))
}
const fakeIndexes = (status) => ({ ready: async () => {}, status: () => ({ vectorSupported: true, vectorDimension: 3, ...status }) })
const embedding = { cosineSimilarity: cosine, getDimension: async () => 3 }

test('findDuplicates finds identical text and near vectors, and suggests a survivor', async () => {
  const db = fakeDb({
    texts: [['m1', 'The void whispers.'], ['m2', 'the VOID   whispers'], ['m3', 'something else'], ['m4', '']],
    vectorPairs: [['m2', 'm3', 0.985]],
    members: [member('m1', 0.5, '2025-01-02'), member('m2', 0.9, '2025-01-03'), member('m3', 0.9, '2025-01-01')]
  })
  const hygiene = createMemoryHygiene({ db, embedding, indexes: fakeIndexes() })
  const out = await hygiene.findDuplicates({ threshold: 0.95 })
  assert.equal(out.method, 'vector-index')
  assert.equal(out.groups.length, 1)
  const [group] = out.groups
  assert.deepEqual(group.ids, ['m1', 'm2', 'm3'])
  assert.deepEqual(group.reasons, ['text', 'vector'])
  assert.equal(group.suggestedSurvivorId, 'm3', 'highest importance, then oldest')
  assert.deepEqual(group.members.map(m => m.id), ['m1', 'm2', 'm3'])
  const vectorCall = db.calls.find(c => c.cypher.includes('db.index.vector.queryNodes'))
  assert.equal(vectorCall.params.indexName, VECTOR_INDEX_NAME)
  assert.equal(vectorCall.params.minScore, (1 + 0.95) / 2, 'threshold converted to the index score scale')
  assert.equal(vectorCall.params.dimension, 3)
  assert.ok(Math.abs(out.groups[0].maxSimilarity - 1) < 1e-9)
})

test('vector pair similarity is reported as cosine similarity', async () => {
  const db = fakeDb({ vectorPairs: [['a', 'b', 0.985]], members: [member('a', 0.5), member('b', 0.5)] })
  const out = await createMemoryHygiene({ db, embedding, indexes: fakeIndexes() }).findDuplicates({ threshold: 0.95 })
  assert.ok(Math.abs(out.groups[0].maxSimilarity - 0.97) < 1e-9)
})

test('without vector index support duplicates are found in-process, and noted', async () => {
  const db = fakeDb({
    embeddings: [['a', [1, 0, 0]], ['b', [0.99, 0.01, 0]], ['c', [0, 1, 0]]],
    members: [member('a', 0.5), member('b', 0.5), member('c', 0.5)]
  })
  const out = await createMemoryHygiene({ db, embedding, indexes: fakeIndexes({ vectorSupported: false, vectorDimension: null }) })
    .findDuplicates({ threshold: 0.95 })
  assert.equal(out.method, 'in-process')
  assert.deepEqual(out.notes, ['vector-index-unsupported'])
  assert.deepEqual(out.groups.map(g => g.ids), [['a', 'b']])
  assert.ok(!db.calls.some(c => c.cypher.includes('db.index.vector')))
})

test('with no vector index yet duplicates fall back to text only, and say so', async () => {
  const db = fakeDb({ texts: [['a', 'same'], ['b', 'Same!']], members: [member('a', 0.5), member('b', 0.5)] })
  const out = await createMemoryHygiene({ db, embedding, indexes: fakeIndexes({ vectorDimension: null }) }).findDuplicates({})
  assert.equal(out.method, 'text-only')
  assert.deepEqual(out.notes, ['vector-index-pending'])
  assert.deepEqual(out.groups[0].reasons, ['text'])
})

// ---------- merge ----------

const fakeTxDb = ({ existing = ['keep', 'd1', 'd2'], relTypes = [['MENTIONS', true], ['RELATES_TO', false]], loop = false } = {}) => {
  const statements = []
  let committed = false
  return {
    statements,
    get committed() { return committed },
    executeWrite: async (work) => {
      const tx = {
        run: async (cypher, params) => {
          statements.push({ cypher, params })
          if (cypher === MERGE_STATEMENTS.check) return existing.filter(id => params.ids.includes(id)).map(id => ({ id }))
          if (cypher === MERGE_STATEMENTS.relationshipTypes) return relTypes.map(([type, outgoing]) => ({ type, outgoing }))
          if (cypher.includes('MERGE (s)-[n:') || cypher.includes('MERGE (x)-[n:')) return [{ moved: neo4jDriver.int(2) }]
          if (cypher === MERGE_STATEMENTS.supersessionLoop) return [{ loop }]
          if (cypher === MERGE_STATEMENTS.finish) return [{ importance: 0.9, mergedFrom: ['d1', 'd2'], deleted: neo4jDriver.int(2) }]
          throw new Error(`unexpected statement: ${cypher}`)
        }
      }
      const result = await work(tx)
      committed = true
      return result
    }
  }
}

test('merge runs check, relationship moves and the survivor update in one transaction', async () => {
  const db = fakeTxDb()
  const out = await createMemoryHygiene({ db, embedding, indexes: fakeIndexes() })
    .mergeMemories({ survivorId: 'keep', duplicateIds: ['d1', 'd2'] })
  assert.equal(db.committed, true)
  const [check, types, moveOut, moveIn, loop, finish] = db.statements
  assert.equal(db.statements.length, 6)
  assert.deepEqual(loop.params, { survivorId: 'keep' })
  assert.deepEqual(check.params, { ids: ['keep', 'd1', 'd2'] })
  assert.deepEqual(types.params, { duplicateIds: ['d1', 'd2'] })
  assert.match(moveOut.cypher, /MATCH \(d\)-\[r:`MENTIONS`\]->\(x\)/)
  assert.match(moveOut.cypher, /MERGE \(s\)-\[n:`MENTIONS`\]->\(x\)/)
  assert.match(moveOut.cypher, /WHERE x <> s AND NOT x IN dups/)
  assert.match(moveOut.cypher, /FOREACH \(r IN moving \| SET n \+= properties\(r\)\)/)
  // A revoked link never revokes a live one it is folded into
  assert.match(moveOut.cypher, /OPTIONAL MATCH \(s\)-\[e:`MENTIONS`\]->\(x\)/)
  assert.match(moveOut.cypher, /any\(l IN moving \+ own WHERE l\.revokedAt IS NULL\) AS live/)
  assert.match(moveOut.cypher, /SET n\.revokedAt = CASE WHEN live THEN null ELSE n\.revokedAt END/)
  assert.match(moveIn.cypher, /OPTIONAL MATCH \(x\)-\[e:`RELATES_TO`\]->\(s\)/)
  assert.match(moveIn.cypher, /MATCH \(x\)-\[r:`RELATES_TO`\]->\(d\)/)
  assert.match(moveIn.cypher, /MERGE \(x\)-\[n:`RELATES_TO`\]->\(s\)/)
  for (const s of [moveOut, moveIn, finish]) assert.deepEqual(s.params, { survivorId: 'keep', duplicateIds: ['d1', 'd2'] })
  assert.match(finish.cypher, /s\.mergedFrom = coalesce\(s\.mergedFrom, \[\]\) \+ \[d IN dups \| d\.id\]/)
  assert.match(finish.cypher, /s\.importance = importance/)
  assert.match(finish.cypher, /DETACH DELETE d/)
  assert.deepEqual(out, { survivorId: 'keep', merged: ['d1', 'd2'], movedRelationships: 4, importance: 0.9, mergedFrom: ['d1', 'd2'] })
})

test('a merge that would close a supersession loop is refused and rolled back', async () => {
  const db = fakeTxDb({ relTypes: [['SUPERSEDES', true]], loop: true })
  await assert.rejects(
    createMemoryHygiene({ db, embedding, indexes: fakeIndexes() }).mergeMemories({ survivorId: 'keep', duplicateIds: ['d1', 'd2'] }),
    (err) => err.status === 409 && /supersession loop/.test(err.message)
  )
  assert.equal(db.committed, false)
  assert.ok(!db.statements.some(s => s.cypher === MERGE_STATEMENTS.finish), 'the survivor is not updated')
  assert.match(MERGE_STATEMENTS.supersessionLoop, /\[:SUPERSEDES\*1\.\.10\]->\(s\)/)
  assert.match(MERGE_STATEMENTS.supersessionLoop, /l\.revokedAt IS NULL/)
})

test('merge of a missing memory is a 404 and stops before any write', async () => {
  const db = fakeTxDb({ existing: ['keep', 'd1'] })
  await assert.rejects(
    createMemoryHygiene({ db, embedding, indexes: fakeIndexes() }).mergeMemories({ survivorId: 'keep', duplicateIds: ['d1', 'd2'] }),
    (err) => err.status === 404 && /d2/.test(err.message)
  )
  assert.equal(db.statements.length, 1)
  assert.equal(db.committed, false)
})

test('merge refuses a relationship type it cannot quote safely', async () => {
  const db = fakeTxDb({ relTypes: [['BAD`TYPE', true]] })
  await assert.rejects(
    createMemoryHygiene({ db, embedding, indexes: fakeIndexes() }).mergeMemories({ survivorId: 'keep', duplicateIds: ['d1', 'd2'] }),
    /relationship type/
  )
  assert.equal(db.committed, false)
})

// ---------- missing source + backfill ----------

test('findMissingSource lists memories with no source and no federation origin', async () => {
  const calls = []
  const db = {
    read: async (cypher, params) => {
      calls.push({ cypher, params })
      if (cypher.includes('count(m) AS total')) return [{ total: neo4jDriver.int(3) }]
      return [{ id: 'a', content: 'x', category: 'void', importance: 0.5, timestamp: '2025-01-01' }]
    }
  }
  const out = await createMemoryHygiene({ db, embedding, indexes: fakeIndexes() }).findMissingSource({ limit: 50 })
  assert.equal(out.total, 3)
  assert.equal(out.memories[0].id, 'a')
  for (const c of calls) {
    assert.match(c.cypher, /m\.source IS NULL OR trim\(toString\(m\.source\)\) = ''/)
    assert.match(c.cypher, /m\.federationSource IS NULL/)
  }
  assert.equal(calls.find(c => c.params?.limit).params.limit.toNumber(), 50)
})

test('backfillSource only fills memories that still have no source', async () => {
  const calls = []
  const db = { write: async (cypher, params) => { calls.push({ cypher, params }); return [{ id: 'a' }] } }
  const out = await createMemoryHygiene({ db, embedding, indexes: fakeIndexes() }).backfillSource({ ids: ['a', 'b'], source: 'imported' })
  assert.deepEqual(out, { source: 'imported', updated: ['a'], skipped: ['b'] })
  assert.deepEqual(calls[0].params, { ids: ['a', 'b'], source: 'imported' })
  assert.match(calls[0].cypher, /WHERE m\.id IN \$ids AND \(m\.source IS NULL OR trim\(toString\(m\.source\)\) = ''\)/)
  assert.match(calls[0].cypher, /SET m\.source = \$source/)
})

test('near-duplicates are only looked for between embeddings of the current model', async () => {
  const { sameModel } = require('../../server/services/memory-indexes')
  const db = fakeDb({ vectorPairs: [], texts: [] })
  const withModel = { ...embedding, modelKey: () => 'embeddinggemma' }
  const out = await createMemoryHygiene({ db, embedding: withModel, indexes: fakeIndexes({ legacyModel: 'nomic-embed-text', reembedNeeded: { count: 3 } }) })
    .findDuplicates({})
  const vectorCall = db.calls.find(c => c.cypher.includes('db.index.vector.queryNodes'))
  assert.ok(vectorCall.cypher.includes(sameModel('m')) && vectorCall.cypher.includes(sameModel('node')))
  assert.deepEqual([vectorCall.params.model, vectorCall.params.legacyModel], ['embeddinggemma', 'nomic-embed-text'])
  assert.deepEqual(out.notes, ['reembed-needed'])
  assert.equal(vectorCall.params.neighbours.toNumber(), 10, 'no index counts: the usual neighbours')

  const switched = fakeDb({ vectorPairs: [], texts: [] })
  await createMemoryHygiene({ db: switched, embedding: withModel, indexes: fakeIndexes({ legacyModel: 'nomic-embed-text', reembedNeeded: { count: 300 }, indexedCount: 312, otherModelCount: 300 }) })
    .findDuplicates({})
  const widened = switched.calls.find(c => c.cypher.includes('db.index.vector.queryNodes'))
  assert.equal(widened.params.neighbours.toNumber(), 260, '10 neighbours scaled by 312/12, so the old model\'s do not crowd out the current one\'s')

  const inProcessDb = fakeDb({ embeddings: [] })
  await createMemoryHygiene({ db: inProcessDb, embedding: withModel, indexes: fakeIndexes({ vectorSupported: false, vectorDimension: 3 }) }).findDuplicates({})
  const embeddingsCall = inProcessDb.calls.find(c => c.cypher.includes('m.embedding AS embedding'))
  assert.ok(embeddingsCall.cypher.includes(sameModel('m')))
  assert.equal(embeddingsCall.params.model, 'embeddinggemma')
})
