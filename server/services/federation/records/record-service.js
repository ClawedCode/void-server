// Record service: publishes a shared memory as an immutable signed record, then patches, annotates and withdraws
// it with further records and reads its history. Every outside dependency (wallet, IPFS, graph, feature registry)
// is injected; getRecordService() wires the real ones lazily.
const { HttpError } = require('../../../lib/http-error')
const { isShared } = require('../../memory-scope')
const { buildRecord, verifyRecord, snapshotOf, snapshotHash, contentHash, snapshotProblem, noteProblem, cidDigest } = require('./record-format')
const { resolveLineage } = require('./record-lineage')
const { getRecordStore } = require('./record-store')

// What every unpin path answers for an own record (ipfs-service's unpin and Pinata unpin, unpinMemory, the routes)
const RECORD_UNPIN_REFUSAL = 'This CID is a published record and cannot be unpinned. Published records are permanent.'
const OTHER_WALLET = 'This record was published by another wallet'

// The record pointers a memory carries for the version of its record whose snapshot is `snapshot`
const pointersOf = (root, head, author, snapshot) => ({ root, head, author, hash: snapshotHash(snapshot), contentHash: contentHash(snapshot) })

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
  const ownRoot = async (cid) => {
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

  // The lineage of a held root from the records the log lists for it; those that cannot be read are `unavailable`
  const loadLineage = async (root) => {
    const items = []
    const unavailable = []
    for (const { cid } of await store.list({ root })) {
      const record = await readVerified(cid)
      if (record) items.push({ cid, record })
      else unavailable.push(cid)
    }
    const rootRecord = items.find((i) => i.cid === root)?.record
    if (rootRecord?.kind !== 'publish') throw new HttpError(409, 'The root record is not available on this server')
    const lineage = resolveLineage(root, items, await chainLookup(items, rootRecord.author))
    return { lineage, items, unavailable }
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
    if (reported !== cid) throw new HttpError(502, `IPFS returned a different CID (${reported}) than the record's (${cid})`)
    await store.add({ cid, bytes, record, origin: 'own' })
    return { cid, record }
  }

  // Point the memory at a stored root and its current version, with the author and hashes of that version
  const reuse = async (id, root) => {
    const { lineage, items } = await loadLineage(root)
    const record = items.find((i) => i.cid === root).record
    const head = items.find((i) => i.cid === lineage.head).record
    await graph.setRecordPointers(id, pointersOf(root, lineage.head, record.author, head.memory))
    return { cid: root, record, reused: true }
  }

  async function publish(id) {
    const author = requireAvailable()
    const memory = await graph.getMemory(id)
    if (!memory) throw new HttpError(404, 'Memory not found')
    if (!isShared(memory)) throw new HttpError(400, 'Only shared memories can be published')
    const snapshot = snapshotOf(memory)
    const problem = snapshotProblem(snapshot)
    if (problem) throw new HttpError(400, `Memory cannot be published: ${problem}`)

    const existing = memory.record?.root
    if (existing && (await store.isOwn(existing))) return reuse(id, existing)
    // A stored record signed by another wallet is not this author's: publish a new one instead
    const found = await store.findOwnRootBySnapshot(snapshotHash(snapshot))
    if (found && (await store.get(found)).record.author === author) return reuse(id, found)

    const { cid, record } = await emit({ kind: 'publish', author, memory: snapshot })
    await graph.setRecordPointers(id, pointersOf(cid, cid, author, snapshot))
    return { cid, record, reused: false }
  }

  async function patch(id, { note } = {}) {
    const author = requireAvailable()
    const memory = await graph.getMemory(id)
    if (!memory) throw new HttpError(404, 'Memory not found')
    const root = await ownRoot(memory.record?.root)
    if (!root) throw new HttpError(409, 'This memory has no published record')
    if (root.author !== author) throw new HttpError(409, OTHER_WALLET)
    if (!isShared(memory)) throw new HttpError(400, 'Only shared memories can be patched; its record remains public')
    const snapshot = snapshotOf(memory)
    const problem = snapshotProblem(snapshot)
    if (problem) throw new HttpError(400, `Memory cannot be patched: ${problem}`)
    const checkedNote = checkNote(note)

    const { lineage, items } = await loadLineage(root.cid)
    if (lineage.withdrawn) throw new HttpError(409, 'This record was withdrawn')
    const head = items.find((i) => i.cid === lineage.head).record
    if (contentHash(snapshot) === contentHash(head.memory)) throw new HttpError(409, 'Nothing has changed since publishing')

    const { cid, record } = await emit({ kind: 'patch', author, root: root.cid, target: lineage.head, memory: snapshot, note: checkedNote })
    await graph.setRecordPointers(id, pointersOf(root.cid, cid, author, snapshot))
    return { cid, record }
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
      return { cid: lineage.withdrawn.cid, record: items.find((i) => i.cid === lineage.withdrawn.cid).record, reused: true }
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
    const checkedNote = checkNote(note)
    const root = target.kind === 'publish' ? target.cid : target.root
    return emit({ kind: 'annotate', author, root, target: target.cid, note: checkedNote })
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

  async function history(rootCid) {
    const root = await logEntry(rootCid)
    if (root?.kind !== 'publish') throw new HttpError(404, 'Record not found')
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
      unavailable
    }
  }

  const listOwn = () => store.list({ origin: 'own' })
  // Any spelling of an own record's CID (multibase, CID version, codec) names the same block; a non-CID is not own
  const isOwnRecord = async (token) => {
    const digest = cidDigest(token)
    return digest !== null && store.isOwnDigest(digest)
  }

  return { availability, publishMemory, patchMemory, withdraw, annotate, history, listOwn, isOwnRecord }
}

let shared = null
function getRecordService() {
  if (shared) return shared
  const walletService = require('../../wallet/wallet-service')
  const { defaultSigningWallet } = require('../memory-signing-service')
  const ipfsService = require('../../ipfs-service')
  const memoryService = require('../../memory-service')
  const { getNeo4jService } = require('../../neo4j-service')
  const { getFeatureRegistry } = require('../../feature-registry')

  shared = createRecordService({
    store: getRecordStore(),
    wallet: {
      author: defaultSigningWallet,
      sign: (author, message) => {
        const result = walletService.signMessage(author, message)
        if (!result.success) throw new HttpError(409, `The wallet could not sign the record: ${result.error}`)
        return result.signature
      }
    },
    ipfs: {
      addRecord: async (bytes, cid) =>
        (await ipfsService.pinBuffer(bytes, { name: `record-${cid}`, type: 'record', source: 'void-record' }, { cidV1Raw: true })).cid
    },
    graph: {
      getMemory: memoryService.getMemory,
      setRecordPointers: async (id, { root, head, author, hash, contentHash }) => {
        await getNeo4jService().write(
          'MATCH (m:Memory {id: $id}) SET m.recordRoot = $root, m.recordHead = $head, m.recordAuthor = $author, m.recordHash = $hash, m.recordContentHash = $contentHash',
          { id, root, head, author, hash, contentHash }
        )
      },
      markWithdrawn: async (root, at) => {
        await getNeo4jService().write('MATCH (m:Memory {recordRoot: $root}) SET m.recordWithdrawnAt = $at', { root, at })
      }
    },
    features: getFeatureRegistry()
  })
  return shared
}

module.exports = { createRecordService, getRecordService, RECORD_UNPIN_REFUSAL }
