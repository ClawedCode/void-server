/**
 * Graph review queue (data/memories/graph-review.json, ADR 0021)
 *
 * What the local model proposes about the memory graph waits here until the owner decides; nothing it proposes
 * is written before that:
 * - `entity`: a person, project, place or idea that memories mention and no entity covers yet. Approve creates
 *   the entity (the owner may edit its name, kind and aliases first) and links the memories it came from; an
 *   entity that already has that name is linked instead of a second one being made
 * - `relation`: one memory supports or elaborates another. Approve writes a typed RELATES_TO link
 * - `contradiction`: two memories disagree. The owner resolves it: one supersedes the other (both are kept), or
 *   both stand with a note; or dismisses it as no contradiction
 *
 * A federation peer's supersession between two of its own memories (memory-sync-service.js) waits in `waiting` until
 * both memories are in the graph as that peer's imports, then becomes a `contradiction` item suggesting the
 * supersession, origin `peer`, with the peer's order of newer and older. One that names any other memory is dropped.
 *
 * Links written from an approved proposal are marked `by: 'model'` (or `peer`) and can be revoked like any other
 * (memory-links.js, memory-entities.js). Approving is all or nothing: the item is claimed first and goes back
 * if the write fails. Dismissed and approved proposals leave a tombstone (the pair or the entity name, no text),
 * so a pair is decided once and a later scan does not ask again. The queue is capped: while it is full new
 * proposals are refused, so nothing pending is pushed out unseen.
 *
 * Every change notifies the owner with the pending count (Socket.IO `memory:review`).
 */

const crypto = require('crypto')
const { HttpError } = require('../lib/http-error')
const { readJson, updateJson } = require('../lib/atomic-json')
const { dataPath } = require('../utils/data-dir')
const { normalizeKey, validateEntity, ENTITY_KINDS } = require('./memory-entities')
const { RELATION_KINDS, isMemoryId } = require('./memory-links')

const MAX_ITEMS = 200
const MAX_TOMBSTONES = 5000
// Pairs the model judged with nothing to propose: kept apart so they never push an owner decision out
const MAX_JUDGED = 10000
// Peer supersessions waiting for their memories: the oldest drop out past this
const MAX_WAITING = 1000
const MAX_PEER_ID = 200
const MAX_REASON = 300
const MAX_MEMORY_IDS = 20
const KINDS = ['entity', 'relation', 'contradiction']
const ORIGINS = ['chat', 'analyze', 'scan', 'peer']
const SUGGESTIONS = ['supersedes', 'contradicts']
const RESOLUTIONS = ['supersede', 'both-stand']
const REVIEW_ID = /^review_[a-f0-9]{16}$/

const bad = (message) => new HttpError(400, message)
const isReviewId = (id) => typeof id === 'string' && REVIEW_ID.test(id)
const clip = (text, max) => (text.length > max ? text.slice(0, max) : text)
const emptyState = () => ({ version: 1, items: [], tombstones: [], judged: [], waiting: [] })

const listOf = (value) => (Array.isArray(value) ? value : [])
const normalizeState = (state) => ({
  ...emptyState(),
  items: listOf(state?.items),
  tombstones: listOf(state?.tombstones),
  judged: listOf(state?.judged),
  waiting: listOf(state?.waiting)
})

// A peer's server id, as federation names it
const isPeerId = (id) => typeof id === 'string' && id !== '' && id.length <= MAX_PEER_ID

// A pair is decided once, whatever was proposed about it; an entity once per name
const pairHash = (a, b) => `pair:${[a, b].sort().join('|')}`
const entityHash = (name) => `entity:${normalizeKey(name)}`

// A proposal -> the item fields, or { reason } when it cannot be held
const normalizeProposal = (p) => {
  if (!KINDS.includes(p?.kind)) return { reason: 'invalid-kind' }
  const origin = ORIGINS.includes(p.origin) ? p.origin : 'analyze'
  if (origin === 'peer' && (p.kind !== 'contradiction' || !isPeerId(p.peer))) return { reason: 'invalid-peer' }
  const base = {
    kind: p.kind,
    origin,
    ...(origin === 'peer' && { peer: p.peer }),
    model: typeof p.model === 'string' ? clip(p.model, 100) : null,
    reason: typeof p.reason === 'string' ? clip(p.reason.trim(), MAX_REASON) : ''
  }
  if (p.kind === 'entity') {
    const name = typeof p.entity?.name === 'string' ? p.entity.name.replace(/\s+/g, ' ').trim() : ''
    if (name.length < 2 || name.length > 80) return { reason: 'invalid-name' }
    const memoryIds = Array.isArray(p.memoryIds) ? [...new Set(p.memoryIds.filter(isMemoryId))].slice(0, MAX_MEMORY_IDS) : []
    if (!memoryIds.length) return { reason: 'no-memory' }
    const kind = ENTITY_KINDS.includes(p.entity.kind) ? p.entity.kind : 'thing'
    return { item: { ...base, entity: { name, kind }, memoryIds }, hash: entityHash(name) }
  }
  const [a, b] = p.kind === 'relation' ? [p.from, p.to] : [p.a, p.b]
  if (!isMemoryId(a) || !isMemoryId(b) || a === b) return { reason: 'invalid-pair' }
  if (p.kind === 'relation') {
    if (!RELATION_KINDS.includes(p.relation)) return { reason: 'invalid-relation' }
    return { item: { ...base, from: a, to: b, relation: p.relation }, hash: pairHash(a, b) }
  }
  if (!SUGGESTIONS.includes(p.suggestion)) return { reason: 'invalid-suggestion' }
  // newer/older: by timestamp, when the proposer knew them; the owner can pick the other way round
  const newer = [a, b].includes(p.newer) ? p.newer : a
  return { item: { ...base, a, b, suggestion: p.suggestion, newer, older: newer === a ? b : a }, hash: pairHash(a, b) }
}

const memoryIdsOf = (item) => (item.kind === 'entity' ? item.memoryIds : item.kind === 'relation' ? [item.from, item.to] : [item.a, item.b])

const validateResolution = (item, body = {}) => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw bad('body must be an object')
  if (item.kind === 'entity') return { entity: validateEntity({ name: item.entity.name, kind: item.entity.kind, ...body }) }
  if (item.kind === 'relation') {
    if (Object.keys(body).length) throw bad('a relation is approved as proposed')
    return {}
  }
  const { resolution, newerId, note } = body
  if (!RESOLUTIONS.includes(resolution)) throw bad(`resolution must be one of ${RESOLUTIONS.join(', ')}`)
  if (newerId !== undefined && ![item.a, item.b].includes(newerId)) throw bad('newerId must be one of the two memories')
  if (note !== undefined && note !== null && (typeof note !== 'string' || note.length > 500)) throw bad('note must be text of at most 500 characters')
  return { resolution, newerId: newerId ?? item.newer, note: note || null }
}

/**
 * @param {object} deps
 * @param {string} [deps.file]
 * @param {object} deps.entities memory-entities (create, findByName, linkMemories)
 * @param {object} deps.links memory-links (supersede, contradict, relate)
 * @param {(ids: string[]) => Promise<Map<string, object>>} deps.describeMemories id -> { id, content, timestamp,
 *   receivedAt, category, scope, source }
 * @param {() => Promise<boolean>} deps.isAvailable
 * @param {(count: number) => void} [deps.notify]
 */
function createGraphReview({
  file = dataPath('memories', 'graph-review.json'),
  entities,
  links,
  describeMemories,
  isAvailable,
  notify = () => {},
  now = () => new Date(),
  randomId = () => crypto.randomBytes(8).toString('hex'),
  cap = MAX_ITEMS,
  maxTombstones = MAX_TOMBSTONES,
  maxJudged = MAX_JUDGED,
  maxWaiting = MAX_WAITING,
  log = console.log
}) {
  const read = async () => normalizeState(await readJson(file, emptyState()))

  const mutate = (fn) => {
    let result
    return updateJson(file, emptyState(), (raw) => {
      const state = normalizeState(raw)
      result = fn(state)
      return state
    }).then((state) => ({ result, count: state.items.length }))
  }

  const addTombstone = (state, hash, outcome) => {
    state.tombstones = [...state.tombstones.filter(t => t.hash !== hash), { hash, at: now().toISOString(), outcome }].slice(-maxTombstones)
  }

  const notFound = () => new HttpError(404, 'Review item not found')

  /** Pending items, oldest first, with the memories they name as they are now (a missing one makes the item stale). */
  const list = async () => {
    const state = await read()
    const ids = [...new Set(state.items.flatMap(memoryIdsOf))]
    // While Neo4j is down the items are listed without their memories, and none is called stale
    const graph = await isAvailable()
    const memories = graph && ids.length > 0 ? await describeMemories(ids) : new Map()
    return {
      items: state.items.map(item => ({ ...item, ...(graph && memoryIdsOf(item).some(id => !memories.has(id)) && { stale: true }) })),
      memories: Object.fromEntries(memories),
      count: state.items.length,
      cap,
      graph
    }
  }

  /**
   * Hold proposals. An entity proposal for a name already pending adds its memories to that item.
   * @returns {Promise<{held: object[], merged: number, skipped: Array<{index: number, reason: string}>}>}
   */
  const propose = async (proposals) => {
    const { result, count } = await mutate((state) => {
      const held = []
      const skipped = []
      let merged = 0
      const decided = new Set(state.tombstones.map(t => t.hash))
      proposals.forEach((proposal, index) => {
        const { item, hash, reason } = normalizeProposal(proposal)
        if (!item) return skipped.push({ index, reason })
        if (decided.has(hash)) return skipped.push({ index, reason: 'already-decided' })
        const pending = state.items.find(i => i.hash === hash)
        if (pending) {
          if (item.kind !== 'entity' || pending.kind !== 'entity') return skipped.push({ index, reason: 'duplicate-pending' })
          const before = pending.memoryIds.length
          pending.memoryIds = [...new Set([...pending.memoryIds, ...item.memoryIds])].slice(0, MAX_MEMORY_IDS)
          if (pending.memoryIds.length > before) merged++
          return undefined
        }
        if (state.items.length >= cap) return skipped.push({ index, reason: 'queue-full' })
        const full = { id: `review_${randomId()}`, ...item, hash, createdAt: now().toISOString() }
        state.items.push(full)
        held.push(full)
        return undefined
      })
      return { held, merged, skipped }
    })
    if (result.held.length) notify(count)
    if (result.skipped.some(s => s.reason === 'queue-full')) log(`⚠️ Graph review queue is full (${cap} pending): proposals not held`)
    return result
  }

  // The write an approved item makes
  const apply = async (item, resolved) => {
    const reason = item.reason || null
    if (item.kind === 'entity') {
      const existing = await entities.findByName(resolved.entity.name)
      const entityId = existing || (await entities.create(resolved.entity, { source: 'model' })).entity.id
      const linked = await entities.linkMemories(entityId, item.memoryIds, 'model')
      return { entityId, created: !existing, linked }
    }
    if (item.kind === 'relation') {
      return links.relate({ fromId: item.from, toId: item.to, kind: item.relation, by: 'model', reason })
    }
    // A peer's item approved as the peer said is the peer's link; any other resolution of it is the owner's own
    const asPeerSaid = resolved.resolution === 'supersede' && resolved.newerId === item.newer
    const by = item.origin !== 'peer' ? 'model' : asPeerSaid ? 'peer' : 'owner'
    if (resolved.resolution === 'supersede') {
      const olderId = resolved.newerId === item.a ? item.b : item.a
      return links.supersede({ newerId: resolved.newerId, olderId, note: resolved.note, by, reason })
    }
    return links.contradict({ aId: item.a, bId: item.b, note: resolved.note, by, reason })
  }

  const approve = async (id, body = {}) => {
    if (!await isAvailable()) throw new HttpError(503, 'Neo4j is not connected: approving needs the graph database')
    const pending = (await read()).items.find(i => i.id === id)
    if (!pending) throw notFound()
    const resolved = validateResolution(pending, body)

    const claimed = (await mutate((state) => {
      const index = state.items.findIndex(i => i.id === id)
      return index === -1 ? null : state.items.splice(index, 1)[0]
    })).result
    if (!claimed) throw notFound()

    const applied = await apply(claimed, resolved).catch(async (err) => {
      await mutate((state) => { state.items.unshift(claimed) })
      throw err
    })
    const { count } = await mutate((state) => addTombstone(state, claimed.hash, 'approved'))
    notify(count)
    return { id: claimed.id, kind: claimed.kind, ...(resolved.resolution && { resolution: resolved.resolution }), applied }
  }

  const dismiss = async (id) => {
    const { result, count } = await mutate((state) => {
      const index = state.items.findIndex(i => i.id === id)
      if (index === -1) return null
      const [item] = state.items.splice(index, 1)
      addTombstone(state, item.hash, 'dismissed')
      return { id: item.id, kind: item.kind }
    })
    if (!result) throw notFound()
    notify(count)
    return result
  }

  /**
   * Record pairs the model judged without proposing anything (unrelated, or a supports/elaborates a scan does not
   * propose), so a later scan does not send them again. Hashes already decided or pending are left as they are.
   */
  const remember = async (hashes) => {
    if (!hashes.length) return 0
    const { result } = await mutate((state) => {
      const known = new Set([...state.tombstones, ...state.judged, ...state.items].map(t => t.hash))
      const fresh = [...new Set(hashes)].filter(h => typeof h === 'string' && !known.has(h))
      const at = now().toISOString()
      state.judged = [...state.judged, ...fresh.map(hash => ({ hash, at }))].slice(-maxJudged)
      return fresh.length
    })
    return result
  }

  // Hashes decided, judged or pending: the reasoning job skips these pairs before asking the model
  const knownHashes = async () => {
    const state = await read()
    return new Set([...state.tombstones, ...state.judged, ...state.items].map(t => t.hash))
  }

  /**
   * Hold a federation peer's supersessions ([{ newer, older, peer }], this server's ids) until both memories are in
   * the graph (settle). A pair already waiting is held once; past the cap the oldest drop out.
   */
  const hold = async (entries) => {
    const { result } = await mutate((state) => {
      const fresh = entries.filter(e => e && isMemoryId(e.newer) && isMemoryId(e.older) && e.newer !== e.older && isPeerId(e.peer))
      const waiting = new Set(state.waiting.map(w => pairHash(w.newer, w.older)))
      const at = now().toISOString()
      let held = 0
      for (const { newer, older, peer } of fresh) {
        const hash = pairHash(newer, older)
        if (waiting.has(hash)) continue
        waiting.add(hash)
        state.waiting.push({ newer, older, peer, at })
        held++
      }
      state.waiting = state.waiting.slice(-maxWaiting)
      return held
    })
    return { held: result }
  }

  /**
   * After a memory is written from the inbox: each waiting supersession that names it and whose other memory is in
   * the graph too is settled. When both are the peer's imports it is proposed (origin `peer`); otherwise it is
   * dropped. One whose other memory is still to come keeps waiting.
   */
  const settle = async (memoryId) => {
    const naming = (await read()).waiting.filter(w => w.newer === memoryId || w.older === memoryId)
    if (!naming.length) return { proposed: 0 }
    const memories = await describeMemories([...new Set(naming.flatMap(w => [w.newer, w.older]))])
    const ready = naming.filter(w => memories.has(w.newer) && memories.has(w.older))
    if (!ready.length) return { proposed: 0 }
    const isPeerImport = (id) => memories.get(id).source === 'federation'
    const proposals = ready.filter(w => isPeerImport(w.newer) && isPeerImport(w.older)).map(w => ({
      kind: 'contradiction',
      origin: 'peer',
      peer: w.peer,
      reason: `${w.peer} says its newer memory replaces the older one`,
      a: w.older,
      b: w.newer,
      suggestion: 'supersedes',
      newer: w.newer
    }))
    const done = new Set(ready.map(w => pairHash(w.newer, w.older)))
    await mutate((state) => {
      state.waiting = state.waiting.filter(w => !done.has(pairHash(w.newer, w.older)))
    })
    const { held } = proposals.length ? await propose(proposals) : { held: [] }
    return { proposed: held.length }
  }

  const count = async () => (await read()).items.length

  return { list, propose, approve, dismiss, remember, knownHashes, count, hold, settle }
}

let instance = null

const DESCRIBE = `
  MATCH (m:Memory) WHERE m.id IN $ids
  RETURN m.id AS id, left(coalesce(m.content, ''), 600) AS content, m.category AS category, m.scope AS scope,
         m.source AS source, toString(m.timestamp) AS timestamp, toString(m.receivedAt) AS receivedAt`

function getGraphReview() {
  if (!instance) {
    const db = require('./neo4j-service').getNeo4jService()
    instance = createGraphReview({
      entities: require('./memory-entities').getMemoryEntities(),
      links: require('./memory-links').getMemoryLinks(),
      describeMemories: async (ids) => new Map((await db.read(DESCRIBE, { ids })).map(r => [r.id, r])),
      isAvailable: () => db.isAvailable(),
      notify: (count) => require('../utils/broadcast').broadcastToOwner('memory:review', { count })
    })
  }
  return instance
}

module.exports = { MAX_ITEMS, KINDS, pairHash, isReviewId, createGraphReview, getGraphReview }
