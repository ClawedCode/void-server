/**
 * Links between memories that record how understanding changed (ADR 0021)
 *
 * - (newer)-[:SUPERSEDES]->(older): the newer memory replaces the older one. The older memory is kept as it is;
 *   recall marks it superseded and ranks it lower, and follows the link to the newer one (memory-search.js)
 * - (a)-[:CONTRADICTS]->(b): the two disagree and both stand, with the owner's note
 * - (a)-[:RELATES_TO {kind}]->(b): a typed link (`supports`, `elaborates`) the owner approved from the model
 *
 * Each link records `by` (owner; model or peer for one the owner approved from a proposal of the local model or of a
 * federation peer), `at`, and an optional `note`. Nothing here deletes: revoking a link sets `revokedAt`, and a revoked link is ignored by recall, search
 * and the timeline but stays readable. Making the same link again clears the mark.
 */

const { HttpError } = require('../lib/http-error')
const { getNeo4jService } = require('./neo4j-service')
const { scopeFilter, SHARED_ONLY } = require('./memory-scope')
const { notWithdrawnImport, OWN_SOURCE } = require('./memory-record-state')

const RELATION_KINDS = ['supports', 'elaborates']
const LINK_TYPES = ['SUPERSEDES', 'CONTRADICTS', 'RELATES_TO']
// The score a typed RELATES_TO link carries into graph search (an untyped one from Smart Connect keeps its own)
const RELATION_SCORE = 0.7
const MAX_NOTE = 500
const MAX_ID = 200
const MAX_CHAIN = 10
// The most supersessions one federation export carries
const MAX_EXPORTED = 1000

const bad = (message) => new HttpError(400, message)
const isMemoryId = (id) => typeof id === 'string' && id.trim() !== '' && id.length <= MAX_ID

const cleanNote = (note) => {
  if (note === undefined || note === null || note === '') return null
  if (typeof note !== 'string' || note.length > MAX_NOTE) throw bad(`note must be text of at most ${MAX_NOTE} characters`)
  return note.trim() || null
}

const assertPair = (a, b, [first, second]) => {
  if (!isMemoryId(a)) throw bad(`${first} must be a memory id`)
  if (!isMemoryId(b)) throw bad(`${second} must be a memory id`)
  if (a === b) throw bad(`${first} and ${second} must be different memories`)
}

const OTHER = 'o { .id, .category, .source, content: left(coalesce(o.content, \'\'), 300), timestamp: toString(o.timestamp) }'

const STATEMENTS = {
  exists: 'MATCH (m:Memory) WHERE m.id IN $ids RETURN m.id AS id',
  // An active chain of supersessions from `from` to `to` (a new link the other way would close a loop)
  chain: `
    MATCH p = (from:Memory {id: $from})-[:SUPERSEDES*1..${MAX_CHAIN}]->(to:Memory {id: $to})
    WHERE all(r IN relationships(p) WHERE r.revokedAt IS NULL)
    RETURN count(p) > 0 AS found`,
  supersede: `
    MATCH (n:Memory {id: $newerId}), (o:Memory {id: $olderId})
    MERGE (n)-[s:SUPERSEDES]->(o)
    SET s.by = $by, s.at = datetime(), s.note = $note, s.reason = $reason, s.revokedAt = null
    RETURN s.by AS by`,
  // One contradiction per pair, whichever way it was first recorded: `contradictBack` updates one recorded from b to
  // a, `contradict` makes or updates the one from a to b
  contradictBack: `
    MATCH (b:Memory {id: $bId})-[c:CONTRADICTS]->(a:Memory {id: $aId})
    SET c.by = $by, c.at = datetime(), c.note = $note, c.reason = $reason, c.revokedAt = null
    RETURN count(c) AS updated`,
  contradict: `
    MATCH (a:Memory {id: $aId}), (b:Memory {id: $bId})
    MERGE (a)-[c:CONTRADICTS]->(b)
    SET c.by = $by, c.at = datetime(), c.note = $note, c.reason = $reason, c.revokedAt = null
    RETURN c.by AS by`,
  relate: `
    MATCH (a:Memory {id: $fromId}), (b:Memory {id: $toId})
    MERGE (a)-[r:RELATES_TO]->(b)
    ON CREATE SET r.score = $score
    SET r.kind = $kind, r.by = $by, r.at = datetime(), r.reason = $reason, r.revokedAt = null
    RETURN r.by AS by`,
  revoke: (type) => `
    MATCH (a:Memory {id: $fromId})-[r:${type}]->(b:Memory {id: $toId})
    WHERE r.revokedAt IS NULL
    SET r.revokedAt = datetime()
    RETURN count(r) AS revoked`,
  // Every link of a memory, either way, revoked ones included
  linksOf: `
    MATCH (m:Memory {id: $id})-[r:SUPERSEDES|CONTRADICTS|RELATES_TO]-(o:Memory)
    WHERE o <> m
    RETURN type(r) AS type, startNode(r) = m AS outgoing, ${OTHER} AS other,
           r.kind AS kind, r.by AS by, r.note AS note, r.reason AS reason, r.score AS score,
           toString(r.at) AS at, toString(r.revokedAt) AS revokedAt
    ORDER BY o.timestamp ASC`,
  // The active supersessions from the given memories to older ones that may leave this server as well (both shared and
  // this server's own): what a federation export carries
  exportable: `
    MATCH (n:Memory)-[s:SUPERSEDES]->(o:Memory)
    WHERE n.id IN $ids AND s.revokedAt IS NULL
      AND ${SHARED_ONLY('n')} AND ${OWN_SOURCE('n')} AND ${SHARED_ONLY('o')} AND ${OWN_SOURCE('o')}
    RETURN n.id AS newer, o.id AS older
    ORDER BY newer, older
    LIMIT ${MAX_EXPORTED}`,
  // The live supersessions from the given memories that the owner accepted as a federation peer said (by: 'peer'),
  // between two memories imported from that peer
  acceptedFromPeer: `
    MATCH (n:Memory)-[s:SUPERSEDES]->(o:Memory)
    WHERE n.id IN $ids AND s.revokedAt IS NULL AND s.by = 'peer'
      AND n.federationSource = $peer AND o.federationSource = $peer
    RETURN n.id AS newer, o.id AS older
    LIMIT ${MAX_EXPORTED}`,
  // For each id: the active memories that supersede it, newest first
  supersededBy: `
    MATCH (n:Memory)-[s:SUPERSEDES]->(o:Memory)
    WHERE o.id IN $ids AND s.revokedAt IS NULL
    WITH o, n ORDER BY n.timestamp DESC
    RETURN o.id AS id, collect({ id: n.id, timestamp: toString(n.timestamp) }) AS by`,
  // The same for recall: only newer memories recall could show itself (in the active scopes, not a withdrawn import),
  // so a memory is never marked superseded by one the caller cannot see
  supersededByVisible: `
    MATCH (n:Memory)-[s:SUPERSEDES]->(o:Memory)
    WHERE o.id IN $ids AND s.revokedAt IS NULL AND ${scopeFilter('n')} AND ${notWithdrawnImport('n')}
    WITH o, n ORDER BY n.timestamp DESC
    RETURN o.id AS id, collect({ id: n.id, timestamp: toString(n.timestamp) }) AS by`,
  // For each id: the active memories it supersedes
  supersedes: `
    MATCH (n:Memory)-[s:SUPERSEDES]->(o:Memory)
    WHERE n.id IN $ids AND s.revokedAt IS NULL
    RETURN n.id AS id, collect(o.id) AS older`,
  // For each id: the memories it has an active recorded contradiction with
  contradictions: `
    MATCH (a:Memory)-[c:CONTRADICTS]-(b:Memory)
    WHERE a.id IN $ids AND c.revokedAt IS NULL
    RETURN a.id AS id, collect(DISTINCT b.id) AS others`,
  // Which of `others` already have a decided link with `id` (any supersession or contradiction, revoked or not,
  // or a typed relation): those pairs are not proposed again
  decided: `
    MATCH (m:Memory {id: $id})-[r:SUPERSEDES|CONTRADICTS|RELATES_TO]-(o:Memory)
    WHERE o.id IN $others AND (type(r) <> 'RELATES_TO' OR r.kind IS NOT NULL)
    RETURN DISTINCT o.id AS id`
}

/**
 * @param {object} deps
 * @param {{read: Function, write: Function, executeWrite: Function, isAvailable: Function}} deps.db
 */
function createMemoryLinks({ db, log = console.log }) {
  const requireGraph = async () => {
    if (!await db.isAvailable()) throw new HttpError(503, 'Neo4j is not connected: memory links need the graph database')
  }

  const assertExist = async (run, ids) => {
    const found = new Set((await run(STATEMENTS.exists, { ids })).map(r => r.id))
    const missing = ids.filter(id => !found.has(id))
    if (missing.length) throw new HttpError(404, `Memory not found: ${missing.join(', ')}`)
  }

  /**
   * Record that `newerId` supersedes `olderId`. Refused (409) when the older one already supersedes the newer,
   * directly or along a chain, so supersession never loops.
   */
  const supersede = async ({ newerId, olderId, note, by = 'owner', reason = null }) => {
    assertPair(newerId, olderId, ['newerId', 'olderId'])
    const cleanedNote = cleanNote(note)
    await requireGraph()
    return db.executeWrite(async (tx) => {
      await assertExist(tx.run, [newerId, olderId])
      const [loop] = await tx.run(STATEMENTS.chain, { from: olderId, to: newerId })
      if (loop?.found) throw new HttpError(409, `${olderId} already supersedes ${newerId}: revoke that first`)
      await tx.run(STATEMENTS.supersede, { newerId, olderId, note: cleanedNote, by, reason })
      log(`🔗 ${newerId} supersedes ${olderId} (${by})`)
      return { type: 'SUPERSEDES', from: newerId, to: olderId, by }
    })
  }

  /** Record that two memories contradict each other and both stand. */
  const contradict = async ({ aId, bId, note, by = 'owner', reason = null }) => {
    assertPair(aId, bId, ['aId', 'bId'])
    const cleanedNote = cleanNote(note)
    await requireGraph()
    return db.executeWrite(async (tx) => {
      await assertExist(tx.run, [aId, bId])
      const params = { aId, bId, note: cleanedNote, by, reason }
      const [back] = await tx.run(STATEMENTS.contradictBack, params)
      if (!Number(back?.updated)) await tx.run(STATEMENTS.contradict, params)
      log(`🔗 ${aId} and ${bId} contradict each other, both stand (${by})`)
      return { type: 'CONTRADICTS', from: aId, to: bId, by }
    })
  }

  /** A typed relation the owner approved: `supports` or `elaborates`. */
  const relate = async ({ fromId, toId, kind, by = 'model', reason = null }) => {
    assertPair(fromId, toId, ['fromId', 'toId'])
    if (!RELATION_KINDS.includes(kind)) throw bad(`kind must be one of ${RELATION_KINDS.join(', ')}`)
    await requireGraph()
    return db.executeWrite(async (tx) => {
      await assertExist(tx.run, [fromId, toId])
      await tx.run(STATEMENTS.relate, { fromId, toId, kind, by, reason, score: RELATION_SCORE })
      return { type: 'RELATES_TO', kind, from: fromId, to: toId, by }
    })
  }

  /** Mark a link revoked; it is kept, and ignored from then on. */
  const revoke = async ({ type, fromId, toId }) => {
    if (!LINK_TYPES.includes(type)) throw bad(`type must be one of ${LINK_TYPES.join(', ')}`)
    assertPair(fromId, toId, ['fromId', 'toId'])
    await requireGraph()
    const [row] = await db.write(STATEMENTS.revoke(type), { fromId, toId })
    if (!Number(row?.revoked)) throw new HttpError(404, `No active ${type} link from ${fromId} to ${toId}`)
    log(`🔗 Revoked ${type} ${fromId} -> ${toId}`)
    return { type, from: fromId, to: toId, revoked: true }
  }

  const linksOf = async (id) => {
    await requireGraph()
    return (await db.read(STATEMENTS.linksOf, { id })).map(r => ({
      type: r.type,
      direction: r.outgoing ? 'out' : 'in',
      other: r.other,
      kind: r.kind ?? null,
      by: r.by ?? null,
      note: r.note ?? null,
      reason: r.reason ?? null,
      at: r.at ?? null,
      revokedAt: r.revokedAt ?? null
    }))
  }

  /**
   * Supersession and contradiction state of many memories at once: Map id -> { supersededBy: [{id, timestamp}],
   * supersedes: [id], contradicts: [id] }, only for ids that have any.
   */
  const stateOf = async (ids) => {
    const out = new Map()
    if (!ids.length) return out
    const entry = (id) => {
      if (!out.has(id)) out.set(id, { supersededBy: [], supersedes: [], contradicts: [] })
      return out.get(id)
    }
    const [by, older, contra] = await Promise.all([
      db.read(STATEMENTS.supersededBy, { ids }),
      db.read(STATEMENTS.supersedes, { ids }),
      db.read(STATEMENTS.contradictions, { ids })
    ])
    for (const r of by) entry(r.id).supersededBy = r.by
    for (const r of older) entry(r.id).supersedes = r.older
    for (const r of contra) entry(r.id).contradicts = r.others
    return out
  }

  // For recall: Map id -> the active memories that supersede it ([{ id, timestamp }], newest first), only those in
  // `scopes` and not withdrawn imports. One query.
  const supersededBy = async (ids, { scopes }) => (ids.length
    ? new Map((await db.read(STATEMENTS.supersededByVisible, { ids, scopes })).map(r => [r.id, r.by]))
    : new Map())

  // Ids among `others` that already have a decided link with `id`
  const decidedWith = async (id, others) => (others.length
    ? new Set((await db.read(STATEMENTS.decided, { id, others })).map(r => r.id))
    : new Set())

  // For a federation export: [{ newer, older }], the live supersessions from `ids` to older shared memories of this
  // server (at most 1000)
  const exportable = async (ids) => (ids.length
    ? (await db.read(STATEMENTS.exportable, { ids })).map(r => ({ newer: r.newer, older: r.older }))
    : [])

  // For a peer's later export: [{ newer, older }], what the owner accepted from `peer` about `ids` (at most 1000)
  const acceptedFromPeer = async (peer, ids) => (ids.length
    ? (await db.read(STATEMENTS.acceptedFromPeer, { peer, ids })).map(r => ({ newer: r.newer, older: r.older }))
    : [])

  return { supersede, contradict, relate, revoke, linksOf, stateOf, supersededBy, decidedWith, exportable, acceptedFromPeer }
}

let instance = null

function getMemoryLinks() {
  if (!instance) instance = createMemoryLinks({ db: getNeo4jService() })
  return instance
}

module.exports = { RELATION_KINDS, STATEMENTS, MAX_EXPORTED, isMemoryId, createMemoryLinks, getMemoryLinks }
