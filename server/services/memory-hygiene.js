/**
 * Memory hygiene
 *
 * - Duplicates: groups of memories that are near-identical, either by embedding similarity
 *   (neighbours from the vector index) or by identical normalised text. Only embeddings from the current
 *   model are compared (memory-indexes.sameModel): vectors of two models are not comparable, so memories
 *   left to re-embed are matched by text only (note `reembed-needed`).
 * - Merge: keeps one memory, moves the others' relationships and higher importance onto it,
 *   records their ids in `mergedFrom` and deletes them, all in one write transaction.
 * - Missing source: memories with no `source` property (and no federation origin). Backfill sets a
 *   source label the owner chooses (never `record`), only on memories that still have none.
 */

const neo4j = require('neo4j-driver')
const { HttpError } = require('../lib/http-error')
const { getNeo4jService } = require('./neo4j-service')
const { getEmbeddingService } = require('./embedding-service')
const { getMemoryIndexes, VECTOR_INDEX_NAME, sameModel, modelParams, vectorCandidates } = require('./memory-indexes')
const { toNumber } = require('../lib/neo4j-number')
const { scoreToCosine } = require('./memory-search')
const { RECORD_SOURCE } = require('./memory-record-state')

const DEFAULT_THRESHOLD = 0.95
const MIN_THRESHOLD = 0.5
const MAX_ID_LENGTH = 200
const MAX_MERGE_IDS = 100
const MAX_BACKFILL_IDS = 500
const MAX_GROUPS = 100
const VECTOR_NEIGHBOURS = 10
const MAX_VECTOR_PAIRS = 5000
// The in-process fallback compares every pair, so it only looks at this many memories.
const MAX_IN_PROCESS_MEMORIES = 2000
const SOURCE_LABEL = /^[A-Za-z0-9][A-Za-z0-9 _.:-]{0,63}$/
const RELATIONSHIP_TYPE = /^[A-Za-z_][A-Za-z0-9_]*$/

const bad = (message) => new HttpError(400, message)

// ---------- input validation (throws HttpError 400) ----------

const parseThreshold = (raw) => {
  if (raw === undefined) return DEFAULT_THRESHOLD
  const value = typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN
  if (!Number.isFinite(value) || value < MIN_THRESHOLD || value > 1) {
    throw bad(`threshold must be a number from ${MIN_THRESHOLD} to 1`)
  }
  return value
}

const isId = (v) => typeof v === 'string' && v.trim() !== '' && v.length <= MAX_ID_LENGTH

const parseIds = (ids, field, max) => {
  if (!Array.isArray(ids) || ids.length === 0) throw bad(`${field} must be a non-empty array of memory ids`)
  if (ids.length > max) throw bad(`${field} may hold at most ${max} ids`)
  if (!ids.every(isId)) throw bad(`${field} must hold memory id strings of 1-${MAX_ID_LENGTH} characters`)
  return ids
}

const validateMerge = (body) => {
  const { survivorId, duplicateIds } = body || {}
  if (!isId(survivorId)) throw bad('survivorId must be a memory id')
  parseIds(duplicateIds, 'duplicateIds', MAX_MERGE_IDS)
  if (new Set(duplicateIds).size !== duplicateIds.length) throw bad('duplicateIds must not repeat an id')
  if (duplicateIds.includes(survivorId)) throw bad('duplicateIds must not include survivorId')
  return { survivorId, duplicateIds }
}

const validateBackfill = (body) => {
  const { ids, source } = body || {}
  parseIds(ids, 'ids', MAX_BACKFILL_IDS)
  const label = typeof source === 'string' ? source.trim() : ''
  if (!SOURCE_LABEL.test(label)) {
    throw bad('source must be 1-64 letters, digits, spaces or . _ : - (for example "manual" or "imported")')
  }
  // Only importing a record makes a memory an imported one (memory-record-state.js)
  if (label === RECORD_SOURCE) throw bad(`source "${RECORD_SOURCE}" is set only by importing a record`)
  return { ids: [...new Set(ids)], source: label }
}

// ---------- duplicate grouping ----------

const normalizeText = (text) => String(text ?? '')
  .normalize('NFKC')
  .toLowerCase()
  .replace(/[^\p{L}\p{N}]+/gu, ' ')
  .trim()

/**
 * Union pairs ({ a, b, similarity, reason }) into connected groups, largest similarity first.
 */
function groupDuplicatePairs(pairs) {
  const parent = new Map()
  const find = (x) => {
    if (!parent.has(x)) parent.set(x, x)
    let root = x
    while (parent.get(root) !== root) root = parent.get(root)
    parent.set(x, root)
    return root
  }
  for (const { a, b } of pairs) parent.set(find(a), find(b))

  const groups = new Map()
  for (const { a, b, similarity, reason } of pairs) {
    const root = find(a)
    if (!groups.has(root)) groups.set(root, { ids: new Set(), reasons: new Set(), maxSimilarity: -Infinity })
    const g = groups.get(root)
    g.ids.add(a)
    g.ids.add(b)
    g.reasons.add(reason)
    g.maxSimilarity = Math.max(g.maxSimilarity, similarity)
  }

  return [...groups.values()]
    .map(g => ({ ids: [...g.ids].sort(), reasons: [...g.reasons].sort(), maxSimilarity: g.maxSimilarity }))
    .sort((x, y) => (y.maxSimilarity - x.maxSimilarity) || (y.ids.length - x.ids.length) || x.ids[0].localeCompare(y.ids[0]))
}

// Keep the most important memory; on a tie the oldest, then the smallest id.
const suggestSurvivor = (members) => [...members].sort((x, y) =>
  ((y.importance ?? 0) - (x.importance ?? 0)) ||
  String(x.timestamp ?? '').localeCompare(String(y.timestamp ?? '')) ||
  x.id.localeCompare(y.id)
)[0]?.id ?? null

// ---------- Cypher ----------

const TEXTS_QUERY = 'MATCH (m:Memory) RETURN m.id AS id, m.content AS content'

const VECTOR_PAIRS_QUERY = `
  MATCH (m:Memory)
  WHERE m.embedding IS NOT NULL AND size(m.embedding) = $dimension AND ${sameModel('m')}
  CALL db.index.vector.queryNodes($indexName, $neighbours, m.embedding) YIELD node, score
  WITH m, node, score
  WHERE node <> m AND m.id < node.id AND score >= $minScore AND ${sameModel('node')}
  RETURN m.id AS a, node.id AS b, score
  ORDER BY score DESC
  LIMIT $maxPairs`

const EMBEDDINGS_QUERY = `
  MATCH (m:Memory)
  WHERE m.embedding IS NOT NULL AND size(m.embedding) = $dimension AND ${sameModel('m')}
  RETURN m.id AS id, m.embedding AS embedding
  LIMIT $max`

const MEMBERS_QUERY = `
  MATCH (m:Memory) WHERE m.id IN $ids
  RETURN m.id AS id, m.content AS content, m.importance AS importance, m.source AS source,
         m.category AS category, toString(m.timestamp) AS timestamp`

const NO_SOURCE = "(m.source IS NULL OR trim(toString(m.source)) = '')"
const MISSING_SOURCE_WHERE = `${NO_SOURCE} AND m.federationSource IS NULL`

const MISSING_SOURCE_QUERY = `
  MATCH (m:Memory) WHERE ${MISSING_SOURCE_WHERE}
  RETURN m.id AS id, m.content AS content, m.category AS category, m.importance AS importance,
         toString(m.timestamp) AS timestamp
  ORDER BY timestamp DESC
  LIMIT $limit`

const MISSING_SOURCE_COUNT = `MATCH (m:Memory) WHERE ${MISSING_SOURCE_WHERE} RETURN count(m) AS total`

const BACKFILL_QUERY = `
  MATCH (m:Memory)
  WHERE m.id IN $ids AND ${NO_SOURCE}
  SET m.source = $source, m.sourceBackfilledAt = datetime()
  RETURN m.id AS id`

const MERGE_STATEMENTS = {
  check: 'MATCH (m:Memory) WHERE m.id IN $ids RETURN m.id AS id',
  relationshipTypes: `
    MATCH (d:Memory)-[r]-(x) WHERE d.id IN $duplicateIds
    RETURN DISTINCT type(r) AS type, startNode(r) = d AS outgoing`,
  // A live supersession chain that comes back to the survivor: moving links can close one (the survivor supersedes a
  // memory that, through a duplicate, superseded it)
  supersessionLoop: `
    MATCH p = (s:Memory {id: $survivorId})-[:SUPERSEDES*1..10]->(s)
    WHERE all(l IN relationships(p) WHERE l.revokedAt IS NULL)
    RETURN count(p) > 0 AS loop`,
  finish: `
    MATCH (s:Memory {id: $survivorId})
    MATCH (d:Memory) WHERE d.id IN $duplicateIds
    WITH s, collect(d) AS dups
    WITH s, dups, reduce(best = coalesce(s.importance, 0.0), d IN dups |
      CASE WHEN coalesce(d.importance, 0.0) > best THEN d.importance ELSE best END) AS importance
    SET s.importance = importance,
        s.mergedFrom = coalesce(s.mergedFrom, []) + [d IN dups | d.id] + reduce(acc = [], d IN dups | acc + coalesce(d.mergedFrom, [])),
        s.mergedAt = datetime()
    WITH s, dups, size(dups) AS deleted
    FOREACH (d IN dups | DETACH DELETE d)
    RETURN s.importance AS importance, s.mergedFrom AS mergedFrom, deleted`
}

// Copy one relationship type (one direction) from the duplicates onto the survivor. Relationships
// among the merged memories are dropped rather than turned into self-loops.
// Moves one type of relationship from the duplicates to the survivor, one link per neighbour. The links that meet
// on a neighbour (the survivor's own and the duplicates') are folded into one: properties are copied over, and the
// link stays live if any of them was live, so a revoked link (ADR 0021) never revokes a live one by being moved.
const moveStatement = (type, outgoing) => {
  if (!RELATIONSHIP_TYPE.test(type)) throw new Error(`Cannot merge: unexpected relationship type "${type}"`)
  const [match, existing, merge] = outgoing
    ? [`MATCH (d)-[r:\`${type}\`]->(x)`, `OPTIONAL MATCH (s)-[e:\`${type}\`]->(x)`, `MERGE (s)-[n:\`${type}\`]->(x)`]
    : [`MATCH (x)-[r:\`${type}\`]->(d)`, `OPTIONAL MATCH (x)-[e:\`${type}\`]->(s)`, `MERGE (x)-[n:\`${type}\`]->(s)`]
  return `
    MATCH (s:Memory {id: $survivorId})
    MATCH (d:Memory) WHERE d.id IN $duplicateIds
    WITH s, collect(d) AS dups
    UNWIND dups AS d
    ${match}
    WHERE x <> s AND NOT x IN dups
    WITH s, x, collect(r) AS moving
    ${existing}
    WITH s, x, moving, collect(e) AS own
    WITH s, x, moving, any(l IN moving + own WHERE l.revokedAt IS NULL) AS live
    ${merge}
    FOREACH (r IN moving | SET n += properties(r))
    SET n.revokedAt = CASE WHEN live THEN null ELSE n.revokedAt END
    RETURN sum(size(moving)) AS moved`
}

/**
 * @param {object} deps
 * @param {{read: Function, write: Function, executeWrite: Function}} deps.db
 * @param {{cosineSimilarity: Function, getDimension: Function}} deps.embedding
 * @param {{ready: Function, status: Function}} deps.indexes
 */
function createMemoryHygiene({ db, embedding, indexes, log = console.log }) {
  const textPairs = async () => {
    const byText = new Map()
    for (const { id, content } of await db.read(TEXTS_QUERY)) {
      const key = normalizeText(content)
      if (!key) continue
      if (!byText.has(key)) byText.set(key, [])
      byText.get(key).push(id)
    }
    return [...byText.values()]
      .filter(ids => ids.length > 1)
      .flatMap(([first, ...rest]) => rest.map(id => ({ a: first, b: id, similarity: 1, reason: 'text' })))
  }

  const vectorIndexPairs = async (threshold, dimension, status) => {
    const rows = await db.read(VECTOR_PAIRS_QUERY, {
      ...modelParams(embedding, status),
      indexName: VECTOR_INDEX_NAME,
      dimension,
      // Widened while part of the index is another model's: those neighbours are dropped after the index picks them
      neighbours: neo4j.int(vectorCandidates(VECTOR_NEIGHBOURS, status)),
      minScore: (1 + threshold) / 2,
      maxPairs: neo4j.int(MAX_VECTOR_PAIRS)
    })
    return rows.map(({ a, b, score }) => ({ a, b, similarity: scoreToCosine(score), reason: 'vector' }))
  }

  const inProcessPairs = async (threshold, dimension, notes, status) => {
    log('⚠️ Neo4j has no usable vector index: comparing memory embeddings in-process for duplicates')
    const rows = await db.read(EMBEDDINGS_QUERY, { ...modelParams(embedding, status), dimension, max: neo4j.int(MAX_IN_PROCESS_MEMORIES + 1) })
    if (rows.length > MAX_IN_PROCESS_MEMORIES) notes.push(`in-process-limited-to-${MAX_IN_PROCESS_MEMORIES}`)
    const list = rows.slice(0, MAX_IN_PROCESS_MEMORIES)
    const pairs = []
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const similarity = embedding.cosineSimilarity(list[i].embedding, list[j].embedding)
        if (similarity >= threshold) pairs.push({ a: list[i].id, b: list[j].id, similarity, reason: 'vector' })
      }
    }
    return pairs
  }

  const findDuplicates = async ({ threshold = DEFAULT_THRESHOLD } = {}) => {
    await indexes.ready()
    const status = indexes.status()
    const notes = []
    let method
    let similarPairs = []

    if (status.vectorSupported === false) {
      const dimension = status.vectorDimension || await embedding.getDimension()
      notes.push('vector-index-unsupported')
      if (dimension) {
        method = 'in-process'
        similarPairs = await inProcessPairs(threshold, dimension, notes, status)
      } else {
        method = 'text-only'
        notes.push('embedding-unavailable')
      }
    } else if (status.vectorDimension) {
      method = 'vector-index'
      similarPairs = await vectorIndexPairs(threshold, status.vectorDimension, status)
    } else {
      method = 'text-only'
      notes.push('vector-index-pending')
    }

    // Memories left to re-embed were compared by text only
    if (method !== 'text-only' && status.reembedNeeded) notes.push('reembed-needed')

    const groups = groupDuplicatePairs([...await textPairs(), ...similarPairs]).slice(0, MAX_GROUPS)
    const ids = [...new Set(groups.flatMap(g => g.ids))]
    const members = ids.length ? await db.read(MEMBERS_QUERY, { ids }) : []
    const byId = new Map(members.map(m => [m.id, { ...m, importance: toNumber(m.importance) }]))

    return {
      threshold,
      method,
      notes,
      groups: groups.map(g => {
        const groupMembers = g.ids.map(id => byId.get(id)).filter(Boolean)
        return { ...g, suggestedSurvivorId: suggestSurvivor(groupMembers), members: groupMembers }
      })
    }
  }

  const mergeMemories = ({ survivorId, duplicateIds }) => db.executeWrite(async (tx) => {
    const ids = [survivorId, ...duplicateIds]
    const found = new Set((await tx.run(MERGE_STATEMENTS.check, { ids })).map(r => r.id))
    const missing = ids.filter(id => !found.has(id))
    if (missing.length) throw new HttpError(404, `Memories not found: ${missing.join(', ')}`)

    const params = { survivorId, duplicateIds }
    const types = await tx.run(MERGE_STATEMENTS.relationshipTypes, { duplicateIds })
    let movedRelationships = 0
    for (const { type, outgoing } of types) {
      const [row] = await tx.run(moveStatement(type, outgoing), params)
      movedRelationships += toNumber(row?.moved) || 0
    }
    // Throwing rolls the whole merge back
    const [loop] = await tx.run(MERGE_STATEMENTS.supersessionLoop, { survivorId })
    if (loop?.loop) throw new HttpError(409, 'Merging these memories would make a supersession loop: revoke one of the supersession links first')

    const [result] = await tx.run(MERGE_STATEMENTS.finish, params)
    console.log(`🧹 Merged ${duplicateIds.length} duplicate memories into ${survivorId} (${movedRelationships} relationships moved)`)
    return {
      survivorId,
      merged: duplicateIds,
      movedRelationships,
      importance: result?.importance ?? null,
      mergedFrom: result?.mergedFrom ?? duplicateIds
    }
  })

  const findMissingSource = async ({ limit = 200 } = {}) => {
    const memories = await db.read(MISSING_SOURCE_QUERY, { limit: neo4j.int(limit) })
    const [count] = await db.read(MISSING_SOURCE_COUNT)
    return {
      total: toNumber(count?.total) || 0,
      memories: memories.map(m => ({ ...m, importance: toNumber(m.importance) }))
    }
  }

  const backfillSource = async ({ ids, source }) => {
    const rows = await db.write(BACKFILL_QUERY, { ids, source })
    const updated = rows.map(r => r.id)
    const done = new Set(updated)
    console.log(`✏️ Backfilled source "${source}" on ${updated.length} memories`)
    return { source, updated, skipped: ids.filter(id => !done.has(id)) }
  }

  return { findDuplicates, mergeMemories, findMissingSource, backfillSource }
}

let instance = null

function getMemoryHygiene() {
  if (!instance) {
    instance = createMemoryHygiene({ db: getNeo4jService(), embedding: getEmbeddingService(), indexes: getMemoryIndexes() })
  }
  return instance
}

module.exports = {
  MERGE_STATEMENTS,
  normalizeText,
  groupDuplicatePairs,
  parseThreshold,
  validateMerge,
  validateBackfill,
  createMemoryHygiene,
  getMemoryHygiene
}
