/**
 * Memory review inbox (data/memories/inbox.json)
 *
 * Memories the server did not get from the owner are held here instead of going straight into the graph:
 * - `model`: proposed by the model with <memory> tags in a chat reply (unless the owner turned on
 *   auto-approve for model memories)
 * - `federation`: received from a peer (sync, import, relay bootstrap); always held
 * - `marketplace`: imported from an IPFS CID; always held
 * - `record`: imported from someone else's published record by its CID; always held. An item whose
 *   `source.memoryId` is set is a correction of a memory imported earlier: approving it updates that memory
 *   (its text, context, category, tags, importance and stage) instead of creating one, and it carries the
 *   memory's text, context, category, tags and importance as `previous` so the review can show what changes.
 *   An item whose `source.own` is true carries a record of the owner's own (published here, or signed by this
 *   server's wallet on another machine): approving it creates an ordinary memory of the owner's, not an imported one
 *
 * Nothing is embedded or written to Neo4j while an item waits. Approve writes it through the normal create
 * path (memory-service.createMemory) with the proposed scope, after any edits the owner made to its text,
 * category or scope, then runs its kind's approval hook. Approving is all or nothing: when the write or the hook
 * fails the item goes back into the inbox, and a memory the approval created is removed again, so it is never left
 * without what its hook adds (record pointers, a federation or IPFS origin) and approving again does not make a
 * second one. Dismiss drops it and keeps a tombstone (a hash of the normalised text, never the text)
 * so the same proposal is not held again for a while; approved text is remembered the same way, so a model
 * repeating itself does not refill the inbox. The inbox is capped: while it is full new proposals are
 * refused (and reported), so nothing pending is pushed out unseen.
 *
 * Every change notifies the owner with the pending count (Socket.IO `memory:inbox`, see getMemoryInbox).
 *
 * A held item whose text or context looks like a prompt injection (input-sanitizer.detectInjection) carries
 * `signals`, the matched codes, so the review shows it; the log names the codes, never the text.
 */

const crypto = require('crypto')
const { HttpError } = require('../lib/http-error')
const { readJson, updateJson } = require('../lib/atomic-json')
const { dataPath } = require('../utils/data-dir')
const { SHARED, isScope, parseScope } = require('./memory-scope')
const { detectInjection } = require('../lib/input-sanitizer')
const { RECORD_SOURCE, isUntrustedSource, isRestoredId } = require('./memory-record-state')

const MAX_ITEMS = 200
const MAX_TOMBSTONES = 500
const TOMBSTONE_TTL_MS = 30 * 24 * 60 * 60 * 1000
const MAX_BULK = 100
const MAX_TEXT = 4000
const MAX_CONTEXT = 1000
const MAX_REASON = 300
const MAX_TAGS = 20
const MAX_TAG = 50
const MAX_CATEGORY = 32
const MAX_SOURCE_VALUE = 200

const KINDS = ['model', 'federation', 'marketplace', 'record']
// The memory source each kind writes; every kind but model is an untrusted source (memory-record-state.js)
const SOURCE_LABEL = { model: 'llm-extracted', federation: 'federation', marketplace: 'marketplace', record: RECORD_SOURCE }
// The source of a memory the owner wrote (memory-service's default)
const OWN_SOURCE = 'manual'
const SOURCE_FIELDS = ['chatId', 'templateId', 'sourceServerId', 'originalId', 'contentHash', 'cid', 'root', 'author', 'memoryId', 'canon']
const EDIT_FIELDS = ['content', 'category', 'scope']
const INBOX_ID = /^inbox_[a-f0-9]{16}$/
const CATEGORY = /^[a-z][a-z0-9_-]{0,31}$/
const MEMORY_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/
const DEFAULT_CATEGORY = 'emergence'

const bad = (message) => new HttpError(400, message)
const isInboxId = (id) => typeof id === 'string' && INBOX_ID.test(id)
const clip = (text, max) => (text.length > max ? text.slice(0, max) : text)
const emptyState = () => ({ version: 1, settings: { autoApproveModel: false }, items: [], tombstones: [] })

// Same text (ignoring case, punctuation spacing and repeated whitespace) gives the same hash.
const hashText = (text) => crypto.createHash('sha256')
  .update(String(text).normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim())
  .digest('hex')

// A change to an existing memory is one per version of its record. Hashed from a string with a newline, which
// normalised text never holds, so no memory text can collide with it.
const hashCorrection = (cid) => crypto.createHash('sha256').update(`record-edit\n${cid}`).digest('hex')

const normalizeState = (state) => ({
  ...emptyState(),
  ...(state && typeof state === 'object' ? state : {}),
  settings: { autoApproveModel: state?.settings?.autoApproveModel === true },
  items: Array.isArray(state?.items) ? state.items : [],
  tombstones: Array.isArray(state?.tombstones) ? state.tombstones : []
})

// Only a record item may name a memory it changes (memoryId), or be the owner's own record (own); any other kind
// always creates a memory with its kind's source
const cleanSource = (kind, source) => ({
  ...Object.fromEntries(SOURCE_FIELDS
    .filter(k => typeof source?.[k] === 'string' && source[k] && (k !== 'memoryId' || kind === 'record'))
    .map(k => [k, clip(source[k], MAX_SOURCE_VALUE)])),
  ...(kind === 'record' && source?.own === true && { own: true })
})

// The memory source an approved item is created with: the owner's own record makes an ordinary memory
const sourceLabelOf = (item) => (item.kind === 'record' && item.source?.own === true ? OWN_SOURCE : SOURCE_LABEL[item.kind])

const cleanImportance = (value) => {
  const n = Number(value)
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0.5
}

const cleanTags = (tags) => (Array.isArray(tags)
  ? [...new Set(tags.filter(t => typeof t === 'string' && t.trim()).map(t => clip(t.trim(), MAX_TAG)))].slice(0, MAX_TAGS)
  : [])

// What an existing memory has now, kept with a change to it so the review can show both: its text, context,
// category, tags and importance, each clipped like the proposed field (a field it lacks is left out)
const cleanPrevious = (previous) => {
  if (typeof previous?.text !== 'string') return null
  return {
    text: clip(previous.text, MAX_TEXT),
    ...(typeof previous.context === 'string' && { context: clip(previous.context, MAX_CONTEXT) }),
    ...(typeof previous.category === 'string' && { category: clip(previous.category, MAX_CATEGORY) }),
    ...(Array.isArray(previous.tags) && { tags: cleanTags(previous.tags) }),
    ...(previous.importance !== undefined && previous.importance !== null && { importance: cleanImportance(previous.importance) })
  }
}

// A proposal -> { proposed } or { reason } when it cannot be held.
const normalizeProposed = (p = {}) => {
  const text = typeof p.text === 'string' ? clip(p.text.trim(), MAX_TEXT) : ''
  if (!text) return { reason: 'empty' }
  const scope = p.scope === undefined || p.scope === null ? SHARED : p.scope
  if (!isScope(scope)) return { reason: 'invalid-scope' }
  const category = typeof p.category === 'string' && CATEGORY.test(p.category) ? p.category : DEFAULT_CATEGORY
  const tags = cleanTags(p.tags)
  const stage = Number.isInteger(p.stage) && p.stage >= 1 && p.stage <= 5 ? p.stage : undefined
  return {
    proposed: {
      // An id in the prefix reserved for restored records is dropped: the memory gets a fresh one
      ...(typeof p.id === 'string' && MEMORY_ID.test(p.id) && !isRestoredId(p.id) && { id: p.id }),
      text,
      context: typeof p.context === 'string' ? clip(p.context, MAX_CONTEXT) : '',
      category,
      importance: cleanImportance(p.importance),
      tags,
      scope,
      ...(stage && { stage }),
      ...(typeof p.type === 'string' && /^[a-z_-]{1,32}$/.test(p.type) && { type: p.type }),
      ...(typeof p.timestamp === 'string' && !Number.isNaN(Date.parse(p.timestamp)) && { timestamp: p.timestamp })
    }
  }
}

// What the update path receives for an approved change to an existing memory: its impact, significance, scope,
// source and record pointers are kept
const updateDataOf = (item, edits) => {
  const p = item.proposed
  return {
    content: { text: edits.content ?? p.text, context: p.context || '' },
    category: edits.category ?? p.category,
    tags: p.tags,
    importance: p.importance,
    stage: p.stage || 1
  }
}

// Owner edits on approve: text, category and scope only.
const validateEdits = (edits = {}) => {
  if (!edits || typeof edits !== 'object' || Array.isArray(edits)) throw bad('edits must be an object')
  const unknown = Object.keys(edits).filter(k => !EDIT_FIELDS.includes(k))
  if (unknown.length) throw bad(`only ${EDIT_FIELDS.join(', ')} can be edited before approving (not ${unknown.join(', ')})`)
  const out = {}
  if (edits.content !== undefined) {
    const text = typeof edits.content === 'string' ? edits.content.trim() : ''
    if (!text || text.length > MAX_TEXT) throw bad(`content must be 1-${MAX_TEXT} characters`)
    out.content = text
  }
  if (edits.category !== undefined) {
    if (typeof edits.category !== 'string' || !CATEGORY.test(edits.category)) throw bad('category must be a lowercase label such as "social"')
    out.category = edits.category
  }
  if (edits.scope !== undefined) out.scope = parseScope(edits.scope)
  return out
}

const validateBulk = (body) => {
  const { action, ids } = body || {}
  if (action !== 'approve' && action !== 'dismiss') throw bad('action must be "approve" or "dismiss"')
  if (!Array.isArray(ids) || ids.length === 0) throw bad('ids must be a non-empty array of inbox ids')
  if (ids.length > MAX_BULK) throw bad(`ids may hold at most ${MAX_BULK} inbox ids`)
  if (!ids.every(isInboxId)) throw bad('ids must hold inbox ids (inbox_ followed by 16 hex digits)')
  if (new Set(ids).size !== ids.length) throw bad('ids must not repeat an id')
  return { action, ids }
}

// The memory the create path receives for an approved item.
const memoryDataOf = (item, edits) => {
  const p = item.proposed
  return {
    ...(p.id && !isRestoredId(p.id) && { id: p.id }),
    content: { text: edits.content ?? p.text, context: p.context || '', impact: '', significance: 'normal' },
    category: edits.category ?? p.category,
    importance: p.importance,
    tags: p.tags,
    scope: edits.scope ?? p.scope,
    stage: p.stage || 1,
    type: p.type || 'observation',
    source: sourceLabelOf(item),
    ...(p.timestamp && { timestamp: p.timestamp })
  }
}

/**
 * @param {object} deps
 * @param {string} [deps.file] inbox JSON file
 * @param {(data: object, options?: {embed?: boolean}) => Promise<object>} deps.createMemory the normal create path
 * @param {(id: string, data: object, options?: {embed?: boolean}) => Promise<object>} [deps.updateMemory] the update
 *   path for an item that changes an existing memory (`source.memoryId`); resolves the updated memory
 * @param {() => Promise<unknown>} [deps.embedPending] embeds, in batches, the memories a bulk approval saved without
 *   an embedding (`embed: false`); must not throw
 * @param {(id: string) => Promise<void>} [deps.deleteMemory] removes a memory an approval created when its approval
 *   hook fails; rejects when it cannot
 * @param {(id: string) => Promise<boolean>} deps.memoryExists
 * @param {() => Promise<boolean>} deps.isAvailable whether the graph can take writes
 * @param {Record<string, (item: object) => Promise<void>>} [deps.beforeApprove] per kind: refuses an item that can
 *   no longer be approved by throwing (the item stays)
 * @param {Record<string, (item: object, memory: object) => Promise<void>>} [deps.afterCreate] per kind
 * @param {(count: number) => void} [deps.notify]
 * @param {(item: object, memory: object) => void} [deps.onApproved] after an approval is complete; must not throw
 */
function createMemoryInbox({
  file = dataPath('memories', 'inbox.json'),
  now = () => new Date(),
  randomId = () => crypto.randomBytes(8).toString('hex'),
  createMemory,
  updateMemory,
  deleteMemory,
  memoryExists,
  isAvailable,
  beforeApprove = {},
  afterCreate = {},
  embedPending = async () => {},
  notify = () => {},
  onApproved = () => {},
  cap = MAX_ITEMS,
  maxTombstones = MAX_TOMBSTONES,
  tombstoneTtlMs = TOMBSTONE_TTL_MS
}) {
  const read = async () => normalizeState(await readJson(file, emptyState()))

  // Serialized read-modify-write; fn mutates the state and returns the call's result.
  const mutate = (fn) => {
    let result
    return updateJson(file, emptyState(), (raw) => {
      const state = normalizeState(raw)
      result = fn(state)
      return state
    }).then((state) => ({ result, count: state.items.length }))
  }

  const liveTombstones = (state) => {
    const cutoff = now().getTime() - tombstoneTtlMs
    return state.tombstones.filter(t => Date.parse(t.at) >= cutoff)
  }

  const addTombstone = (state, hash, outcome) => {
    state.tombstones = [...liveTombstones(state).filter(t => t.hash !== hash), { hash, at: now().toISOString(), outcome }]
      .slice(-maxTombstones)
  }

  const notFound = () => new HttpError(404, 'Inbox item not found')

  const list = async () => {
    const state = await read()
    return { items: state.items, count: state.items.length, cap, settings: state.settings }
  }

  /**
   * Hold proposals: [{ kind, reason, source, proposed: { text, context, category, importance, tags, scope, ... } }]
   * @returns {Promise<{held: object[], skipped: Array<{index: number, reason: string}>}>}
   */
  const propose = async (proposals) => {
    const { result, count } = await mutate((state) => {
      state.tombstones = liveTombstones(state)
      const held = []
      const skipped = []
      const pending = new Set(state.items.map(i => i.hash))
      const decided = new Set(state.tombstones.map(t => t.hash))
      proposals.forEach((proposal, index) => {
        if (!KINDS.includes(proposal?.kind)) return skipped.push({ index, reason: 'invalid-kind' })
        const { proposed, reason } = normalizeProposed(proposal.proposed)
        if (!proposed) return skipped.push({ index, reason })
        const source = cleanSource(proposal.kind, proposal.source)
        // A change to an existing memory is one per version of its record: it may keep the text (only its tags or
        // category change, or it goes back to earlier wording), so its text is not what makes it a repeat
        const hash = source.memoryId ? hashCorrection(source.cid ?? '') : hashText(proposed.text)
        if (pending.has(hash)) return skipped.push({ index, reason: 'duplicate-pending' })
        if (decided.has(hash)) return skipped.push({ index, reason: 'recently-decided' })
        if (state.items.length >= cap) return skipped.push({ index, reason: 'inbox-full' })
        const signals = detectInjection(`${proposed.text}\n${proposed.context}`).signals.map(s => s.code)
        const previous = cleanPrevious(proposal.previous)
        const item = {
          id: `inbox_${randomId()}`,
          kind: proposal.kind,
          reason: clip(String(proposal.reason || ''), MAX_REASON),
          source,
          proposed,
          ...(previous && { previous }),
          hash,
          createdAt: now().toISOString(),
          ...(signals.length && { signals })
        }
        state.items.push(item)
        pending.add(hash)
        held.push(item)
      })
      return { held, skipped }
    })
    if (result.held.length) notify(count)
    for (const item of result.held.filter(i => i.signals)) {
      console.log(`⚠️ Memory inbox: ${item.kind} item ${item.id} held with injection signals ${item.signals.join(',')}`)
    }
    if (result.skipped.some(s => s.reason === 'inbox-full')) {
      console.log(`⚠️ Memory inbox is full (${cap} pending): ${result.skipped.filter(s => s.reason === 'inbox-full').length} proposals not held`)
    }
    return result
  }

  const findItem = async (id) => {
    const item = (await read()).items.find(i => i.id === id)
    if (!item) throw notFound()
    return item
  }

  // embed: false leaves the embedding to embedPending (bulk approval)
  const approveOne = async (id, rawEdits, { embed = true } = {}) => {
    const edits = validateEdits(rawEdits)
    if (!await isAvailable()) throw new HttpError(503, 'Neo4j is not connected: approving a memory needs the graph database')
    const item = await findItem(id)
    const target = item.kind === 'record' ? item.source?.memoryId : undefined
    if (target) {
      if (edits.scope !== undefined) throw bad('the scope of an existing memory cannot be changed by approving a change to it')
      if (!await memoryExists(target)) throw new HttpError(409, 'The memory this change applies to no longer exists')
    } else if (item.proposed.id && await memoryExists(item.proposed.id)) {
      throw new HttpError(409, `A memory with id ${item.proposed.id} already exists`)
    }
    await beforeApprove[item.kind]?.(item)

    // Claim the item first so two approvals cannot both write it; a failed write puts it back.
    const claimed = (await mutate((state) => {
      const index = state.items.findIndex(i => i.id === id)
      return index === -1 ? null : state.items.splice(index, 1)[0]
    })).result
    if (!claimed) throw notFound()

    const putBack = () => mutate((state) => { state.items.unshift(claimed) })
    const write = () => (target
      ? updateMemory(target, updateDataOf(claimed, edits), { embed })
      : createMemory(memoryDataOf(claimed, edits), { embed }))
    const memory = await Promise.resolve().then(write).catch(async (err) => {
      await putBack()
      throw err
    })
    // A hook that fails undoes the approval: a created memory is removed and the item put back, so approving again
    // finishes the work. A change to an existing memory stays written and its item goes back, so approving it again
    // writes the same change and runs the hook again. A created memory that cannot be removed keeps the item out of
    // the inbox, so approving it again cannot make a second memory.
    await Promise.resolve().then(() => afterCreate[claimed.kind]?.(claimed, memory)).catch(async (err) => {
      console.log(`❌ Memory inbox: the ${claimed.kind} hook for ${claimed.id} failed: ${err.message}`)
      const removed = target ? true : await Promise.resolve().then(() => deleteMemory(memory.id)).then(() => true, (e) => {
        console.log(`❌ Memory inbox: memory ${memory.id} from ${claimed.id} could not be removed after its hook failed: ${e.message}`)
        return false
      })
      if (removed) await putBack()
      throw err
    })
    const { count } = await mutate((state) => addTombstone(state, claimed.hash, 'approved'))
    onApproved(claimed, memory)
    return {
      result: {
        id: claimed.id,
        kind: claimed.kind,
        memory: { id: memory.id, scope: memory.scope, category: memory.category },
        edited: Object.keys(edits),
        ...(target && { updated: true })
      },
      count
    }
  }

  const dismissOne = async (id) => {
    const { result, count } = await mutate((state) => {
      const index = state.items.findIndex(i => i.id === id)
      if (index === -1) return null
      const [item] = state.items.splice(index, 1)
      addTombstone(state, item.hash, 'dismissed')
      return { id: item.id, kind: item.kind }
    })
    if (!result) throw notFound()
    return { result, count }
  }

  const approve = async (id, edits = {}) => {
    const { result, count } = await approveOne(id, edits)
    notify(count)
    return result
  }

  const dismiss = async (id) => {
    const { result, count } = await dismissOne(id)
    notify(count)
    return result
  }

  // Each id in turn; one failure does not stop the rest. Approved memories are saved first and embedded afterwards in
  // batches (one model request per batch instead of one per memory), without the caller waiting.
  const bulk = async (body) => {
    const { action, ids } = validateBulk(body)
    const run = action === 'approve' ? (id) => approveOne(id, {}, { embed: false }) : dismissOne
    const done = []
    const failed = []
    for (const id of ids) {
      const outcome = await run(id).then(({ result }) => ({ result }), (error) => ({ error }))
      if (outcome.error) {
        const status = outcome.error.status || 500
        failed.push({ id, status, error: status === 500 ? 'Internal error' : outcome.error.message })
        if (status === 500) console.log(`❌ Memory inbox ${action} ${id} failed: ${outcome.error.message}`)
      } else {
        done.push(outcome.result)
      }
    }
    if (done.length) notify((await read()).items.length)
    if (action === 'approve' && done.length) {
      Promise.resolve().then(embedPending).catch(err => console.log(`⚠️ Memory inbox: embedding the approved memories failed: ${err.message}`))
    }
    return { action, done, failed }
  }

  const getSettings = async () => (await read()).settings

  const updateSettings = async (patch) => {
    if (typeof patch?.autoApproveModel !== 'boolean') throw bad('autoApproveModel must be true or false')
    const { result } = await mutate((state) => {
      state.settings = { ...state.settings, autoApproveModel: patch.autoApproveModel }
      return state.settings
    })
    return result
  }

  return { list, propose, approve, dismiss, bulk, getSettings, updateSettings }
}

// Work to do after an approved item of a kind is written, registered by the services that import that kind
// (memory-sync-service: federation, memory-ipfs-service: marketplace, record-import: record). For an item that
// changes an existing memory the hook gets the updated memory. Registering from their side keeps this
// module free of a require cycle with them.
const approvalHooks = {}
const registerApprovalHook = (kind, fn) => {
  if (!KINDS.includes(kind) || typeof fn !== 'function') throw new Error(`Bad approval hook for ${kind}`)
  approvalHooks[kind] = fn
}

// Checks that an item of a kind can still be approved, run before it is claimed (record-import: record, whose
// record may have been withdrawn since it was held). A throw refuses the approval and the item stays.
const approvalChecks = {}
const registerApprovalCheck = (kind, fn) => {
  if (!KINDS.includes(kind) || typeof fn !== 'function') throw new Error(`Bad approval check for ${kind}`)
  approvalChecks[kind] = fn
}

let instance = null

// The shared inbox, wired to the memory services (looked up lazily: they pull in the Neo4j driver).
function getMemoryInbox() {
  if (!instance) {
    const memoryService = () => require('./memory-service')
    instance = createMemoryInbox({
      createMemory: (data, options) => memoryService().createMemory(data, options),
      // updateMemory merges content, so the memory's impact and significance are kept
      updateMemory: async (id, data, options) => {
        const result = await memoryService().updateMemory(id, data, options)
        if (!result.success) throw new HttpError(409, 'The memory this change applies to no longer exists')
        return result.memory
      },
      deleteMemory: async (id) => {
        const result = await memoryService().deleteMemory(id)
        if (!result.success) throw new Error(result.error)
      },
      memoryExists: async (id) => Boolean(await memoryService().getMemory(id)),
      isAvailable: () => require('./neo4j-service').getNeo4jService().isAvailable(),
      beforeApprove: approvalChecks,
      afterCreate: approvalHooks,
      embedPending: () => require('./memory-reembed').getMemoryReembed().backfill(),
      notify: (count) => require('../utils/broadcast').broadcastToOwner('memory:inbox', { count }),
      // A model proposal is a memory from chat: queue it for the local model's link and contradiction analysis
      onApproved: (item, memory) => {
        if (item.kind === 'model') require('./memory-reasoning').getMemoryReasoning().enqueue(memory.id, 'chat')
      }
    })
  }
  return instance
}

const LIMITS = { MAX_TEXT, MAX_CONTEXT, MAX_TAGS, MAX_TAG, CATEGORY }

module.exports = {
  MAX_ITEMS,
  LIMITS,
  SOURCE_LABEL,
  isUntrustedSource,
  createMemoryInbox,
  getMemoryInbox,
  registerApprovalHook,
  approvalHooks,
  registerApprovalCheck,
  approvalChecks,
  validateBulk,
  isInboxId
}
