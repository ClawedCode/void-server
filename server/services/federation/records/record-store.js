// Append-only store for published records: one immutable object file per CID plus a JSON-lines log.
// Nothing here removes or rewrites a record; the log is the index rebuilt on load.
const fs = require('fs')
const path = require('path')
const { writeFileAtomic } = require('../../../lib/atomic-json')
const { dataPath } = require('../../../utils/data-dir')
const { verifyRecord, snapshotHash, cidDigest } = require('./record-format')

const ORIGIN = Object.freeze({ OWN: 'own', CID_IMPORT: 'cid-import' })
const OWN = ORIGIN.OWN
const SERVER_ID = /^[A-Za-z0-9_.:-]{1,200}$/
const PEER_ORIGIN = /^peer:[A-Za-z0-9_.:-]{1,200}$/

// The origin of a record received from the server with this id
const peerOrigin = (serverId) => {
  if (typeof serverId !== 'string' || !SERVER_ID.test(serverId)) throw new Error('Server id is not valid for a record origin')
  return `peer:${serverId}`
}
const validOrigin = (origin) => typeof origin === 'string' && (origin === ORIGIN.OWN || origin === ORIGIN.CID_IMPORT || PEER_ORIGIN.test(origin))

const createRecordStore = ({ dir = dataPath('federation', 'records'), now = () => new Date() } = {}) => {
  const objectsDir = path.join(dir, 'objects')
  const logFile = path.join(dir, 'log.jsonl')
  const objectFile = (cid) => path.join(objectsDir, `${cid}.json`)

  const entries = new Map() // cid -> { cid, kind, author, root, target, origin, at }, loaded in time order, then in add order
  const headByAuthor = new Map()
  const ownDigests = new Set() // SHA-256 hex of every own record: any spelling of its CID names the same block
  const ownRootByHash = new Map() // snapshot hash -> CID of an own publish record, filled on first use
  const hashed = new Set() // own publish CIDs whose object was read and verified into ownRootByHash
  let rootsScanned = false // the first findOwnRootBySnapshot pass has run; add keeps the map current from then on
  let loading = null
  let needsNewline = false // the log ended in a half-written line
  let queue = Promise.resolve()

  const index = (entry) => {
    entries.set(entry.cid, entry)
    headByAuthor.set(entry.author, entry.cid)
    const digest = entry.origin === OWN ? cidDigest(entry.cid) : null
    if (digest) ownDigests.add(digest)
  }

  const readLog = async () => {
    const text = await fs.promises.readFile(logFile, 'utf8').catch((err) => {
      if (err.code === 'ENOENT') return ''
      throw err
    })
    needsNewline = text !== '' && !text.endsWith('\n')
    const loaded = new Map()
    for (const line of text.split('\n')) {
      const entry = line ? safeParse(line) : null
      if (entry && typeof entry.cid === 'string' && typeof entry.author === 'string' && !loaded.has(entry.cid)) {
        loaded.set(entry.cid, { cid: entry.cid, kind: entry.kind, author: entry.author, root: entry.root ?? null, target: entry.target ?? null, origin: entry.origin, at: entry.at })
      }
    }
    // A restore merge can leave older lines after newer ones: index in time order (stable sort, so ties keep file order)
    for (const entry of [...loaded.values()].sort((a, b) => byTime(a.at, b.at))) index(entry)
  }

  const load = () => {
    loading ||= (async () => {
      await fs.promises.mkdir(objectsDir, { recursive: true, mode: 0o700 })
      await readLog()
    })().catch((err) => {
      loading = null
      throw err
    })
    return loading
  }

  const appendLog = async (entry) => {
    const prefix = needsNewline ? '\n' : ''
    needsNewline = true // a failed append may leave a fragment: the next line starts on a new one
    await fs.promises.appendFile(logFile, `${prefix}${JSON.stringify({
      at: entry.at,
      event: entry.origin === OWN ? 'created' : 'received',
      cid: entry.cid,
      kind: entry.kind,
      author: entry.author,
      root: entry.root,
      target: entry.target,
      origin: entry.origin
    })}\n`, { mode: 0o600 })
    needsNewline = false
    index(entry)
  }

  const rememberOwnRoot = (cid, memory) => {
    hashed.add(cid)
    const hash = snapshotHash(memory)
    if (!ownRootByHash.has(hash)) ownRootByHash.set(hash, cid)
  }

  // An object file is written only where there is none: for a new record, or to put back the missing file of a
  // logged one (its bytes verify to its CID, so they are the same record; the log entry and its origin stay as
  // they are). A file with other bytes is never overwritten.
  const addNow = async ({ cid, bytes, origin }) => {
    if (!validOrigin(origin)) throw new Error('Record origin is not valid')
    const verified = verifyRecord(bytes, cid)
    if (!verified.ok) throw new Error(`Record ${cid} does not verify: ${verified.error}`)
    const { record } = verified
    const existing = await fs.promises.readFile(objectFile(cid)).catch((err) => {
      if (err.code === 'ENOENT') return null
      throw err
    })
    if (existing && !existing.equals(bytes)) {
      throw Object.assign(new Error(`Record object ${cid} already exists with different content`), { code: 'RECORD_OBJECT_CONFLICT' })
    }
    if (!existing) await writeFileAtomic(objectFile(cid), bytes, { mode: 0o600 })
    if (entries.has(cid)) return existing ? { added: false } : { added: false, restored: true }
    await appendLog({ cid, kind: record.kind, author: record.author, root: record.root ?? null, target: record.target ?? null, origin, at: now().toISOString() })
    if (rootsScanned && origin === OWN && record.kind === 'publish') rememberOwnRoot(cid, record.memory)
    return { added: true }
  }

  const add = async (input) => {
    await load()
    const run = queue.then(() => addNow(input))
    queue = run.catch(() => {})
    return run
  }

  const get = async (cid) => {
    await load()
    const entry = entries.get(cid)
    if (!entry) return null
    const bytes = await fs.promises.readFile(objectFile(cid))
    return { record: JSON.parse(bytes.toString('utf8')), bytes, origin: entry.origin }
  }

  const has = async (cid) => {
    await load()
    return entries.has(cid)
  }

  const isOwn = async (cid) => {
    await load()
    return entries.get(cid)?.origin === OWN
  }

  const isOwnDigest = async (hexDigest) => {
    await load()
    return ownDigests.has(hexDigest)
  }

  const list = async ({ origin, author, root } = {}) => {
    await load()
    return [...entries.values()]
      .filter((e) => (origin === undefined || e.origin === origin) && (author === undefined || e.author === author) && (root === undefined || e.root === root || e.cid === root))
      .map((e) => ({ ...e }))
  }

  const headOf = async (author) => {
    await load()
    return headByAuthor.get(author) ?? null
  }

  // Each own publish object is read once; one that is missing or does not verify is skipped and tried again on the
  // next call, so one damaged file cannot stop every publish
  const findOwnRootBySnapshot = async (hash) => {
    await load()
    for (const entry of entries.values()) {
      if (entry.origin !== OWN || entry.kind !== 'publish' || hashed.has(entry.cid)) continue
      const bytes = await fs.promises.readFile(objectFile(entry.cid)).catch(() => null)
      const verified = bytes ? verifyRecord(bytes, entry.cid) : null
      if (verified?.ok) rememberOwnRoot(entry.cid, verified.record.memory)
    }
    rootsScanned = true
    return ownRootByHash.get(hash) ?? null
  }

  return { load, add, get, has, isOwn, isOwnDigest, list, headOf, findOwnRootBySnapshot }
}

// ISO timestamps compare as strings; a line without one sorts first
const byTime = (a, b) => {
  const x = typeof a === 'string' ? a : ''
  const y = typeof b === 'string' ? b : ''
  return x < y ? -1 : x > y ? 1 : 0
}

const safeParse = (line) => {
  try {
    return JSON.parse(line)
  } catch {
    return null
  }
}

let shared = null
const getRecordStore = () => (shared ||= createRecordStore())

module.exports = { createRecordStore, getRecordStore, ORIGIN, peerOrigin }
