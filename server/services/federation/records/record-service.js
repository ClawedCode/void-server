// Record service: publishes a shared memory as an immutable signed record. Every outside dependency
// (wallet, IPFS, graph, feature registry) is injected; getRecordService() wires the real ones lazily.
const { HttpError } = require('../../../lib/http-error')
const { isShared } = require('../../memory-scope')
const { buildRecord, snapshotOf, snapshotHash, snapshotProblem, cidDigest } = require('./record-format')
const { getRecordStore } = require('./record-store')

// What every unpin path answers for an own record (ipfs-service's unpin and Pinata unpin, unpinMemory, the routes)
const RECORD_UNPIN_REFUSAL = 'This CID is a published record and cannot be unpinned. Published records are permanent.'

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

  // Point the memory at a stored record, with the author and snapshot hash of that record (not of the memory now)
  const reuse = async (id, cid) => {
    const { record } = await store.get(cid)
    await graph.setRecordPointers(id, { root: cid, head: cid, author: record.author, hash: snapshotHash(record.memory) })
    return { cid, record, reused: true }
  }

  async function publish(id) {
    const { available, reason, author } = availability()
    if (!available) throw new HttpError(409, reason)

    const memory = await graph.getMemory(id)
    if (!memory) throw new HttpError(404, 'Memory not found')
    if (!isShared(memory)) throw new HttpError(400, 'Only shared memories can be published')
    const snapshot = snapshotOf(memory)
    const problem = snapshotProblem(snapshot)
    if (problem) throw new HttpError(400, `Memory cannot be published: ${problem}`)
    const hash = snapshotHash(snapshot)

    const existing = memory.record?.root
    if (existing && (await store.isOwn(existing))) return reuse(id, existing)
    // A stored record signed by another wallet is not this author's: publish a new one instead
    const found = await store.findOwnRootBySnapshot(hash)
    if (found && (await store.get(found)).record.author === author) return reuse(id, found)

    const { record, bytes, cid } = buildRecord(
      { kind: 'publish', author, createdAt: now().toISOString(), prev: await store.headOf(author), root: null, target: null, memory: snapshot, note: null },
      (message) => wallet.sign(author, message)
    )

    const reported = await ipfs.addRecord(bytes, cid).catch((e) => {
      throw new HttpError(502, `IPFS did not accept the record: ${e.message}`)
    })
    if (reported !== cid) throw new HttpError(502, `IPFS returned a different CID (${reported}) than the record's (${cid})`)

    await store.add({ cid, bytes, record, origin: 'own' })
    await graph.setRecordPointers(id, { root: cid, head: cid, author, hash })
    return { cid, record, reused: false }
  }

  let queue = Promise.resolve()
  const publishMemory = (id) => {
    const run = queue.then(() => publish(id))
    queue = run.catch(() => {})
    return run
  }

  const listOwn = () => store.list({ origin: 'own' })
  // Any spelling of an own record's CID (multibase, CID version, codec) names the same block; a non-CID is not own
  const isOwnRecord = async (token) => {
    const digest = cidDigest(token)
    return digest !== null && store.isOwnDigest(digest)
  }

  return { availability, publishMemory, listOwn, isOwnRecord }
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
      setRecordPointers: async (id, { root, head, author, hash }) => {
        await getNeo4jService().write(
          'MATCH (m:Memory {id: $id}) SET m.recordRoot = $root, m.recordHead = $head, m.recordAuthor = $author, m.recordHash = $hash',
          { id, root, head, author, hash }
        )
      }
    },
    features: getFeatureRegistry()
  })
  return shared
}

module.exports = { createRecordService, getRecordService, RECORD_UNPIN_REFUSAL }
