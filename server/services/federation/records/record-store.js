// Append-only store for published records: one immutable object file per CID plus a JSON-lines log.
// Records are never rewritten; only a mirrored (peer) record can be dropped, which is logged and its object removed.
// A held record that arrived another way (imported by CID, mirrored) can be claimed as own once its author is a
// wallet on this server: a `claimed` line changes its origin to own, nothing else. The log is the index rebuilt on
// load.
const fs = require('fs')
const path = require('path')
const { writeFileAtomic } = require('../../../lib/atomic-json')
const { dataPath } = require('../../../utils/data-dir')
const { verifyRecord, snapshotHash, cidDigest } = require('./record-format')

const ORIGIN = Object.freeze({ OWN: 'own', CID_IMPORT: 'cid-import' })
const OWN = ORIGIN.OWN
const SERVER_ID = /^[A-Za-z0-9_.:-]{1,200}$/
const PEER_ORIGIN = /^peer:[A-Za-z0-9_.:-]{1,200}$/

// The lock every path that pins records and then stores them takes (import by CID, the mirror), so a failed import
// that takes its pins back never unpins a record another path has just stored
const PIN_AND_STORE_LOCK = 'records:pin-and-store'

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
  const headByAuthor = new Map() // author -> the cid that arrived last
  const dropped = new Map() // cid -> { cid, kind, author, root, target } for cids whose latest log event is `dropped`
  const sizes = new Map() // cid -> object file bytes, statted once, kept current by add and drop
  const ownDigests = new Set() // SHA-256 hex of every own record: any spelling of its CID names the same block
  const cidByDigest = new Map() // SHA-256 hex -> cid of every held record
  const ownRootsByHash = new Map() // snapshot hash -> CIDs of the own publish records with it, filled on first use
  const hashed = new Set() // own publish CIDs whose object was read and verified into ownRootsByHash
  const links = new Map() // cid -> { prev, createdAt } read from its object (a CID's bytes never change)
  let rootsScanned = false // the first findOwnRootsBySnapshot pass has run; add keeps the map current from then on
  let loading = null
  let needsNewline = false // the log ended in a half-written line
  let queue = Promise.resolve()

  const index = (entry) => {
    entries.set(entry.cid, entry)
    dropped.delete(entry.cid)
    headByAuthor.set(entry.author, entry.cid)
    const digest = cidDigest(entry.cid)
    if (!digest) return
    cidByDigest.set(digest, entry.cid)
    if (entry.origin === OWN) ownDigests.add(digest)
  }

  // Forget everything read from disk, so the next load reads it all again
  const clear = () => {
    for (const held of [entries, headByAuthor, dropped, sizes, ownDigests, cidByDigest, ownRootsByHash, hashed, links]) held.clear()
    rootsScanned = false
  }

  const readLog = async () => {
    const text = await fs.promises.readFile(logFile, 'utf8').catch((err) => {
      if (err.code === 'ENOENT') return ''
      throw err
    })
    needsNewline = text !== '' && !text.endsWith('\n')
    const lines = []
    for (const line of text.split('\n')) {
      const entry = line ? safeParse(line) : null
      if (entry && typeof entry.cid === 'string' && typeof entry.author === 'string') lines.push(entry)
    }
    // A restore merge can leave older lines after newer ones: apply events in time order (stable sort, so ties keep
    // file order). The last event per cid decides whether it is held or dropped; the first held line gives the entry.
    const loaded = new Map()
    const gone = new Map()
    for (const entry of lines.sort((a, b) => byTime(a.at, b.at))) {
      if (entry.event === 'claimed') {
        if (loaded.has(entry.cid)) loaded.get(entry.cid).origin = OWN
      } else if (entry.event === 'dropped') {
        loaded.delete(entry.cid)
        gone.set(entry.cid, droppedOf(entry))
      } else if (!loaded.has(entry.cid)) {
        gone.delete(entry.cid)
        loaded.set(entry.cid, { cid: entry.cid, kind: entry.kind, author: entry.author, root: entry.root ?? null, target: entry.target ?? null, origin: entry.origin, at: entry.at })
      }
    }
    clear() // from here on synchronous, so no reader sees a half-built index
    for (const entry of loaded.values()) index(entry)
    for (const [cid, entry] of gone) dropped.set(cid, entry)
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

  // Read the log again, after something else (a snapshot restore) changed the files: queued behind any add or drop
  const reload = () => {
    const run = queue.then(() => {
      loading = null
      return load()
    })
    queue = run.catch(() => {})
    return run
  }

  const writeLine = async (entry, event) => {
    const prefix = needsNewline ? '\n' : ''
    needsNewline = true // a failed append may leave a fragment: the next line starts on a new one
    await fs.promises.appendFile(logFile, `${prefix}${JSON.stringify({
      at: entry.at,
      event,
      cid: entry.cid,
      kind: entry.kind,
      author: entry.author,
      root: entry.root,
      target: entry.target,
      origin: entry.origin
    })}\n`, { mode: 0o600 })
    needsNewline = false
  }
  const appendLog = async (entry, event = entry.origin === OWN ? 'created' : 'received') => {
    await writeLine(entry, event)
    index(entry)
  }

  const rememberOwnRoot = (cid, memory) => {
    hashed.add(cid)
    const hash = snapshotHash(memory)
    if (!ownRootsByHash.has(hash)) ownRootsByHash.set(hash, [])
    ownRootsByHash.get(hash).push(cid)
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
    if (!existing) {
      await writeFileAtomic(objectFile(cid), bytes, { mode: 0o600 })
      sizes.set(cid, bytes.length) // a restored file replaces a cached 0
    }
    if (entries.has(cid)) return existing ? { added: false } : { added: false, restored: true }
    // A file this call wrote for a record the log never listed is removed again when the append fails, so no object
    // file is left that no log line names; a file that was already there stays
    await appendLog({ cid, kind: record.kind, author: record.author, root: record.root ?? null, target: record.target ?? null, origin, at: now().toISOString() }).catch(async (err) => {
      if (!existing) {
        await fs.promises.rm(objectFile(cid), { force: true })
        sizes.delete(cid)
      }
      throw err
    })
    sizes.set(cid, bytes.length)
    links.set(cid, linkOf(record))
    if (rootsScanned && origin === OWN && record.kind === 'publish') rememberOwnRoot(cid, record.memory)
    return { added: true }
  }

  const add = async (input) => {
    await load()
    const run = queue.then(() => addNow(input))
    queue = run.catch(() => {})
    return run
  }

  const dropNow = async (cid) => {
    const entry = entries.get(cid)
    if (!entry) throw Object.assign(new Error(`Record ${cid} is not held`), { code: 'RECORD_NOT_HELD' })
    if (!PEER_ORIGIN.test(entry.origin)) throw Object.assign(new Error(`Record ${cid} is not a mirrored record and cannot be dropped`), { code: 'RECORD_NOT_DROPPABLE' })
    const bytes = await sizeOf(cid)
    await fs.promises.rm(objectFile(cid), { force: true })
    await appendLog({ ...entry, at: now().toISOString() }, 'dropped')
    entries.delete(cid)
    dropped.set(cid, droppedOf(entry))
    sizes.delete(cid)
    links.delete(cid)
    const digest = cidDigest(cid)
    if (cidByDigest.get(digest) === cid) cidByDigest.delete(digest)
    headByAuthor.delete(entry.author)
    for (const e of entries.values()) if (e.author === entry.author) headByAuthor.set(e.author, e.cid)
    return { dropped: true, bytes }
  }

  const drop = async (cid) => {
    await load()
    const run = queue.then(() => dropNow(cid))
    queue = run.catch(() => {})
    return run
  }

  // The caller checks that the record's author is a wallet on this server. The entry keeps its first line's time.
  const claimOwnNow = async (cid) => {
    const entry = entries.get(cid)
    if (!entry) throw Object.assign(new Error(`Record ${cid} is not held`), { code: 'RECORD_NOT_HELD' })
    if (entry.origin === OWN) return { claimed: false }
    await writeLine({ ...entry, origin: OWN, at: now().toISOString() }, 'claimed')
    entries.set(cid, { ...entry, origin: OWN })
    const digest = cidDigest(cid)
    if (digest) ownDigests.add(digest)
    return { claimed: true }
  }

  const claimOwn = async (cid) => {
    await load()
    const run = queue.then(() => claimOwnNow(cid))
    queue = run.catch(() => {})
    return run
  }

  const wasDropped = async (cid) => {
    await load()
    return dropped.has(cid)
  }

  // The records dropped from this server whose root is `root` (or that are the root), as the drop logged them
  const listDropped = async ({ root }) => {
    await load()
    return [...dropped.values()].filter((e) => e.root === root || e.cid === root).map((e) => ({ ...e }))
  }

  // A missing object file counts 0 bytes
  const sizeOf = async (cid) => {
    if (!sizes.has(cid)) sizes.set(cid, await fs.promises.stat(objectFile(cid)).then((s) => s.size, () => 0))
    return sizes.get(cid)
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

  // The log entry of the held record whose CID has this SHA-256 digest (in any spelling), or null
  const entryByDigest = async (hexDigest) => {
    await load()
    const entry = entries.get(cidByDigest.get(hexDigest))
    return entry ? { ...entry } : null
  }

  // A log line written by hand may lack an origin: it matches no origin filter
  const list = async ({ origin, originPrefix, author, root } = {}) => {
    await load()
    return [...entries.values()]
      .filter((e) => (origin === undefined || e.origin === origin) && (originPrefix === undefined || (typeof e.origin === 'string' && e.origin.startsWith(originPrefix))) && (author === undefined || e.author === author) && (root === undefined || e.root === root || e.cid === root))
      .map((e) => ({ ...e }))
  }

  const usage = async ({ originPrefix, author }) => {
    const held = await list({ originPrefix, author })
    let bytes = 0
    for (const e of held) bytes += await sizeOf(e.cid)
    return { count: held.length, bytes }
  }

  // Count and bytes per author of the matching records, in one pass
  const usageByAuthor = async ({ originPrefix }) => {
    const totals = new Map()
    for (const e of await list({ originPrefix })) {
      const total = totals.get(e.author) ?? { count: 0, bytes: 0 }
      total.count++
      total.bytes += await sizeOf(e.cid)
      totals.set(e.author, total)
    }
    return totals
  }

  // The prev and createdAt of a held record, read from its object once; null while the object cannot be read
  const linkAt = async (cid) => {
    if (!links.has(cid)) {
      const bytes = await fs.promises.readFile(objectFile(cid)).catch(() => null)
      const record = bytes ? safeParse(bytes.toString('utf8')) : null
      if (!record || typeof record !== 'object') return null
      links.set(cid, linkOf(record))
    }
    return links.get(cid)
  }

  // The end of a chain of records: the one no other names as prev. Where several qualify (a fork, or a gap left by a
  // record that is not held) the latest createdAt wins, then the latest in the index. Records whose object cannot be
  // read are skipped; null when none can be read.
  const chainEnd = async (cids) => {
    const read = []
    for (const cid of cids) {
      const link = await linkAt(cid)
      if (link) read.push({ cid, ...link })
    }
    const named = new Set(read.map((r) => r.prev))
    let end = null
    for (const r of read) if (!named.has(r.cid) && (!end || byTime(end.createdAt, r.createdAt) <= 0)) end = r
    return end?.cid ?? null
  }

  // The record a new one by this author names as prev: the end of the author's chain across every held record, so
  // records that arrived out of order do not move it. When no object of the author's can be read, the latest arrival.
  const headOf = async (author) => {
    await load()
    if (!headByAuthor.has(author)) return null
    return (await chainEnd((await list({ author })).map((e) => e.cid))) ?? headByAuthor.get(author)
  }

  // Every own publish record with this snapshot hash, in the order they were found. Each own publish object is read
  // once; one that is missing or does not verify is skipped and tried again on the next call, so one damaged file
  // cannot stop every publish
  const findOwnRootsBySnapshot = async (hash) => {
    await load()
    for (const entry of entries.values()) {
      if (entry.origin !== OWN || entry.kind !== 'publish' || hashed.has(entry.cid)) continue
      const bytes = await fs.promises.readFile(objectFile(entry.cid)).catch(() => null)
      const verified = bytes ? verifyRecord(bytes, entry.cid) : null
      if (verified?.ok) rememberOwnRoot(entry.cid, verified.record.memory)
    }
    rootsScanned = true
    return [...(ownRootsByHash.get(hash) ?? [])]
  }

  // Per author of own records: the end of the chain of that author's own records (chainEnd). An author none of whose
  // own objects can be read is left out.
  const ownHeads = async () => {
    const byAuthor = new Map()
    for (const e of await list({ origin: OWN })) {
      if (!byAuthor.has(e.author)) byAuthor.set(e.author, [])
      byAuthor.get(e.author).push(e.cid)
    }
    const result = []
    for (const [author, cids] of byAuthor) {
      const head = await chainEnd(cids)
      if (head) result.push({ author, head, count: cids.length })
    }
    return result
  }

  // Whether the log file is on disk: an index loaded without one is empty, which says nothing about what was published
  const hasLog = () => fs.promises.access(logFile).then(() => true, (err) => {
    if (err.code === 'ENOENT') return false
    throw err
  })

  // SHA-256 hex of every object file on disk whose name is a CID, listed in the log or not
  const objectDigests = async () => {
    const names = await fs.promises.readdir(objectsDir).catch((err) => {
      if (err.code === 'ENOENT') return []
      throw err
    })
    return new Set(names.filter((n) => n.endsWith('.json')).map((n) => cidDigest(n.slice(0, -5))).filter(Boolean))
  }

  return { load, reload, add, drop, claimOwn, wasDropped, listDropped, get, has, isOwn, isOwnDigest, entryByDigest, list, usage, usageByAuthor, headOf, ownHeads, findOwnRootsBySnapshot, hasLog, objectDigests }
}

const linkOf = (record) => ({ prev: typeof record.prev === 'string' ? record.prev : null, createdAt: typeof record.createdAt === 'string' ? record.createdAt : '' })

// ISO timestamps compare as strings; a line without one sorts first
const byTime = (a, b) => {
  const x = typeof a === 'string' ? a : ''
  const y = typeof b === 'string' ? b : ''
  return x < y ? -1 : x > y ? 1 : 0
}

// What is remembered of a dropped record: the fields its log line carries
const droppedOf = (entry) => ({ cid: entry.cid, kind: entry.kind, author: entry.author, root: entry.root ?? null, target: entry.target ?? null })

const safeParse = (line) => {
  try {
    return JSON.parse(line)
  } catch {
    return null
  }
}

let shared = null
const getRecordStore = () => (shared ||= createRecordStore())

module.exports = { createRecordStore, getRecordStore, ORIGIN, peerOrigin, PIN_AND_STORE_LOCK }
