// Record service: publishes a shared memory as an immutable signed record, then patches, annotates and withdraws
// it with further records and reads its history. It also points a memory imported from someone else's record at
// the version the owner approved, and keeps an imported memory whose record was withdrawn. Every outside
// dependency (wallet, IPFS, graph, feature registry) is injected; getRecordService() wires the real ones lazily.
const { HttpError } = require('../../../lib/http-error')
const { isShared } = require('../../memory-scope')
const { buildRecord, verifyRecord, snapshotOf, snapshotHash, contentHash, snapshotProblem, noteProblem, cidDigest, MAX_RECORD_BYTES } = require('./record-format')
const { resolveLineage } = require('./record-lineage')
const { getRecordStore, ORIGIN } = require('./record-store')
const { toNumber } = require('../../../lib/neo4j-number')
const { RECORD_SOURCE, RESTORED_ID_PREFIX } = require('../../memory-record-state')

// What every unpin path answers for an own record (ipfs-service's unpin and Pinata unpin, unpinMemory, the routes)
const RECORD_UNPIN_REFUSAL = 'This CID is a published record and cannot be unpinned. Published records are permanent.'
const OTHER_WALLET = 'This record was published by another wallet'
const ROOT_UNAVAILABLE = 'The root record is not available on this server'
const IMPORTED = "This memory was imported from another author's record and cannot be published as your own"
const ROOT_DROPPED = 'This record was dropped from this server. Import it by its CID in the Memory Inbox to see its history again.'
const HAS_MEMORY = 'A memory already points at this record'
// How long a missing own record file waits for the local IPFS node, and how many are fetched at once; a history
// read waits on it
const REFETCH_TIMEOUT_MS = 10000
const REFETCH_CONCURRENCY = 8
// The pin registry source of every record this server adds to IPFS itself: its own records, and the mirror's records
// a peer served on its route
const RECORD_PIN_SOURCE = 'void-record'

// A memory with the record source came from someone else's record, whether or not its pointers were written
const refuseImported = (memory) => {
  if (memory.source === RECORD_SOURCE) throw new HttpError(409, IMPORTED)
}

// The record pointers a memory carries for the version of its record whose snapshot is `snapshot`, and when that
// record was withdrawn (null when it is not)
const pointersOf = (root, head, author, snapshot, withdrawnAt = null) => ({
  root,
  head,
  author,
  hash: snapshotHash(snapshot),
  contentHash: contentHash(snapshot),
  withdrawnAt
})

// The id of the memory Restore to graph writes for an own root: one per root, so a retry finds it
const restoredMemoryId = (root) => `${RESTORED_ID_PREFIX}${root}`

// The source of a memory the owner wrote (memory-service's default), which a restored memory has
const MANUAL_SOURCE = 'manual'

// A memory with the restored id is taken over only when it is what a failed restore of this root left: the owner's
// own source, no record pointers or this root's, and the snapshot's text and context. Anything else is refused.
const isEarlierRestore = (memory, root, snapshot) =>
  (memory.source ?? MANUAL_SOURCE) === MANUAL_SOURCE &&
  (!memory.record || memory.record.root === root) &&
  memory.content?.text === snapshot.text &&
  (memory.content?.context ?? '') === snapshot.context

// A note given to patch, withdraw or annotate: undefined and null mean none
const checkNote = (note) => {
  const problem = noteProblem(note ?? null)
  if (problem) throw new HttpError(400, `Invalid note: ${problem}`)
  return note ?? null
}

// History entries: what the client shows of a record, without its signature
const entryOf = ({ cid, record, status }) => ({
  cid,
  kind: record.kind,
  author: record.author,
  createdAt: record.createdAt,
  note: record.note,
  memory: record.memory,
  target: record.target,
  ...(status ? { status } : {})
})

function createRecordService({ store, wallet, ipfs, graph, features, now = () => new Date() }) {
  const availability = () => {
    const walletOn = features.isEnabled('wallet')
    const author = walletOn ? wallet.author() : null
    const missing = []
    if (!walletOn) missing.push('The wallet feature is off, so records cannot be signed.')
    else if (!author) missing.push('No wallet is set up, so records cannot be signed.')
    if (!features.isEnabled('ipfs')) missing.push('The IPFS feature is off, so records cannot be stored.')
    if (!features.isEnabled('federation')) missing.push('The federation feature is off.')
    return missing.length ? { available: false, reason: missing.join(' '), author: author || null } : { available: true, reason: null, author }
  }

  const requireAvailable = () => {
    const { available, reason, author } = availability()
    if (!available) throw new HttpError(409, reason)
    return author
  }

  // The store's log entry for a CID, or null; it carries kind, author, root and origin without reading the object
  const logEntry = async (cid) => (typeof cid === 'string' ? (await store.list({ root: cid })).find((e) => e.cid === cid) ?? null : null)

  // A held record that arrived another way (imported by CID, perhaps while the wallet feature was off, or mirrored
  // from a peer) is own once its author is any wallet address on this server: its origin becomes own, so patching,
  // withdrawing, the unpin refusal and the mirror's drop refusal all follow from that one origin. `filter` is a store
  // list filter (a root, an author) or one `cid`; resolves how many were claimed.
  const claimOwnRecords = async ({ cid, ...filter } = {}) => {
    const holds = new Map()
    const held = (author) => {
      if (!holds.has(author)) holds.set(author, Boolean(wallet.holds?.(author)))
      return holds.get(author)
    }
    let claimed = 0
    for (const entry of await store.list(cid ? { root: cid } : filter)) {
      if ((cid && entry.cid !== cid) || entry.origin === ORIGIN.OWN || !held(entry.author)) continue
      if ((await store.claimOwn(entry.cid)).claimed) claimed++
    }
    if (claimed) console.log(`🔑 Claimed ${claimed} record(s) signed by a wallet on this server as own`)
    return claimed
  }

  const ownRoot = async (cid) => {
    if (typeof cid === 'string') await claimOwnRecords({ root: cid })
    const entry = await logEntry(cid)
    return entry?.origin === 'own' && entry.kind === 'publish' ? entry : null
  }

  // A held record read from disk and verified again, or null when its object is missing or damaged
  const readVerified = async (cid) => {
    const held = await store.get(cid).catch(() => null)
    const verified = held ? verifyRecord(held.bytes, cid) : null
    return verified?.ok ? verified.record : null
  }

  // Two patches of one version are ordered by the author's prev chain, which runs through the author's records of
  // other roots: those are read only when there is such a fork
  const chainLookup = async (items, author) => {
    const records = new Map(items.map((i) => [i.cid, i.record]))
    const targets = items.filter((i) => i.record.kind === 'patch').map((i) => i.record.target)
    if (new Set(targets).size < targets.length) {
      for (const { cid } of await store.list({ author })) {
        const record = records.has(cid) ? null : await readVerified(cid)
        if (record) records.set(cid, record)
      }
    }
    return (cid) => records.get(cid) ?? null
  }

  // Own records whose damaged file the store refused to replace: not fetched again while that file is there
  const damaged = new Set()
  const fileGone = (cid) => store.get(cid).then(() => false, (err) => err.code === 'ENOENT')

  // An own record is pinned on the local IPFS node, so one whose file is missing is fetched from there again and its
  // file put back. The store checks the bytes against the CID and never replaces a file with other bytes, so a
  // damaged file stays as it is (and is logged once). null when the node does not give the record.
  const refetchOwn = async (entry) => {
    if (entry.origin !== 'own' || !features.isEnabled('ipfs')) return null
    if (damaged.has(entry.cid)) {
      if (!(await fileGone(entry.cid))) return null
      damaged.delete(entry.cid)
    }
    const bytes = await ipfs.getBlock(entry.cid, { maxBytes: MAX_RECORD_BYTES, timeout: REFETCH_TIMEOUT_MS }).catch(() => null)
    const verified = bytes ? verifyRecord(bytes, entry.cid) : null
    if (!verified?.ok) return null
    const restored = await store.add({ cid: entry.cid, bytes, origin: 'own' }).catch((err) => {
      if (err.code === 'RECORD_OBJECT_CONFLICT') damaged.add(entry.cid)
      console.error(`❌ Own record ${entry.cid} could not be put back from IPFS: ${err.code || err.message}`)
      return null
    })
    if (!restored) return null
    console.log(`♻️ Own record ${entry.cid} put back from the local IPFS node`)
    return verified.record
  }

  // The lineage of a held root from the records the log lists for it; the log entries of those that cannot be read
  // (nor fetched again, for own records, unless `refetch` is false) are `unavailable`, and so are those of the records
  // of this root dropped from the mirror (with `dropped: true`). null when the root itself cannot be read
  const readLineage = async (root, { refetch = true } = {}) => {
    const entries = await store.list({ root })
    const records = await Promise.all(entries.map((entry) => readVerified(entry.cid)))
    // A few at a time, so a lineage with many missing files does not flood the node
    const missing = refetch ? entries.flatMap((entry, i) => (records[i] ? [] : [i])) : []
    const fetchNext = async () => {
      for (let i = missing.shift(); i !== undefined; i = missing.shift()) records[i] = await refetchOwn(entries[i])
    }
    await Promise.all(Array.from({ length: Math.min(REFETCH_CONCURRENCY, missing.length) }, fetchNext))
    const items = []
    const unavailable = []
    entries.forEach((entry, i) => {
      if (records[i]) items.push({ cid: entry.cid, record: records[i] })
      else unavailable.push(entry)
    })
    for (const entry of await store.listDropped({ root })) unavailable.push({ ...entry, dropped: true })
    const rootRecord = items.find((i) => i.cid === root)?.record
    if (rootRecord?.kind !== 'publish') return null
    const lineage = resolveLineage(root, items, await chainLookup(items, rootRecord.author))
    return { lineage, items, unavailable }
  }
  const loadLineage = async (root) => {
    const loaded = await readLineage(root)
    if (!loaded) throw new HttpError(409, ROOT_UNAVAILABLE)
    return loaded
  }
  // A missing patch or withdrawal by the root's author could change the current version or end the lineage, so
  // neither a patch nor a memory's pointers are built on a lineage with one (the pointers would move back to an
  // older version or lose the withdrawal); a missing note, or a record by another wallet, changes neither.
  // Withdrawing needs only the root: a second withdrawal changes nothing the first one did not.
  const loadWholeLineage = async (root, refused) => {
    const loaded = await loadLineage(root)
    const counts = (e) => e.author === loaded.lineage.author && (e.kind === 'patch' || e.kind === 'invalidate')
    if (loaded.unavailable.some(counts)) {
      throw new HttpError(409, `Some records in this history are not available on this server, so it cannot be ${refused}`)
    }
    return loaded
  }
  const recordIn = (items, cid) => items.find((i) => i.cid === cid).record

  // A pin the IPFS node took for a record the store does not hold is removed again, so no pin is left that nothing
  // refers to. The store did not list it, so it is not an own record and the unpin guard lets it through. A failed
  // unpin is logged with the CID for the owner to remove by hand; the write still fails with its own error.
  const unpinUnstored = async (cid) => {
    await ipfs.removeRecord(cid).catch((err) => {
      console.error(`❌ Record ${cid} is pinned on IPFS but was not stored, and unpinning it failed: ${err.message}`)
    })
  }

  // Build and sign a record, add it to IPFS and store it as own
  const emit = async ({ kind, author, root = null, target = null, memory = null, note = null }) => {
    const { record, bytes, cid } = buildRecord(
      { kind, author, createdAt: now().toISOString(), prev: await store.headOf(author), root, target, memory, note },
      (message) => wallet.sign(author, message)
    )
    const reported = await ipfs.addRecord(bytes, cid).catch((e) => {
      throw new HttpError(502, `IPFS did not accept the record: ${e.message}`)
    })
    if (reported !== cid) {
      await unpinUnstored(reported)
      throw new HttpError(502, `IPFS returned a different CID (${reported}) than the record's (${cid})`)
    }
    await store.add({ cid, bytes, record, origin: 'own' }).catch(async (err) => {
      if (!(await store.has(cid).catch(() => true))) await unpinUnstored(cid)
      throw err
    })
    return { cid, record }
  }

  // Point the memory at a stored root and its current version, with the author and hashes of that version, and
  // mark it withdrawn when the record is
  const pointAt = async (id, root, { lineage, items }) => {
    const record = recordIn(items, root)
    const withdrawnAt = lineage.withdrawn?.createdAt ?? null
    await graph.setRecordPointers(id, pointersOf(root, lineage.head, record.author, recordIn(items, lineage.head).memory, withdrawnAt))
    if (lineage.withdrawn) await graph.markWithdrawn(root, lineage.withdrawn.createdAt)
    return { cid: root, record, reused: true }
  }

  // A stored root with the memory's snapshot is this memory's own earlier publish (a retry after the pointer write
  // failed) only when it is this author's, never patched or withdrawn, whole, and no other memory points at it.
  // Anything else gets a fresh record, so two memories never share a lineage one of them could change.
  const isUnclaimedRoot = async (loaded, author, id) => {
    if (!loaded) return false
    const { lineage, unavailable } = loaded
    if (lineage.author !== author || lineage.head !== lineage.root || lineage.withdrawn || unavailable.length) return false
    return !(await graph.rootInUse(lineage.root, id))
  }

  async function publish(id) {
    const author = requireAvailable()
    const memory = await graph.getMemory(id)
    if (!memory) throw new HttpError(404, 'Memory not found')
    refuseImported(memory)
    if (!isShared(memory)) throw new HttpError(400, 'Only shared memories can be published')
    const snapshot = snapshotOf(memory)
    const problem = snapshotProblem(snapshot)
    if (problem) throw new HttpError(400, `Memory cannot be published: ${problem}`)

    const existing = memory.record?.root
    if (existing && (await store.isOwn(existing))) return pointAt(id, existing, await loadWholeLineage(existing, 'published again'))
    // Another memory may use an earlier record of the same snapshot, so every one is a candidate. A candidate with a
    // missing file is not reused anyway, so none is fetched again from IPFS here: each costs only local reads
    for (const found of await store.findOwnRootsBySnapshot(snapshotHash(snapshot))) {
      const earlier = await readLineage(found, { refetch: false })
      if (await isUnclaimedRoot(earlier, author, id)) return pointAt(id, found, earlier)
    }

    const { cid, record } = await emit({ kind: 'publish', author, memory: snapshot })
    await graph.setRecordPointers(id, pointersOf(cid, cid, author, snapshot))
    return { cid, record, reused: false }
  }

  async function patch(id, { note } = {}) {
    const author = requireAvailable()
    const memory = await graph.getMemory(id)
    if (!memory) throw new HttpError(404, 'Memory not found')
    refuseImported(memory)
    const root = await ownRoot(memory.record?.root)
    if (!root) throw new HttpError(409, 'This memory has no published record')
    if (root.author !== author) throw new HttpError(409, OTHER_WALLET)
    if (!isShared(memory)) throw new HttpError(400, 'Only shared memories can be patched; its record remains public')
    const snapshot = snapshotOf(memory)
    const problem = snapshotProblem(snapshot)
    if (problem) throw new HttpError(400, `Memory cannot be patched: ${problem}`)
    const checkedNote = checkNote(note)

    const { lineage, items } = await loadWholeLineage(root.cid, 'changed')
    if (lineage.withdrawn) throw new HttpError(409, 'This record was withdrawn')
    const head = recordIn(items, lineage.head)
    if (contentHash(snapshot) === contentHash(head.memory)) {
      // The current version already says this; pointers left behind by a failed graph write are caught up
      if (memory.record.head === lineage.head && !memory.record.edited) throw new HttpError(409, 'Nothing has changed since publishing')
      await graph.setRecordPointers(id, pointersOf(root.cid, lineage.head, author, head.memory))
      return { cid: lineage.head, record: head, reused: true }
    }

    const { cid, record } = await emit({ kind: 'patch', author, root: root.cid, target: lineage.head, memory: snapshot, note: checkedNote })
    await graph.setRecordPointers(id, pointersOf(root.cid, cid, author, snapshot))
    return { cid, record, reused: false }
  }

  async function withdrawRoot(rootCid, { note } = {}) {
    const author = requireAvailable()
    const root = await ownRoot(rootCid)
    if (!root) throw new HttpError(404, 'Record not found')
    if (root.author !== author) throw new HttpError(409, OTHER_WALLET)
    const checkedNote = checkNote(note)

    const { lineage, items } = await loadLineage(root.cid)
    if (lineage.withdrawn) {
      // Marking again lets a retry after a failed graph write converge
      await graph.markWithdrawn(root.cid, lineage.withdrawn.createdAt)
      return { cid: lineage.withdrawn.cid, record: recordIn(items, lineage.withdrawn.cid), reused: true }
    }
    const { cid, record } = await emit({ kind: 'invalidate', author, root: root.cid, target: root.cid, note: checkedNote })
    await graph.markWithdrawn(root.cid, record.createdAt)
    return { cid, record, reused: false }
  }

  async function annotateRecord(targetCid, { note } = {}) {
    const author = requireAvailable()
    const target = await logEntry(targetCid)
    if (!target) throw new HttpError(404, 'Record not found')
    if (note === undefined || note === null) throw new HttpError(400, 'A note is required')
    // A note of only whitespace says nothing: it is refused like an empty one
    const checkedNote = checkNote(typeof note === 'string' && !note.trim() ? '' : note)
    const root = target.kind === 'publish' ? target.cid : target.root
    if (!root) throw new HttpError(409, ROOT_UNAVAILABLE)
    // A note on anything else (another note, a patch the lineage rejects) would be a permanent record that never counts
    const { lineage } = await loadLineage(root)
    const anchors = [lineage.root, ...lineage.versions.map((v) => v.cid), lineage.withdrawn?.cid]
    if (!anchors.includes(target.cid)) throw new HttpError(400, 'Only a record in a published history can be annotated')
    return emit({ kind: 'annotate', author, root, target: target.cid, note: checkedNote })
  }

  // Publish again: a memory whose own record was withdrawn gets a new root record of what it says now. The withdrawn
  // record and its history stay as they are; the memory's pointers move to the new root.
  async function republish(id) {
    const author = requireAvailable()
    const memory = await graph.getMemory(id)
    if (!memory) throw new HttpError(404, 'Memory not found')
    refuseImported(memory)
    const root = memory.record?.root
    if (!root) throw new HttpError(409, 'This memory has no published record: publish it instead')
    const withdrawn = Boolean(memory.record.withdrawnAt) || Boolean((await readLineage(root))?.lineage.withdrawn)
    if (!withdrawn) throw new HttpError(409, 'Only a memory whose record was withdrawn can be published again')
    if (!isShared(memory)) throw new HttpError(400, 'Only shared memories can be published')
    const snapshot = snapshotOf(memory)
    const problem = snapshotProblem(snapshot)
    if (problem) throw new HttpError(400, `Memory cannot be published: ${problem}`)
    // A retry after the pointer write failed finds the new root it already signed, as publishing does; never the
    // withdrawn root
    for (const found of await store.findOwnRootsBySnapshot(snapshotHash(snapshot))) {
      if (found === root) continue
      const earlier = await readLineage(found, { refetch: false })
      if (await isUnclaimedRoot(earlier, author, id)) return pointAt(id, found, earlier)
    }
    const { cid, record } = await emit({ kind: 'publish', author, memory: snapshot })
    await graph.setRecordPointers(id, pointersOf(cid, cid, author, snapshot))
    return { cid, record, reused: false }
  }

  // The memory that points at an own root: its id, null when there is none, undefined when the graph cannot say.
  // null for a CID that is not an own root (nothing to restore or patch from here).
  const ownRootMemory = async (rootCid) => {
    if (!(await ownRoot(rootCid))) return null
    return { memoryId: await graph.memoryOfRoot(rootCid).catch(() => undefined) }
  }

  // Of these own roots, the ones a memory points at (root -> memory id); null when the graph cannot say
  const ownRootMemories = (roots) => Promise.resolve().then(() => graph.memoriesOfRoots(roots)).catch(() => null)

  const refuseWithMemory = async (rootCid, hint = '') => {
    const id = await graph.memoryOfRoot(rootCid)
    if (id) throw new HttpError(409, `${HAS_MEMORY} (${id})${hint}`)
  }

  // Restore to graph: an own record whose memory is gone becomes a shared memory again, saying what the current
  // version says and pointing at it (marked withdrawn when the record is). No record is written. The memory's id
  // comes from the root, so a retry after a failed write finishes the same memory instead of making another.
  async function restoreRoot(rootCid) {
    const root = await ownRoot(rootCid)
    if (!root) throw new HttpError(404, 'Record not found')
    const { lineage, items } = await loadWholeLineage(root.cid, 'restored')
    await refuseWithMemory(root.cid)
    const head = recordIn(items, lineage.head)
    const id = restoredMemoryId(root.cid)
    const existing = await graph.getMemory(id)
    if (existing && !isEarlierRestore(existing, root.cid, head.memory)) {
      throw new HttpError(409, `A memory with the id ${id} already exists and is not an earlier restore of this record, so it is not changed`)
    }
    await graph.restoreMemory(id, head.memory)
    await graph.setRecordPointers(id, pointersOf(root.cid, lineage.head, root.author, head.memory, lineage.withdrawn?.createdAt ?? null))
    return { id, root: root.cid, head: lineage.head }
  }

  // A patch from the record alone, for an own record no memory points at: the current version with the given
  // fields (any of text, context, category, tags, importance) changed. Stage and timestamp stay the version's.
  async function patchRecordFields(rootCid, { fields, note } = {}) {
    const author = requireAvailable()
    const root = await ownRoot(rootCid)
    if (!root) throw new HttpError(404, 'Record not found')
    if (root.author !== author) throw new HttpError(409, OTHER_WALLET)
    if (fields === null || typeof fields !== 'object' || Array.isArray(fields)) throw new HttpError(400, 'memory must be an object')
    if (fields.tags !== undefined && !Array.isArray(fields.tags)) throw new HttpError(400, 'tags must be a list')
    const checkedNote = checkNote(note)
    const { lineage, items } = await loadWholeLineage(root.cid, 'changed')
    if (lineage.withdrawn) throw new HttpError(409, 'This record was withdrawn')
    await refuseWithMemory(root.cid, ': edit that memory and publish the patch from it')
    const current = recordIn(items, lineage.head).memory
    const pick = (key) => (fields[key] === undefined ? current[key] : fields[key])
    const snapshot = snapshotOf({
      content: { text: pick('text'), context: pick('context') },
      category: pick('category'),
      tags: pick('tags'),
      importance: pick('importance'),
      stage: current.stage,
      timestamp: current.timestamp
    })
    const problem = snapshotProblem(snapshot)
    if (problem) throw new HttpError(400, `Record cannot be patched: ${problem}`)
    if (contentHash(snapshot) === contentHash(current)) throw new HttpError(409, 'Nothing has changed from the current version')
    return emit({ kind: 'patch', author, root: root.cid, target: lineage.head, memory: snapshot, note: checkedNote })
  }

  // Every writer runs one at a time, so the author's prev chain and the reuse checks see each other's records
  let queue = Promise.resolve()
  const serial = (work) => {
    const run = queue.then(work)
    queue = run.catch(() => {})
    return run
  }
  const publishMemory = (id) => serial(() => publish(id))
  const patchMemory = (id, options) => serial(() => patch(id, options))
  const withdraw = (rootCid, options) => serial(() => withdrawRoot(rootCid, options))
  const annotate = (targetCid, options) => serial(() => annotateRecord(targetCid, options))
  const republishMemory = (id) => serial(() => republish(id))
  const restore = (rootCid) => serial(() => restoreRoot(rootCid))
  const patchRecord = (rootCid, options) => serial(() => patchRecordFields(rootCid, options))

  // A write that stopped between the IPFS add and the store write (the server was killed) leaves a record pin that
  // no stored record refers to. Unpins every such pin: of type record, from this server's own adds (never a pin of
  // any other source), added before `before` (this process's start, so no write still in progress is touched), whose
  // CID the store holds in no spelling and no origin, with no object file on disk in any spelling, and that no other
  // pin registry entry names (an unpin removes the block's pin, whoever asked for it). The store must have its log:
  // without one, or with no record at all while record pins exist, the index says nothing about what was published
  // (a lost or partly restored records directory, a fresh data directory), so nothing is unpinned. Each pin is
  // checked against the store again right before its unpin, and the IPFS service's unpin still refuses an own
  // record. Stops at the first unpin that fails (the node is likely down); the next start tries again.
  const sweepUnstoredPins = ({ before }) => serial(async () => {
    const none = { unpinned: [], failed: null }
    if (!features.isEnabled('ipfs')) return none
    const pins = await ipfs.listPins()
    const digestOf = (pin) => (typeof pin?.cid === 'string' ? cidDigest(pin.cid) : null)
    const recordPins = pins.filter((pin) => pin?.source === RECORD_PIN_SOURCE && pin.type === 'record' && digestOf(pin) !== null)
    if (!recordPins.length) return none
    const entries = await store.list()
    if (!(await store.hasLog()) || !entries.length) {
      console.log(`⚠️ Record pin sweep skipped: the record log is ${entries.length ? 'missing' : 'empty or missing'}, so no pin can be told apart from a published record`)
      return none
    }
    const kept = new Set([...entries.map((e) => cidDigest(e.cid)), ...(await store.objectDigests())])
    const otherPins = new Set(pins.filter((pin) => !recordPins.includes(pin)).map(digestOf))
    const orphans = recordPins.filter((pin) => {
      const digest = digestOf(pin)
      return !kept.has(digest) && !otherPins.has(digest) && Date.parse(pin.pinnedAt) < before.getTime()
    })
    const unpinned = []
    for (const { cid } of orphans) {
      if ((await store.has(cid)) || (await store.isOwnDigest(cidDigest(cid)))) continue
      const ok = await ipfs.removeRecord(cid).then(() => true, (err) => {
        console.error(`❌ Record pin ${cid} is not stored, and unpinning it failed: ${err.message}`)
        return false
      })
      if (!ok) return { unpinned, failed: cid }
      unpinned.push(cid)
    }
    if (unpinned.length) console.log(`🧹 Unpinned ${unpinned.length} record pin(s) no stored record refers to`)
    return { unpinned, failed: null }
  })

  async function history(rootCid) {
    const root = await logEntry(rootCid)
    if (root?.kind !== 'publish') {
      if (typeof rootCid === 'string' && (await store.wasDropped(rootCid))) throw new HttpError(404, ROOT_DROPPED)
      throw new HttpError(404, 'Record not found')
    }
    const { lineage, unavailable } = await loadLineage(root.cid)
    return {
      root: lineage.root,
      author: lineage.author,
      own: lineage.author === availability().author,
      head: lineage.head,
      withdrawn: lineage.withdrawn,
      versions: lineage.versions.map(entryOf),
      annotations: lineage.annotations.map(entryOf),
      rejected: lineage.rejected,
      unavailable: unavailable.map((e) => e.cid),
      dropped: unavailable.filter((e) => e.dropped).map((e) => e.cid)
    }
  }

  // Point a memory imported from a record at one accepted version of it (the one the owner approved): the author
  // is the root's, the hashes are that version's, and the withdrawal is the lineage's
  async function pointImported(id, { root, head }) {
    const loaded = await readLineage(root)
    if (!loaded) throw new HttpError(409, ROOT_UNAVAILABLE)
    const { lineage } = loaded
    const version = lineage.versions.find((v) => v.cid === head)
    if (!version) throw new HttpError(409, 'This version of the record is not available on this server')
    await graph.setRecordPointers(id, pointersOf(root, head, lineage.author, version.record.memory, lineage.withdrawn?.createdAt ?? null))
  }

  // Keep anyway: an imported memory whose record was withdrawn goes back into recall. The withdrawn mark stays.
  // Keeping a memory already kept answers its kept time and writes nothing.
  async function keepImported(id) {
    const memory = await graph.getMemory(id)
    if (!memory) throw new HttpError(404, 'Memory not found')
    if (!memory.record?.imported || !memory.record.withdrawnAt) {
      throw new HttpError(409, 'Only an imported memory whose record was withdrawn can be kept')
    }
    if (memory.record.keptAt) return { id, keptAt: memory.record.keptAt }
    const keptAt = now().toISOString()
    await graph.setKept(id, keptAt)
    return { id, keptAt }
  }

  const listOwn = () => store.list({ origin: 'own' })
  // Any spelling of an own record's CID (multibase, CID version, codec) names the same block; a non-CID is not own.
  // A record first imported by CID is own too once its author is a wallet on this server (imported or created later),
  // even before it is claimed; a mirrored one is own once claimed (claimOwnRecords).
  const isOwnRecord = async (token) => {
    const digest = cidDigest(token)
    if (digest === null) return false
    if (await store.isOwnDigest(digest)) return true
    const held = await store.entryByDigest(digest)
    return held?.origin === ORIGIN.CID_IMPORT && wallet.holds(held.author)
  }

  const ownHeads = () => store.ownHeads()
  // The canonical bytes of an own record, for a peer that cannot fetch them from IPFS; null for anything else
  const ownBytes = async (cid) => {
    if (!(await store.isOwn(cid))) return null
    // An own record that cannot be read is a data problem the owner should see; the peer still just gets "not found"
    const stored = await store.get(cid).catch((err) => {
      console.error(`❌ Own record ${cid} could not be read: ${err.code || err.name}`)
      return null
    })
    return stored?.bytes ?? null
  }

  return { availability, publishMemory, patchMemory, withdraw, annotate, history, listOwn, ownHeads, ownBytes, isOwnRecord, lineageOf: readLineage, pointImported, keepImported, sweepUnstoredPins, claimOwnRecords, republishMemory, restore, patchRecord, ownRootMemory, ownRootMemories }
}

// The graph writes and reads of records, on Neo4j (shared with the record importer)
const neo4jGraph = () => {
  const memoryService = require('../../memory-service')
  const { getNeo4jService } = require('../../neo4j-service')
  return {
    getMemory: memoryService.getMemory,
    setRecordPointers: async (id, { root, head, author, hash, contentHash, withdrawnAt }) => {
      await getNeo4jService().write(
        'MATCH (m:Memory {id: $id}) SET m.recordRoot = $root, m.recordHead = $head, m.recordAuthor = $author, m.recordHash = $hash, m.recordContentHash = $contentHash, m.recordWithdrawnAt = $withdrawnAt',
        { id, root, head, author, hash, contentHash, withdrawnAt }
      )
    },
    // Never clears a kept mark: Keep anyway outlasts a later withdrawal mark
    markWithdrawn: async (root, at) => {
      await getNeo4jService().write('MATCH (m:Memory {recordRoot: $root}) SET m.recordWithdrawnAt = $at', { root, at })
    },
    rootInUse: async (root, exceptId) => {
      const [row] = await getNeo4jService().read('MATCH (m:Memory {recordRoot: $root}) WHERE m.id <> $id RETURN count(m) AS n', { root, id: exceptId })
      return toNumber(row?.n, 0) > 0
    },
    // The memories imported from the record with this root: what a correction shows as their current fields, and
    // their withdrawn and kept marks
    memoriesByRoot: async (root) => {
      const rows = await getNeo4jService().read(
        'MATCH (m:Memory {recordRoot: $root}) WHERE m.source = $source RETURN m.id AS id, m.recordHead AS head, m.content AS text, m.context AS context, m.category AS category, m.tags AS tags, m.importance AS importance, m.recordWithdrawnAt AS withdrawnAt, m.recordKeptAt AS keptAt, m.scope AS scope ORDER BY m.id',
        { root, source: RECORD_SOURCE }
      )
      return rows.map((r) => ({
        id: r.id,
        head: r.head || root,
        text: r.text || '',
        context: r.context || '',
        category: r.category || null,
        tags: Array.isArray(r.tags) ? r.tags : [],
        importance: toNumber(r.importance),
        withdrawnAt: r.withdrawnAt || null,
        keptAt: r.keptAt || null,
        scope: r.scope || 'shared'
      }))
    },
    setKept: async (id, at) => {
      await getNeo4jService().write('MATCH (m:Memory {id: $id}) SET m.recordKeptAt = $at', { id, at })
    },
    // The id of a memory that points at this root, or null
    memoryOfRoot: async (root) => {
      const [row] = await getNeo4jService().read('MATCH (m:Memory {recordRoot: $root}) RETURN m.id AS id ORDER BY m.id LIMIT 1', { root })
      return row?.id ?? null
    },
    // Of these roots, the ones a memory points at: root -> memory id
    memoriesOfRoots: async (roots) => {
      const rows = await getNeo4jService().read('MATCH (m:Memory) WHERE m.recordRoot IN $roots RETURN m.recordRoot AS root, min(m.id) AS id', { roots })
      return new Map(rows.map((r) => [r.root, r.id]))
    },
    // The shared memory `id` saying what a record version's snapshot says: created, or, when a failed restore left
    // it behind (createMemory answers 409 for a taken id), kept. createMemory fills an empty tag list, a stage of
    // null and an importance of 0 with defaults, so the snapshot's fields are written again either way.
    restoreMemory: async (id, snapshot) => {
      const { text, context, category, tags, importance, stage, timestamp } = snapshot
      await memoryService.createMemory({
        id,
        content: { text, context, impact: '', significance: 'normal' },
        category,
        tags,
        importance,
        timestamp,
        scope: 'shared'
      }).catch((err) => {
        if (err?.status !== 409) throw err
      })
      await getNeo4jService().write(
        'MATCH (m:Memory {id: $id}) SET m.content = $text, m.context = $context, m.category = $category, m.tags = $tags, m.importance = $importance, m.stage = $stage',
        { id, text, context, category, tags, importance, stage }
      )
    }
  }
}

// Adds a record's bytes to the IPFS node as a CID v1 raw block and pins them; resolves the CID the node gave.
// Shared by the record service (own records) and the mirror (records a peer served on its route).
const ipfsAddRecord = async (bytes, cid) =>
  (await require('../../ipfs-service').pinBuffer(bytes, { name: `record-${cid}`, type: 'record', source: RECORD_PIN_SOURCE }, { cidV1Raw: true })).cid

let shared = null
function getRecordService() {
  if (shared) return shared
  const walletService = require('../../wallet/wallet-service')
  const { defaultSigningWallet } = require('../memory-signing-service')
  const { getFeatureRegistry } = require('../../feature-registry')
  const ipfsService = require('../../ipfs-service')

  shared = createRecordService({
    store: getRecordStore(),
    wallet: {
      author: defaultSigningWallet,
      // An address of any wallet on this server
      holds: (address) => walletService.getWalletGroups().some((group) => group.addresses.some((a) => a.publicKey === address)),
      sign: (author, message) => {
        const result = walletService.signMessage(author, message)
        if (!result.success) throw new HttpError(409, `The wallet could not sign the record: ${result.error}`)
        return result.signature
      }
    },
    ipfs: { addRecord: ipfsAddRecord, getBlock: ipfsService.getBlock, removeRecord: ipfsService.unpin, listPins: ipfsService.listPins },
    graph: neo4jGraph(),
    features: getFeatureRegistry()
  })
  return shared
}

// When this process started: a record pin added before it cannot belong to a write still in progress
const PROCESS_START = new Date(Date.now() - process.uptime() * 1000)
let startSweep = null
// The sweep of record pins no stored record refers to, once per process; it never rejects
const sweepUnstoredPinsOnce = () => (startSweep ||= getRecordService().sweepUnstoredPins({ before: PROCESS_START }).catch((err) => {
  console.error(`❌ Record pin sweep failed: ${err.message}`)
}))

module.exports = { createRecordService, getRecordService, sweepUnstoredPinsOnce, neo4jGraph, ipfsAddRecord, RECORD_UNPIN_REFUSAL }
