// Imports a published record by its CID: fetches the block and the records it depends on (its root and target)
// from IPFS, verifies each, checks they belong together, and only then pins and stores them, dependencies first.
const { HttpError } = require('../../../lib/http-error')
const { verifyRecord, isRecordCid } = require('./record-format')
const { ORIGIN } = require('./record-store')

const DEFAULT_MAX_RECORDS = 50

const createRecordImporter = ({ store, ipfs, maxRecords = DEFAULT_MAX_RECORDS }) => {
  // One record: from the store when held, else fetched and verified. Nothing is written here.
  const load = async (cid) => {
    const held = await store.get(cid)
    if (held) return { cid, record: held.record, bytes: held.bytes, held: true }
    const bytes = await ipfs.getBlock(cid).catch((err) => {
      if (err?.code === 'TOO_LARGE') throw new HttpError(400, `Not a valid record: ${cid}`)
      throw new HttpError(502, `Could not fetch ${cid} from IPFS`)
    })
    const verified = verifyRecord(bytes, cid)
    if (!verified.ok) throw new HttpError(400, `Not a valid record: ${cid}`)
    return { cid, record: verified.record, bytes, held: false }
  }

  const rootOf = (entry) => entry.record.root ?? entry.cid

  // Every record the import needs, keyed by CID in dependency-first order (a post-order walk of root and target)
  const collect = async (start) => {
    const entries = new Map()
    const walk = async (cid) => {
      if (entries.has(cid)) return
      if (entries.size >= maxRecords) throw new HttpError(400, 'This record depends on too many others')
      const entry = await load(cid)
      entries.set(cid, null) // reserved: counts toward the limit and stops a cycle
      for (const dep of new Set([entry.record.root, entry.record.target])) {
        if (dep) await walk(dep)
      }
      entries.delete(cid)
      entries.set(cid, entry)
    }
    await walk(start)
    return entries
  }

  const assertConsistent = (entries) => {
    for (const entry of entries.values()) {
      const { root, target } = entry.record
      if (!root) continue
      if (entries.get(root).record.kind !== 'publish') throw new HttpError(400, `Record root is not a publish record: ${entry.cid}`)
      if (rootOf(entries.get(target)) !== root) throw new HttpError(400, `Record target belongs to a different root: ${entry.cid}`)
    }
  }

  const fetchWithDependencies = async (cid) => {
    if (!isRecordCid(cid)) throw new HttpError(400, 'Not a record CID')
    const entries = await collect(cid)
    assertConsistent(entries)

    const fresh = [...entries.values()].filter((e) => !e.held)
    for (const entry of fresh) {
      await ipfs.pinCid(entry.cid, { name: entry.cid, size: entry.bytes.length }).catch(() => {
        throw new HttpError(502, `Could not pin ${entry.cid}`)
      })
    }
    for (const entry of fresh) await store.add({ cid: entry.cid, bytes: entry.bytes, origin: ORIGIN.CID_IMPORT })

    const target = entries.get(cid)
    console.log(`📥 Imported record ${cid}: ${fresh.length} new of ${entries.size}`)
    return { cid, record: target.record, root: rootOf(target), added: fresh.map((e) => e.cid) }
  }

  return { fetchWithDependencies }
}

module.exports = { createRecordImporter }
