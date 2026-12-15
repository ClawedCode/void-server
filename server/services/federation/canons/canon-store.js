// Append-only store of canon documents: one immutable object file per CID plus a JSON-lines log, like the record
// store. Nothing is rewritten: canon documents are small public statements, and a canon's history is the documents
// themselves. The one exception is a proposal no version accepted, dropped when a canon holds more than its cap
// (the log gains a `dropped` line and the object file goes). The log is the index, rebuilt on load.
const fs = require('fs')
const path = require('path')
const { writeFileAtomic, withLock } = require('../../../lib/atomic-json')
const { dataPath } = require('../../../utils/data-dir')
const { verifyCanonDoc, canonOf } = require('./canon-format')

// own: signed here; received: from a peer or IPFS; requested: one the owner asked for by CID (imported or followed)
const ORIGINS = new Set(['own', 'received', 'requested'])

const safeParse = (line) => {
  try {
    return JSON.parse(line)
  } catch {
    return null
  }
}

const createCanonStore = ({ dir = dataPath('federation', 'canons'), now = () => new Date() } = {}) => {
  const objectsDir = path.join(dir, 'objects')
  const logFile = path.join(dir, 'log.jsonl')
  const objectFile = (cid) => path.join(objectsDir, `${cid}.json`)
  const lock = `canons:${dir}`
  const entries = new Map() // cid -> { cid, kind, canon, author, origin, at }
  let loading = null

  const load = () => {
    loading ||= (async () => {
      await fs.promises.mkdir(objectsDir, { recursive: true, mode: 0o700 })
      const text = await fs.promises.readFile(logFile, 'utf8').catch((err) => {
        if (err.code === 'ENOENT') return ''
        throw err
      })
      for (const line of text.split('\n')) {
        const entry = line ? safeParse(line) : null
        if (!entry || typeof entry.cid !== 'string' || typeof entry.canon !== 'string') continue
        if (entry.event === 'dropped') entries.delete(entry.cid)
        else if (!entries.has(entry.cid)) entries.set(entry.cid, entry)
      }
    })().catch((err) => {
      loading = null
      throw err
    })
    return loading
  }

  // Read the log again, after a snapshot restore changed the files
  const reload = () => withLock(lock, () => {
    loading = null
    entries.clear()
    return load()
  })

  // Verifies the bytes against the CID, writes the object once and logs it. A CID already held is left as it is.
  const add = async ({ cid, bytes, origin }) => {
    if (!ORIGINS.has(origin)) throw new Error('Canon document origin is not valid')
    const verified = verifyCanonDoc(bytes, cid)
    if (!verified.ok) throw new Error(`Canon document ${cid} does not verify: ${verified.error}`)
    await load()
    return withLock(lock, async () => {
      if (entries.has(cid)) return { added: false }
      const { doc } = verified
      await writeFileAtomic(objectFile(cid), bytes, { mode: 0o600 })
      const entry = { at: now().toISOString(), cid, kind: doc.kind, canon: canonOf(doc, cid), author: doc.author, origin, seq: doc.seq, prev: doc.prev, target: doc.target, stewards: doc.stewards, threshold: doc.threshold }
      await fs.promises.appendFile(logFile, `${JSON.stringify(entry)}\n`, { mode: 0o600 })
      entries.set(cid, entry)
      return { added: true }
    })
  }

  // Drops a held document: a dropped line in the log, then the object file goes. Resolves whether it was held.
  const drop = async (cid) => {
    await load()
    return withLock(lock, async () => {
      const entry = entries.get(cid)
      if (!entry) return false
      const line = { at: now().toISOString(), event: 'dropped', cid, kind: entry.kind, canon: entry.canon, author: entry.author, origin: entry.origin }
      await fs.promises.appendFile(logFile, `${JSON.stringify(line)}\n`, { mode: 0o600 })
      entries.delete(cid)
      await fs.promises.rm(objectFile(cid), { force: true })
      return true
    })
  }

  // The verified document and bytes of a held CID, or null (not held, or its file is missing or damaged)
  const get = async (cid) => {
    await load()
    if (!entries.has(cid)) return null
    const bytes = await fs.promises.readFile(objectFile(cid)).catch(() => null)
    const verified = bytes ? verifyCanonDoc(bytes, cid) : null
    return verified?.ok ? { doc: verified.doc, bytes, origin: entries.get(cid).origin } : null
  }

  const has = async (cid) => {
    await load()
    return entries.has(cid)
  }

  const list = async ({ canon } = {}) => {
    await load()
    return [...entries.values()].filter((e) => canon === undefined || e.canon === canon).map((e) => ({ ...e }))
  }

  // Every held document of a canon that reads and verifies: [{ cid, doc }]
  const docsOf = async (canon) => {
    const docs = []
    for (const { cid } of await list({ canon })) {
      const held = await get(cid)
      if (held) docs.push({ cid, doc: held.doc })
    }
    return docs
  }

  // The canons held here (each one's genesis is held)
  const canons = async () => {
    await load()
    return [...new Set([...entries.values()].filter((e) => e.cid === e.canon).map((e) => e.canon))]
  }

  return { load, reload, add, drop, get, has, list, docsOf, canons }
}

let shared = null
const getCanonStore = () => (shared ||= createCanonStore())

module.exports = { createCanonStore, getCanonStore }
