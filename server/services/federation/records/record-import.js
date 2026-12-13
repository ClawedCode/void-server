// Imports a published record by its CID: fetches the block and the records it depends on (its root and target)
// from IPFS, verifies each, checks they belong together, and only then pins and stores them, dependencies first.
//
// importByCid then acts on what it imported, by kind, never writing a memory itself:
// - publish (or a patch of a record not imported yet): the current version is held in the memory inbox as a
//   `record` item; approving it creates the memory and points it at that version (the approval hook below)
// - patch of an imported memory: the new version is held as a change to that memory, with what the memory has now
// - invalidate of an imported memory: the memory is marked withdrawn (recall leaves it out unless the owner kept
//   it) and the owner told, once
// - annotate, or anything with no imported memory to act on: only stored
// A patch or invalidate by anyone but the root's author is not accepted (the lineage rejects it). A record by a
// blocked author, or on a blocked author's root, is refused before anything is pinned or stored.
//
// applyMirrored acts on a record the mirror already stored, never fetching: a patch or invalidate of a root a
// memory was imported from gets what importing it would give (an inbox edit, or the withdrawn mark and one
// notification). A publish is held in the inbox as importing it would, only when the mirror asks (`propose`, its
// autoPropose setting). Anything else, and any record by an author blocked here, is ignored.
//
// Imports and mirrored records run one at a time and need the graph. Approving a record item is checked again
// first (checkApprovable): a version since rejected, a record since withdrawn, or a second memory of one record
// cannot be approved.
const { HttpError } = require('../../../lib/http-error')
const { verifyRecord, isRecordCid } = require('./record-format')
const { ORIGIN } = require('./record-store')
const { getRecordService } = require('./record-service')
const { registerApprovalHook, registerApprovalCheck } = require('../../memory-inbox')

const DEFAULT_MAX_RECORDS = 50
const WITHDRAWN = 'This record was withdrawn by its author'
// The refusals a mirrored record meets in the ordinary course, by code: its correction is already waiting in the
// inbox, the owner decided that version in the last 30 days, or its record was withdrawn. applyMirrored answers them
// as ignored instead of failing, so the mirror does not retry them.
const ALREADY_WAITING = 'RECORD_ALREADY_WAITING'
const RECENTLY_DECIDED = 'RECORD_RECENTLY_DECIDED'
const RECORD_WITHDRAWN = 'RECORD_WITHDRAWN'
const ORDINARY_REFUSALS = new Set([ALREADY_WAITING, RECENTLY_DECIDED, RECORD_WITHDRAWN])
const refusal = (message, code) => Object.assign(new HttpError(409, message), { code })
const ROOT_UNAVAILABLE = 'The root record is not available on this server'

// How an author is named in an inbox reason
const shortAuthor = (author) => `${author.slice(0, 8)}…`

// The reasons the inbox gives for not holding a proposal, as the owner reads them
const NOT_HELD = {
  'duplicate-pending': 'This record is already waiting in the memory inbox',
  'recently-decided': 'This record was approved or dismissed in the last 30 days',
  'inbox-full': 'The memory inbox is full; approve or dismiss items first'
}

// A record cannot date its memory later than the version was signed, or than now: such a timestamp becomes the
// earlier of the two, so it cannot hold the most recent place in recall
const clampTimestamp = (timestamp, createdAt, now) => {
  const earlier = Date.parse(createdAt) <= now.getTime() ? createdAt : now.toISOString()
  return Date.parse(timestamp) > Date.parse(earlier) ? earlier : timestamp
}

// What the inbox holds for a version of a record: the memory it carries, recalled everywhere
const proposedOf = (version, now) => {
  const { memory, createdAt } = version.record
  return {
    text: memory.text,
    context: memory.context,
    category: memory.category,
    tags: memory.tags,
    importance: memory.importance,
    stage: memory.stage,
    timestamp: clampTimestamp(memory.timestamp, createdAt, now),
    scope: 'shared'
  }
}

const FEATURE_OFF = {
  ipfs: 'The IPFS feature is off, so records cannot be fetched.',
  federation: 'The federation feature is off.'
}

const createRecordImporter = ({ store, ipfs, maxRecords = DEFAULT_MAX_RECORDS, records, inbox, graph, notify, features, isBlocked = () => false, now = () => new Date() }) => {
  // A held record whose object file reads and verifies, or null
  const heldRecord = async (cid) => {
    const held = await store.get(cid).catch(() => null)
    const stored = held ? verifyRecord(held.bytes, cid) : null
    return stored?.ok ? { cid, record: stored.record, bytes: held.bytes, held: true } : null
  }

  // One record: from the store when held, else fetched and verified. Nothing is written here.
  // beforeFetch runs just before a block is fetched (the import limit counts only those).
  // A held record whose object file is missing or damaged counts as not held: it is fetched again, and storing
  // it puts a missing file back.
  const load = async (cid, beforeFetch) => {
    const held = await heldRecord(cid)
    if (held) return held
    beforeFetch()
    const bytes = await ipfs.getBlock(cid).catch((err) => {
      if (err?.code === 'TOO_LARGE') throw new HttpError(400, `Not a valid record: ${cid}`)
      throw new HttpError(502, `Could not fetch ${cid} from IPFS`)
    })
    const verified = verifyRecord(bytes, cid)
    if (!verified.ok) throw new HttpError(400, `Not a valid record: ${cid}`)
    return { cid, record: verified.record, bytes, held: false }
  }

  const rootOf = (entry) => entry.record.root ?? entry.cid

  // Every record the import needs, keyed by CID in dependency-first order (a post-order walk of root and target).
  // Only records that must be fetched count toward maxRecords. A held record's own dependencies were stored before
  // it, so they are walked only when missing; a record still to be stored always has both its dependencies walked.
  const collect = async (start) => {
    const entries = new Map()
    let toFetch = 0
    const beforeFetch = () => {
      if (++toFetch > maxRecords) throw new HttpError(400, 'This record depends on too many others')
    }
    const walk = async (cid) => {
      if (entries.has(cid)) return
      const entry = await load(cid, beforeFetch)
      entries.set(cid, null) // visited: a record reached through both root and target is walked once
      for (const dep of new Set([entry.record.root, entry.record.target])) {
        if (dep && !(entry.held && await store.has(dep))) await walk(dep)
      }
      entries.delete(cid)
      entries.set(cid, entry)
    }
    await walk(start)
    return entries
  }

  const assertConsistent = (entries) => {
    for (const entry of entries.values()) {
      if (entry.held) continue // checked when it was stored
      const { root, target } = entry.record
      if (!root) continue
      if (entries.get(root).record.kind !== 'publish') throw new HttpError(400, `Record root is not a publish record: ${entry.cid}`)
      if (rootOf(entries.get(target)) !== root) throw new HttpError(400, `Record target belongs to a different root: ${entry.cid}`)
    }
  }

  // The record's author and its root's author (from the store when the walk did not reach the held root)
  const assertNotBlocked = async (entries, cid) => {
    const target = entries.get(cid)
    const root = rootOf(target)
    const rootRecord = entries.get(root)?.record ?? (await heldRecord(root))?.record
    for (const author of new Set([target.record.author, rootRecord?.author])) {
      if (author && await isBlocked(author)) throw new HttpError(409, 'This author is blocked on this server')
    }
  }

  const fetchWithDependencies = async (cid) => {
    if (!isRecordCid(cid)) throw new HttpError(400, 'Not a record CID')
    const entries = await collect(cid)
    assertConsistent(entries)
    await assertNotBlocked(entries, cid)

    const fresh = [...entries.values()].filter((e) => !e.held)
    for (const entry of fresh) {
      await ipfs.pinCid(entry.cid, { name: entry.cid, size: entry.bytes.length }).catch((err) => {
        console.log(`❌ Could not pin record ${entry.cid}: ${err?.code || err?.message}`)
        throw new HttpError(502, `Could not pin ${entry.cid}`)
      })
    }
    const added = []
    for (const entry of fresh) {
      const result = await store.add({ cid: entry.cid, bytes: entry.bytes, origin: ORIGIN.CID_IMPORT }).catch((err) => {
        // The store never overwrites an object file that holds other bytes
        if (err?.code === 'RECORD_OBJECT_CONFLICT') throw new HttpError(409, `The stored file of record ${entry.cid} is damaged and is not replaced`)
        throw err
      })
      if (result.added) added.push(entry.cid)
    }

    const target = entries.get(cid)
    console.log(`📥 Imported record ${cid}: ${added.length} new of ${entries.size}`)
    return { cid, record: target.record, root: rootOf(target), added }
  }

  // Hold a proposal in the inbox; one the inbox does not hold (already pending, recently decided, full) is a 409
  const hold = async (proposal) => {
    const { held, skipped } = await inbox.propose([proposal])
    if (held.length) return held[0].id
    const reason = skipped[0]?.reason ?? 'not held'
    const message = NOT_HELD[reason] ?? `Not held for review: ${reason}`
    if (reason === 'duplicate-pending') throw refusal(message, ALREADY_WAITING)
    throw reason === 'recently-decided' ? refusal(message, RECENTLY_DECIDED) : new HttpError(409, message)
  }

  // The record item of this root waiting for review (other than the one for `except`), or undefined
  const pendingFor = async (root, except = null) =>
    (await inbox.list()).items.find((i) => i.kind === 'record' && i.source?.root === root && i.source?.cid !== except)

  // A record item of this root already waiting for review with another version: a second item would let the
  // owner approve two memories, or two corrections, of one record
  const assertNoOtherVersionPending = async (root, head) => {
    const pending = await pendingFor(root, head)
    if (pending) throw new HttpError(409, `Not held for review: another version of this record is waiting in the inbox (${pending.id})`)
  }

  // What an import answers, logged with ids only
  const resultOf = (cid, kind, root) => (outcome, message, extra = {}) => {
    console.log(`📥 Record ${cid} (${kind}, root ${root}): ${outcome}${extra.inboxId ? ` as ${extra.inboxId}` : ''}${extra.memoryId ? ` for ${extra.memoryId}` : ''}`)
    return { cid, kind, root, outcome, ...extra, message }
  }

  const importOne = async (cid) => {
    const off = Object.keys(FEATURE_OFF).filter((id) => !features.isEnabled(id))
    if (off.length) throw new HttpError(409, off.map((id) => FEATURE_OFF[id]).join(' '))
    if (!(await graph.isAvailable())) throw new HttpError(503, 'Neo4j is not connected: importing a record needs the graph database')

    const { record, root } = await fetchWithDependencies(cid)
    const loaded = await records.lineageOf(root)
    if (!loaded) throw new HttpError(409, ROOT_UNAVAILABLE)
    const { lineage } = loaded
    const rejected = lineage.rejected.find((r) => r.cid === cid)
    if (rejected) throw new HttpError(400, `This record is not accepted in its history: ${rejected.reason}`)

    if (record.kind === 'annotate') return resultOf(cid, record.kind, root)('stored', 'The note is stored with the record it belongs to.')
    if (await store.isOwn(root)) throw new HttpError(409, 'This is a record you published')

    const [memory] = await graph.memoriesByRoot(root)
    return act({ cid, record, root, lineage, memory })
  }

  // A held record its lineage accepts, of a root this server did not publish, by kind: what importing it does.
  // `memory` is the one imported from the root, if any.
  const act = async ({ cid, record, root, lineage, memory }) => {
    const { kind } = record
    const result = resultOf(cid, kind, root)
    if (kind === 'invalidate') {
      if (!memory) {
        // An item held for this record can no longer be approved (the record's approval check refuses it)
        const pending = await pendingFor(root)
        return result('stored', pending
          ? `The withdrawal is stored. An item for this record is waiting in the inbox (${pending.id}); it can no longer be approved.`
          : 'The withdrawal is stored. No memory was imported from this record.')
      }
      const { withdrawn } = lineage
      await graph.markWithdrawn(root, withdrawn.createdAt)
      // The owner is told once: a withdrawal imported again finds the memory already marked
      if (!memory.withdrawnAt) {
        await notify({
          title: 'A record you imported was withdrawn',
          body: withdrawn.note || 'No reason given',
          priority: 'normal',
          source: 'core:records',
          dedupKey: `record-withdrawn:${root}`,
          link: '/memories'
        })
      }
      return result('withdrawn', memory.keptAt
        ? 'The memory imported from this record is marked withdrawn. You kept it, so it is still in recall.'
        : 'The memory imported from this record is marked withdrawn and left out of recall.', { memoryId: memory.id })
    }

    const head = lineage.versions.find((v) => v.cid === lineage.head)
    const source = { cid: lineage.head, root, author: lineage.author }
    // A patch the imported memory already has needs nothing, withdrawn or not
    if (kind === 'patch' && memory?.head === lineage.head) {
      return result('stored', 'The imported memory already has the current version of this record.', { memoryId: memory.id })
    }
    if (lineage.withdrawn) throw refusal(WITHDRAWN, RECORD_WITHDRAWN)

    if (kind === 'publish' || !memory) {
      if (memory) throw new HttpError(409, `This record is already imported (memory ${memory.id})`)
      await assertNoOtherVersionPending(root, lineage.head)
      const inboxId = await hold({
        kind: 'record',
        reason: `Published record by ${shortAuthor(lineage.author)}`,
        source,
        proposed: proposedOf(head, now())
      })
      return result('held', 'The record is waiting for your review in the memory inbox.', { inboxId })
    }

    // A patch of a record a memory was imported from, with a version the memory does not have yet
    await assertNoOtherVersionPending(root, lineage.head)
    const inboxId = await hold({
      kind: 'record',
      reason: `Correction by ${shortAuthor(lineage.author)}`,
      source: { ...source, memoryId: memory.id },
      previous: { text: memory.text, context: memory.context, category: memory.category, tags: memory.tags, importance: memory.importance },
      proposed: proposedOf(head, now())
    })
    return result('edit-held', 'The correction is waiting for your review in the memory inbox.', { inboxId, memoryId: memory.id })
  }

  // A record the mirror stored. Only a patch or invalidate its lineage accepts (so by the root's author), by an
  // author not blocked here, of a root this server did not publish and a memory was imported from, is acted on,
  // exactly as importing it would. With `propose`, so is a publish no memory was imported from and of which no
  // version waits in the inbox. The checks that need no graph come first, so only such a record asks the mirror to
  // retry while the graph is down; any failure but the ordinary refusals rejects.
  const applyOne = async (cid, { propose = false } = {}) => {
    const ignored = { cid, outcome: 'ignored' }
    const record = (await heldRecord(cid))?.record
    const proposing = propose && record?.kind === 'publish'
    if (!proposing && record?.kind !== 'patch' && record?.kind !== 'invalidate') return ignored
    if (await isBlocked(record.author)) return ignored
    const root = record.root ?? cid
    const loaded = await records.lineageOf(root)
    if (!loaded || loaded.lineage.rejected.some((r) => r.cid === cid)) return ignored
    if (await store.isOwn(root)) return ignored
    if (!(await graph.isAvailable())) return { ...ignored, retry: true }
    const [memory] = await graph.memoriesByRoot(root)
    if (proposing ? memory || (await pendingFor(root)) : !memory) return ignored
    return act({ cid, record, root, lineage: loaded.lineage, memory }).catch((err) => {
      if (ORDINARY_REFUSALS.has(err?.code)) return ignored
      throw err
    })
  }

  // One at a time, so the check that no other version is pending and the hold that follows cannot interleave
  let queue = Promise.resolve()
  const serially = (fn) => (...args) => {
    const run = queue.then(() => fn(...args))
    queue = run.catch(() => {})
    return run
  }
  const importByCid = serially(importOne)
  const applyMirrored = serially(applyOne)

  return { fetchWithDependencies, importByCid, applyMirrored }
}

// After the owner approves a record item: point the memory at the version that was proposed
const pointApproved = (records) => (item, memory) =>
  records.pointImported(memory.id, { root: item.source.root, head: item.source.cid })

// Before the owner approves a record item: the version it proposes must still be readable and accepted, and the
// record not withdrawn, so an approval never makes a memory without record pointers or of a withdrawn record.
// An item that would create a memory (not a correction) is refused when one was already imported from the record.
const checkApprovable = (records, graph) => async (item) => {
  const { root, cid, memoryId } = item.source ?? {}
  const loaded = typeof root === 'string' ? await records.lineageOf(root) : null
  if (!loaded) throw new HttpError(409, ROOT_UNAVAILABLE)
  const { lineage } = loaded
  if (lineage.withdrawn) throw new HttpError(409, WITHDRAWN)
  const rejected = lineage.rejected.find((r) => r.cid === cid)
  if (rejected) throw new HttpError(409, `This version is not accepted in its history: ${rejected.reason}`)
  if (!lineage.versions.some((v) => v.cid === cid)) throw new HttpError(409, 'This version of the record is not available on this server')
  if (!memoryId && (await graph.memoriesByRoot(root)).length) throw new HttpError(409, 'This record is already imported')
}

registerApprovalCheck('record', (item) => {
  const { neo4jGraph } = require('./record-service')
  return checkApprovable(getRecordService(), neo4jGraph())(item)
})
registerApprovalHook('record', (item, memory) => pointApproved(getRecordService())(item, memory))

let shared = null
const getRecordImporter = () => {
  if (shared) return shared
  const ipfsService = require('../../ipfs-service')
  const { getRecordStore } = require('./record-store')
  const { neo4jGraph } = require('./record-service')
  const { getMemoryInbox } = require('../../memory-inbox')
  const { getNotifications } = require('../../notifications')
  const { getFeatureRegistry } = require('../../feature-registry')
  const { getNeo4jService } = require('../../neo4j-service')
  const graph = neo4jGraph()
  shared = createRecordImporter({
    store: getRecordStore(),
    ipfs: { getBlock: ipfsService.getBlock, pinCid: ipfsService.pinCid },
    records: getRecordService(),
    inbox: getMemoryInbox(),
    graph: { isAvailable: () => getNeo4jService().isAvailable(), memoriesByRoot: graph.memoriesByRoot, markWithdrawn: graph.markWithdrawn },
    notify: (notification) => getNotifications().notify(notification),
    features: getFeatureRegistry(),
    // Required here, not at load: the mirror applies what it stores through this importer
    isBlocked: (author) => require('./record-mirror').getRecordMirror().isBlocked(author)
  })
  return shared
}

module.exports = { createRecordImporter, getRecordImporter, pointApproved, checkApprovable }
