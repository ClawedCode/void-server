// Mirrors peers' published records onto this server. A scheduler job asks each chosen peer for the head of every
// author's record chain, walks `prev` links back to a record already held (or dropped, or the chain's start),
// verifies each record against its CID and author, pins it and stores it with origin `peer:<serverId>`. Stored
// records then go to the importer's applyMirrored, which acts only on corrections and withdrawals of memories this
// server imported. Nothing here writes to the graph or proposes to the inbox.
//
// Settings, blocked authors and per-peer run state live in data/federation/record-mirror.json:
// { settings, blockedAuthors, peers: { [serverId]: { lastRun, result, stored, error, resume: { [author]: cid } } },
//   pendingApply, budgetNotified }. A resume point is where a walk was cut (by the per-peer limit, the budget, an
// abort or a failure) and is only ever a CID a verified record of that author named as prev, so a peer's unsigned
// head answer cannot plant one. The next run walks from it before walking from the head.
// pendingApply lists stored records whose applyMirrored asked to be retried (the graph was down) or failed, and the
// corrections and withdrawals a stopped run stored without applying, oldest first: every run applies them again
// before asking any peer, with mirroring or IPFS off too, so a withdrawal stored meanwhile is not lost.
const { HttpError } = require('../../../lib/http-error')
const { readJson, updateJson, withLock } = require('../../../lib/atomic-json')
const { dataPath } = require('../../../utils/data-dir')
const { getScheduler } = require('../../scheduler')
const { isRelayOnly } = require('../peer-http')
const { verifyRecord, isRecordCid } = require('./record-format')
const { peerOrigin, PIN_AND_STORE_LOCK } = require('./record-store')

const DEFAULTS = Object.freeze({ mode: 'trusted', maxBytes: 268435456, maxPerPeer: 500, fetchTimeoutMs: 30000 })
const MODES = ['trusted', 'verified', 'off']
const TRUST_BY_MODE = { trusted: ['trusted'], verified: ['verified', 'trusted'], off: [] }
const BOUNDS = { maxBytes: [1048576, 17179869184], maxPerPeer: [1, 5000], fetchTimeoutMs: [1000, 120000] }
const MAX_RECORD_BYTES = 65536
const MAX_HEADS = 8
const MAX_BLOCKED = 1000
const MAX_PENDING = 1000
// The applyMirrored outcomes that did something for the owner
const ACTED = new Set(['edit-held', 'withdrawn'])
// The record kinds applyMirrored can act on
const APPLICABLE = new Set(['patch', 'invalidate'])
const AUTHOR = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/
const PEER_PREFIX = 'peer:'
const IN_USE = 'A memory on this server depends on this record (it is the record a memory you imported came from, or a correction or withdrawal of it by its author), so it is kept. Delete the memory first to drop it.'
const HEAD_PATH = '/api/federation/records/head'
const RECORD_PATH = '/api/federation/records/'
const JOB_ID = 'federation-record-mirror'
const JOB_EVERY_MS = 21600000

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const isAuthor = (author) => typeof author === 'string' && AUTHOR.test(author)
const assertAuthor = (author) => {
  if (!isAuthor(author)) throw new HttpError(400, 'An author is a base58 public key of 32 to 44 characters')
}
const settingProblem = (key, value) => {
  if (key === 'mode') return MODES.includes(value) ? null : `mode must be one of ${MODES.join(', ')}`
  if (!Object.hasOwn(BOUNDS, key)) return `Unknown setting: ${key}`
  const [min, max] = BOUNDS[key]
  return Number.isInteger(value) && value >= min && value <= max ? null : `${key} must be an integer from ${min} to ${max}`
}

// Peer state keyed by server id and resume points keyed by author, in objects without a prototype: a server id
// such as `__proto__` or `constructor` is a key like any other. Resume points that are not a valid author and
// record CID are dropped.
const peerStates = (raw) => {
  const peers = Object.create(null)
  if (!isPlainObject(raw)) return peers
  for (const [serverId, entry] of Object.entries(raw)) {
    if (!isPlainObject(entry)) continue
    const resume = Object.create(null)
    if (isPlainObject(entry.resume)) {
      for (const [author, cid] of Object.entries(entry.resume)) if (isAuthor(author) && isRecordCid(cid)) resume[author] = cid
    }
    peers[serverId] = { ...entry, resume }
  }
  return peers
}

// What a failed peer answer is called in an error: only the HTTP status or a fixed phrase, never text the peer
// wrote (its JSON `error`, its HTTP reason phrase), which would reach the logs, the state file and status()
const answerProblem = (answer) => {
  const status = answer?.status
  if (!Number.isInteger(status) || status === 0) return 'peer not reached'
  return status >= 300 ? `HTTP ${status}` : 'not a valid answer'
}

// The state file as stored, with defaults for anything missing or out of bounds
const normalize = (raw) => {
  const state = isPlainObject(raw) ? raw : {}
  const stored = isPlainObject(state.settings) ? state.settings : {}
  const settings = Object.fromEntries(Object.entries(DEFAULTS).map(([key, value]) => [key, settingProblem(key, stored[key]) ? value : stored[key]]))
  return {
    settings,
    blockedAuthors: Array.isArray(state.blockedAuthors) ? state.blockedAuthors.filter(isAuthor) : [],
    peers: peerStates(state.peers),
    pendingApply: Array.isArray(state.pendingApply) ? [...new Set(state.pendingApply.filter(isRecordCid))].slice(-MAX_PENDING) : [],
    budgetNotified: state.budgetNotified === true
  }
}

// rootsInUse(roots) resolves the Set of those roots a memory on this server points at (it rejects when the graph
// cannot say): such a root, and its patches and withdrawals by the root's author, are not dropped.
const createRecordMirror = ({ store, ipfs, peers, fetchPeer, applyMirrored, notify, features, claimOwn = async () => {}, rootsInUse = async () => new Set(), file = dataPath('federation', 'record-mirror.json'), now = () => new Date(), verify = verifyRecord }) => {
  const read = async () => normalize(await readJson(file, {}))
  const update = (fn) => updateJson(file, {}, async (raw) => {
    const state = normalize(raw)
    await fn(state)
    return state
  })

  const getSettings = async () => (await read()).settings

  // Every key is checked before anything is written, so a refused patch changes nothing
  const updateSettings = async (patch) => {
    if (!isPlainObject(patch)) throw new HttpError(400, 'The settings must be an object')
    for (const [key, value] of Object.entries(patch)) {
      const problem = settingProblem(key, value)
      if (problem) throw new HttpError(400, problem)
    }
    const state = await update((s) => { Object.assign(s.settings, patch) })
    return state.settings
  }

  const blockedAuthors = async () => (await read()).blockedAuthors
  const isBlocked = async (author) => (await blockedAuthors()).includes(author)

  const blockAuthor = async (author) => {
    assertAuthor(author)
    const state = await update((s) => {
      if (s.blockedAuthors.includes(author)) return
      if (s.blockedAuthors.length >= MAX_BLOCKED) throw new HttpError(409, `At most ${MAX_BLOCKED} authors can be blocked`)
      s.blockedAuthors.push(author)
    })
    return state.blockedAuthors
  }

  const unblockAuthor = async (author) => {
    assertAuthor(author)
    const state = await update((s) => { s.blockedAuthors = s.blockedAuthors.filter((a) => a !== author) })
    return state.blockedAuthors
  }

  // The peers the mode selects, in the order the peer list gives them
  const selectedPeers = (mode) => peers.list().filter((p) => TRUST_BY_MODE[mode].includes(p.trustLevel))

  // Appends to the pending list, oldest first, keeping the newest MAX_PENDING
  const addPending = (state, cids) => {
    state.pendingApply = [...new Set([...state.pendingApply, ...cids])]
    const over = state.pendingApply.length - MAX_PENDING
    if (over <= 0) return
    state.pendingApply = state.pendingApply.slice(over)
    console.log(`⚠️ Mirror: ${over} records dropped from the retry list (at most ${MAX_PENDING})`)
  }
  const removePending = (cids) => update((s) => { s.pendingApply = s.pendingApply.filter((cid) => !cids.includes(cid)) })

  const savePeer = (serverId, entry, pending = []) => update((s) => {
    s.peers[serverId] = entry
    addPending(s, pending)
  })

  // One record's applyMirrored answer, or null when it rejected (logged with the CID and the error's kind only)
  const apply = (cid, label) => Promise.resolve()
    .then(() => applyMirrored(cid))
    .catch((err) => {
      console.log(`⚠️ Mirror ${label}: record ${cid} could not be applied (${err?.status || err?.code || err?.name})`)
      return null
    })

  // The pending list, applied again in order before any peer is asked. A record that answers (without retry), or
  // that the store no longer holds, leaves the list; a retry answer means the graph is still down, so the rest wait.
  const retryPending = async ({ state, signal }) => {
    const done = []
    let applied = 0
    let acted = 0
    for (const cid of state.pendingApply) {
      if (signal?.aborted) break
      if (!(await store.has(cid))) {
        done.push(cid)
        continue
      }
      const answer = await apply(cid, 'retry')
      if (!answer) continue
      if (answer.retry) break
      done.push(cid)
      applied++
      if (ACTED.has(answer.outcome)) acted++
    }
    if (state.pendingApply.length) {
      await removePending(done)
      console.log(`🪞 Mirror: ${applied} pending records applied, ${acted} acted, ${state.pendingApply.length - done.length} still pending`)
    }
    return { applied, acted }
  }

  // One peer: its head answer, then one walk per accepted head (from the resume point first), then applyMirrored
  // for what was stored. Resolves the peer's result; `run` carries the run-wide budget, signal and stop flags.
  const mirrorPeer = async (peer, run) => {
    const { serverId } = peer
    const { settings } = run
    const timeout = settings.fetchTimeoutMs
    const resume = Object.assign(Object.create(null), run.state.peers[serverId]?.resume)
    const origin = peerOrigin(serverId)
    const walks = [] // the CIDs stored by each walk, newest first
    const applicable = new Set() // the stored CIDs of a kind applyMirrored can act on
    let count = 0
    let error = null
    let useRoute = false // set by the first IPFS failure for this peer in this run
    let peerStopped = false

    const fetchBytes = async (cid) => {
      if (!useRoute) {
        const bytes = await ipfs.getBlock(cid, { timeout, maxBytes: MAX_RECORD_BYTES }).catch(() => null)
        if (bytes) return { bytes, fromRoute: false }
        useRoute = true
      }
      const answer = await fetchPeer(peer, `${RECORD_PATH}${cid}`, { raw: true, maxBytes: MAX_RECORD_BYTES, timeout })
      if (!answer?.ok || !Buffer.isBuffer(answer.bytes)) throw new Error(`Could not fetch ${cid}: ${answerProblem(answer)}`)
      return { bytes: answer.bytes, fromRoute: true }
    }

    // Pins (or adds) and stores one verified record, under the lock a failed import takes its pins back in; resolves
    // an error message, or null when it is stored
    const keep = (cid, bytes, fromRoute) => withLock(PIN_AND_STORE_LOCK, async () => {
      if (fromRoute) {
        const added = await ipfs.addRecord(bytes, cid).catch(() => null)
        if (added !== cid) return added ? `IPFS added ${cid} as ${added}` : `Could not add ${cid} to IPFS`
      } else if (!(await ipfs.pinCid(cid, { name: cid, size: bytes.length }).then(() => true, () => false))) {
        return `Could not pin ${cid}`
      }
      // A record by a wallet on this server is own from the moment it is stored, so it is never unpinned or dropped
      return store.add({ cid, bytes, origin }).then(() => claimOwn(cid).then(() => null, (err) => {
        console.log(`⚠️ Could not claim record ${cid} as own: ${err.message}`)
        return null
      }), () => `Could not store ${cid}`)
    })

    // One walk down `author`'s chain. Resolves undefined when it reached a held or dropped record or the chain's
    // start; otherwise where a later run should resume, or null when there is no such point: a loop, or a cut at
    // `start` when `named` is false (the head answer's CID, which no verified record named as prev).
    const walk = async (author, start, named) => {
      const stored = []
      walks.push(stored)
      const seen = new Set()
      const cut = (cid, message) => {
        if (message) error ||= message
        return named || stored.length ? cid : null
      }
      let cid = start
      while (cid) {
        if (seen.has(cid)) {
          error ||= `Record ${cid} repeats in its chain`
          return null
        }
        seen.add(cid)
        if ((await store.has(cid)) || (await store.wasDropped(cid))) return undefined
        if (count >= settings.maxPerPeer) {
          peerStopped = true
          return cut(cid)
        }
        if (run.signal?.aborted) {
          run.aborted = true
          return cut(cid)
        }
        const fetched = await fetchBytes(cid).catch((err) => ({ failed: err.message }))
        if (fetched.failed) return cut(cid, fetched.failed)
        const verified = verify(fetched.bytes, cid)
        if (!verified.ok) return cut(cid, `Record ${cid} does not verify: ${verified.error}`)
        if (verified.record.author !== author) return cut(cid, `Record ${cid} is not by the author of its chain`)
        if (run.usedBytes + fetched.bytes.length > settings.maxBytes) {
          run.stoppedForBudget = true
          return cut(cid)
        }
        const failed = await keep(cid, fetched.bytes, fetched.fromRoute)
        if (failed) {
          peerStopped = true
          return cut(cid, failed)
        }
        run.usedBytes += fetched.bytes.length
        stored.push(cid)
        if (APPLICABLE.has(verified.record.kind)) applicable.add(cid)
        count++
        cid = verified.record.prev
      }
      return undefined
    }

    const stopped = () => peerStopped || run.aborted || run.stoppedForBudget

    const headAnswer = await fetchPeer(peer, HEAD_PATH, { timeout, maxBytes: MAX_RECORD_BYTES })
    if (!headAnswer?.ok) {
      error = `Head request failed: ${answerProblem(headAnswer)}`
    } else if (headAnswer.data?.success !== true || !Array.isArray(headAnswer.data.heads)) {
      error = 'Head request failed: not a head answer'
    } else {
      const heads = headAnswer.data.heads.slice(0, MAX_HEADS)
        .filter((h) => isPlainObject(h) && isAuthor(h.author) && isRecordCid(h.head) && !run.blocked.has(h.author))
      for (const { author, head } of heads) {
        if (stopped()) break
        // From the resume point first. One that keeps failing (a record the peer no longer serves) stays pending,
        // and the head walk still runs, so the author's new records are not held up behind it.
        const from = resume[author]
        const resumeAt = from && !(await store.has(from)) ? await walk(author, from, true) : undefined
        if (resumeAt) resume[author] = resumeAt
        else delete resume[author]
        if (stopped()) break
        const headAt = await walk(author, head, false)
        // One resume point per author: a cut in the head walk (records this peer serves) replaces a stuck one,
        // or the records between that cut and the held ones would never be fetched
        if (headAt) resume[author] = headAt
        else if (!resumeAt) delete resume[author]
      }
    }

    const storedCids = walks.flatMap((stored) => [...stored].reverse())
    let acted = 0
    const pending = []
    for (const cid of storedCids) {
      // A stopped run (shutdown) applies nothing more: what could act is applied at the start of the next run
      if (run.signal?.aborted) {
        if (applicable.has(cid)) pending.push(cid)
        continue
      }
      const answer = await apply(cid, serverId)
      if (!answer || answer.retry) pending.push(cid)
      else if (ACTED.has(answer.outcome)) acted++
    }

    const result = error ? 'error' : 'ok'
    await savePeer(serverId, { lastRun: now().toISOString(), result, stored: storedCids.length, error, resume }, pending)
    console.log(`🪞 Mirror ${serverId}: ${storedCids.length} stored, ${acted} acted${error ? `, error: ${error}` : ''}`)
    return { serverId, result, stored: storedCids.length, acted, ...(error && { error }) }
  }

  // A server id that cannot name a record origin is not logged, saved or mirrored: it may hold anything the peer chose
  const validServerId = (serverId) => Promise.resolve(serverId).then(peerOrigin).then(() => true, () => false)
  const BAD_SERVER_ID = 'server id cannot name a record origin'

  // A peer not mirrored this run: the reason is saved for status(), with its resume points kept
  const skip = async (peer, state, reason) => {
    const valid = await validServerId(peer.serverId)
    if (valid) {
      const resume = state.peers[peer.serverId]?.resume ?? {}
      await savePeer(peer.serverId, { lastRun: now().toISOString(), result: 'skipped', stored: 0, error: reason, resume })
    }
    return { serverId: peer.serverId, result: 'skipped', stored: 0, acted: 0, error: valid ? reason : BAD_SERVER_ID }
  }

  const notifyBudgetFull = async (run) => {
    if (run.state.budgetNotified) return
    const sent = await notify({
      title: 'Record mirroring stopped: storage budget is full',
      body: `Mirrored records use ${run.usedBytes} of ${run.settings.maxBytes} bytes. Raise the budget or drop mirrored records to mirror more.`,
      priority: 'normal',
      source: 'core:records',
      dedupKey: 'record-mirror-budget',
      link: '/federation?tab=records'
    }).then(() => true, (err) => {
      console.log(`⚠️ Mirror budget notification failed: ${err?.message}`)
      return false
    })
    if (sent) await update((s) => { s.budgetNotified = true })
  }

  const runOnce = async ({ signal } = {}) => {
    const state = await read()
    const { settings } = state
    // Applying needs neither the mode nor IPFS, so the pending list is retried in every run
    const retried = await retryPending({ state, signal })
    const selected = selectedPeers(settings.mode)
    const off = settings.mode === 'off' ? 'Mirroring is off' : !features.isEnabled('ipfs') ? 'The IPFS feature is off' : null
    if (off) {
      const results = []
      for (const peer of selected) results.push(await skip(peer, state, off))
      return { peers: results, stored: 0, stoppedForBudget: false, retried }
    }

    const run = {
      state,
      settings,
      signal,
      blocked: new Set(state.blockedAuthors),
      usedBytes: (await store.usage({ originPrefix: PEER_PREFIX })).bytes,
      aborted: false,
      stoppedForBudget: false
    }
    const results = []
    for (const peer of selected) {
      if (run.aborted || run.stoppedForBudget) break
      if (signal?.aborted) {
        run.aborted = true
        break
      }
      if (!(await validServerId(peer.serverId))) {
        results.push(await skip(peer, state, BAD_SERVER_ID))
        continue
      }
      if (isRelayOnly(peer.endpoint)) {
        results.push(await skip(peer, state, 'no direct address'))
        continue
      }
      // One peer's unexpected failure (a state or store write that fails) leaves the rest to run
      results.push(await mirrorPeer(peer, run).catch((err) => {
        console.log(`❌ Mirror ${peer.serverId}: ${err.message}`)
        return { serverId: peer.serverId, result: 'error', stored: 0, acted: 0, error: err.message }
      }))
    }

    if (run.stoppedForBudget) await notifyBudgetFull(run)
    else if (!run.aborted && state.budgetNotified) await update((s) => { s.budgetNotified = false })
    return { peers: results, stored: results.reduce((sum, p) => sum + p.stored, 0), stoppedForBudget: run.stoppedForBudget, retried }
  }

  const status = async () => {
    const state = await read()
    const usage = await store.usage({ originPrefix: PEER_PREFIX })
    return {
      settings: state.settings,
      usage,
      blockedAuthors: state.blockedAuthors,
      pendingApply: state.pendingApply.length,
      peers: selectedPeers(state.settings.mode).map((peer) => {
        const saved = state.peers[peer.serverId] ?? {}
        return {
          serverId: peer.serverId,
          name: peer.customName || null,
          trustLevel: peer.trustLevel,
          lastRun: saved.lastRun ?? null,
          result: saved.result ?? null,
          stored: saved.stored ?? 0,
          error: saved.error ?? null
        }
      })
    }
  }

  const DROP_ERRORS = {
    RECORD_NOT_HELD: () => new HttpError(404, 'Record not found'),
    RECORD_NOT_DROPPABLE: () => new HttpError(409, 'Only a mirrored record can be dropped')
  }
  // Unpins, then drops from the store; an unpin failure is reported, not fatal
  const unpinAndDrop = async (cid) => {
    const unpinned = await ipfs.unpin(cid).then(() => true, () => {
      console.log(`⚠️ Could not unpin mirrored record ${cid}`)
      return false
    })
    const { bytes } = await store.drop(cid).catch((err) => {
      throw Object.hasOwn(DROP_ERRORS, err?.code ?? '') ? DROP_ERRORS[err.code]() : err
    })
    return { cid, bytes, unpinned }
  }

  // The mirrored records of these entries a memory here depends on: the root of a record a memory points at, and the
  // patches and withdrawals of it signed by the root's author (the only ones its lineage counts). A note, or a record
  // by anyone else, is not depended on. Refuses when the graph cannot say.
  const inUse = async (entries) => {
    const rootAuthors = new Map()
    const authorOfRoot = async (root) => {
      if (!rootAuthors.has(root)) {
        const named = (list) => list.find((e) => e.cid === root)?.author
        rootAuthors.set(root, named(await store.list({ root })) ?? named(await store.listDropped({ root })) ?? null)
      }
      return rootAuthors.get(root)
    }
    const rootOf = new Map()
    for (const e of entries) {
      if (e.kind === 'publish') rootOf.set(e.cid, e.cid)
      else if ((e.kind === 'patch' || e.kind === 'invalidate') && e.root && e.author === (await authorOfRoot(e.root))) rootOf.set(e.cid, e.root)
    }
    const roots = [...new Set(rootOf.values())]
    if (!roots.length) return new Set()
    const used = await rootsInUse(roots).catch(() => {
      throw new HttpError(503, 'The memory graph is not reachable, so it cannot be checked whether a memory depends on these records')
    })
    return new Set(entries.filter((e) => used.has(rootOf.get(e.cid))).map((e) => e.cid))
  }

  // Droppability is checked first, so a refused drop unpins nothing. The check and the drop hold the pin-and-store
  // lock, which an inbox approval of a record also holds while it points the new memory at it (record-import), so
  // a drop never lands between an approval's check and its pointer write.
  const dropRecord = (cid) => withLock(PIN_AND_STORE_LOCK, async () => {
    const entry = (await store.list()).find((e) => e.cid === cid)
    if (!entry) throw DROP_ERRORS.RECORD_NOT_HELD()
    if (typeof entry.origin !== 'string' || !entry.origin.startsWith(PEER_PREFIX)) throw DROP_ERRORS.RECORD_NOT_DROPPABLE()
    if ((await inUse([entry])).size) throw new HttpError(409, IN_USE)
    const dropped = await unpinAndDrop(cid)
    await removePending([cid])
    console.log(`🪞 Dropped mirrored record ${cid} (${dropped.bytes} bytes)`)
    return dropped
  })

  const dropAuthor = async (author) => {
    assertAuthor(author)
    return withLock(PIN_AND_STORE_LOCK, () => dropAuthorNow(author))
  }
  const dropAuthorNow = async (author) => {
    let bytes = 0
    const cids = []
    const held = await store.list({ originPrefix: PEER_PREFIX, author })
    const kept = await inUse(held)
    for (const entry of held) {
      if (kept.has(entry.cid)) continue
      bytes += (await unpinAndDrop(entry.cid)).bytes
      cids.push(entry.cid)
    }
    await removePending(cids)
    console.log(`🪞 Dropped ${cids.length} mirrored records by ${author} (${bytes} bytes)${kept.size ? `, kept ${kept.size} a memory depends on` : ''}`)
    return { count: cids.length, bytes, kept: kept.size }
  }

  // Mirrored records, newest first, optionally by one author
  const mirrored = async ({ author, limit }) => (await store.list({ originPrefix: PEER_PREFIX, author }))
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, limit)

  // Mirrored records grouped by author, largest first
  const authors = async ({ limit }) => {
    const counts = new Map()
    for (const { author } of await store.list({ originPrefix: PEER_PREFIX })) counts.set(author, (counts.get(author) ?? 0) + 1)
    const grouped = []
    for (const [author, count] of counts) grouped.push({ author, count, bytes: (await store.usage({ originPrefix: PEER_PREFIX, author })).bytes })
    return grouped.sort((a, b) => b.bytes - a.bytes || b.count - a.count || a.author.localeCompare(b.author)).slice(0, limit)
  }

  let jobId = null
  const start = () => {
    if (jobId) return
    jobId = getScheduler().register({
      id: JOB_ID,
      name: 'Mirror peers\' published records',
      owner: 'core',
      feature: 'federation',
      schedule: { type: 'interval', everyMs: JOB_EVERY_MS },
      run: (ctx) => runOnce({ signal: ctx.signal })
    }).id
  }
  const stop = () => {
    if (!jobId) return
    getScheduler().unregister(jobId)
    jobId = null
  }

  return { getSettings, updateSettings, blockedAuthors, isBlocked, blockAuthor, unblockAuthor, runOnce, status, dropRecord, dropAuthor, mirrored, authors, start, stop }
}

let shared = null
const getRecordMirror = () => {
  if (shared) return shared
  const ipfsService = require('../../ipfs-service')
  const { getRecordStore } = require('./record-store')
  const { ipfsAddRecord } = require('./record-service')
  const { getFederationService } = require('../federation-service')
  const { peerRequest } = require('../peer-http')
  const { getNotifications } = require('../../notifications')
  const { getFeatureRegistry } = require('../../feature-registry')
  shared = createRecordMirror({
    store: getRecordStore(),
    ipfs: { getBlock: ipfsService.getBlock, pinCid: ipfsService.pinCid, unpin: ipfsService.unpin, addRecord: ipfsAddRecord },
    peers: { list: () => getFederationService().listPeers() },
    fetchPeer: (peer, path, options) => peerRequest(peer.endpoint, path, { ...options, signedBy: getFederationService(), audience: peer.serverId }),
    // Required here, not at load: the importer asks the mirror whether an author is blocked
    applyMirrored: (cid) => require('./record-import').getRecordImporter().applyMirrored(cid),
    rootsInUse: async (roots) => new Set((await require('./record-service').neo4jGraph().memoriesOfRoots(roots)).keys()),
    notify: (notification) => getNotifications().notify(notification),
    features: getFeatureRegistry(),
    claimOwn: (cid) => require('./record-service').getRecordService().claimOwnRecords({ cid })
  })
  return shared
}

// Shutdown hook: removes the job without creating the mirror
const stop = () => shared?.stop()

module.exports = { createRecordMirror, getRecordMirror, stop }
