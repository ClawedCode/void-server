// Mirrors peers' published records onto this server. A scheduler job asks each chosen peer for the head of every
// author's record chain, walks `prev` links back to a record already held (or dropped, or the chain's start),
// verifies each record against its CID and author, pins it and stores it with origin `peer:<serverId>`. Stored
// records then go to the importer's applyMirrored, which acts on corrections and withdrawals of memories this
// server imported and, only with the autoPropose setting on, proposes a publish record from a trusted peer to the
// memory inbox (as an untrusted `record` item, like an import by CID). Nothing here writes to the graph.
//
// Settings, blocked authors and per-peer run state live in data/federation/record-mirror.json:
// { settings, blockedAuthors, peers: { [serverId]: { lastRun, result, stored, error, resume, running? } },
//   pendingApply, budgetNotified, memoryRoots, reconcileWithdrawals }.
// resume: { [author]: [{ cid, failures }] }, oldest first, at most MAX_RESUME_POINTS. A resume point is where a walk
// was cut (by the per-peer limit, the budget, an abort or a failure) and is only ever a CID a verified record of that
// author named as prev, so a peer's unsigned head answer cannot plant one. The next run walks from each point before
// walking from the head. A point whose fetch failed is tried from the peer's route only (no IPFS timeout) and is
// given up after MAX_RESUME_FAILURES failures in a row; a new cut is added beside it, never in its place.
// running: when the peer's current run started, cleared when its result is saved. A run that finds it set (the
// process stopped mid-run) queues the records stored since then that could act, so their apply is not lost.
// pendingApply: [{ cid, kind, root?, since, attempts, from? }], oldest first: stored records whose apply asked to be
// retried (the graph was down) or failed, the ones a stopped run did not apply, and the ones of an unblocked author.
// `from` marks a publish record to propose, with the peer it came from. Every run applies them again before asking
// any peer, with mirroring or IPFS off too, so a withdrawal stored meanwhile is not lost. A withdrawal (one per root)
// is never given up; any other entry is given up after MAX_ATTEMPTS failed applies (a graph that is down does not
// count). Over MAX_PENDING, proposals are pushed out first, then corrections, then withdrawals of roots not in
// memoryRoots; a withdrawal of a root in memoryRoots never is.
// memoryRoots: the held roots a memory on this server pointed at when the graph last answered, refreshed at the start
// of every run it answers. reconcileWithdrawals: a withdrawal was pushed out; the next run the graph answers queues
// again every mirrored withdrawal of a root a memory points at, so one pushed out during an outage (a memory may
// have been made after the last refresh) is still applied. Once the graph answers, a correction or withdrawal of a
// root no memory points at is not queued at all.
const { HttpError } = require('../../../lib/http-error')
const { readJson, updateJson, withLock } = require('../../../lib/atomic-json')
const { dataPath } = require('../../../utils/data-dir')
const { getScheduler } = require('../../scheduler')
const { isRelayOnly } = require('../peer-http')
const { verifyRecord, isRecordCid } = require('./record-format')
const { peerOrigin, PIN_AND_STORE_LOCK } = require('./record-store')

const DEFAULTS = Object.freeze({ mode: 'trusted', maxBytes: 268435456, maxPerPeer: 500, fetchTimeoutMs: 30000, autoPropose: false, burnToPropose: false })
const MODES = ['trusted', 'verified', 'off']
const TRUST_BY_MODE = { trusted: ['trusted'], verified: ['verified', 'trusted'], off: [] }
const BOUNDS = { maxBytes: [1048576, 17179869184], maxPerPeer: [1, 5000], fetchTimeoutMs: [1000, 120000] }
const BOOLEANS = new Set(['autoPropose', 'burnToPropose'])
const MAX_RECORD_BYTES = 65536
const MAX_HEADS = 8
const MAX_BLOCKED = 1000
const MAX_PENDING = 1000
// Roots per graph query when asking which roots memories point at
const ROOTS_PER_QUERY = 1000
const MAX_ATTEMPTS = 10
// Publish records proposed to the inbox per peer per run, retries included; the rest wait for a later run
const MAX_PROPOSALS_PER_PEER = 20
const MAX_RESUME_POINTS = 4
const MAX_RESUME_FAILURES = 5
// The applyMirrored outcomes that did something for the owner
const ACTED = new Set(['edit-held', 'withdrawn', 'held'])
// The record kinds applyMirrored can act on; a publish only when it is proposed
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
const isTime = (value) => typeof value === 'string' && !Number.isNaN(Date.parse(value))
const assertAuthor = (author) => {
  if (!isAuthor(author)) throw new HttpError(400, 'An author is a base58 public key of 32 to 44 characters')
}
const settingProblem = (key, value) => {
  if (key === 'mode') return MODES.includes(value) ? null : `mode must be one of ${MODES.join(', ')}`
  if (BOOLEANS.has(key)) return typeof value === 'boolean' ? null : `${key} must be true or false`
  if (!Object.hasOwn(BOUNDS, key)) return `Unknown setting: ${key}`
  const [min, max] = BOUNDS[key]
  return Number.isInteger(value) && value >= min && value <= max ? null : `${key} must be an integer from ${min} to ${max}`
}

// What an error is called in a log line: its code, else its message (local IPFS and store errors only, never a peer's)
const causeOf = (err) => String(err?.code || err?.message || err).replace(/\s+/g, ' ').slice(0, 200)

// An author's resume points: a list of { cid, failures }, or the one CID an earlier version saved
const resumePoints = (raw) => {
  const list = typeof raw === 'string' ? [{ cid: raw }] : Array.isArray(raw) ? raw : []
  const points = []
  for (const point of list) {
    if (!isPlainObject(point) || !isRecordCid(point.cid) || points.some((p) => p.cid === point.cid)) continue
    const failures = Number.isInteger(point.failures) && point.failures > 0 ? point.failures : 0
    points.push({ cid: point.cid, failures })
  }
  return points.slice(-MAX_RESUME_POINTS)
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
      for (const [author, points] of Object.entries(entry.resume)) {
        const valid = isAuthor(author) ? resumePoints(points) : []
        if (valid.length) resume[author] = valid
      }
    }
    const { running, ...rest } = entry
    peers[serverId] = { ...rest, resume, ...(isTime(running) && { running }) }
  }
  return peers
}

// The pending list, oldest first: one entry per CID. A bare CID (as an earlier version saved it) starts its age now;
// its kind is filled in from the store before the next run retries it.
const pendingEntries = (raw, nowIso) => {
  if (!Array.isArray(raw)) return []
  const entries = new Map()
  for (const item of raw) {
    const entry = typeof item === 'string' ? { cid: item } : item
    if (!isPlainObject(entry) || !isRecordCid(entry.cid) || entries.has(entry.cid)) continue
    entries.set(entry.cid, {
      cid: entry.cid,
      since: isTime(entry.since) ? entry.since : nowIso,
      attempts: Number.isInteger(entry.attempts) && entry.attempts > 0 ? entry.attempts : 0,
      ...(typeof entry.kind === 'string' && /^[a-z]{1,20}$/.test(entry.kind) && { kind: entry.kind }),
      ...(isRecordCid(entry.root) && { root: entry.root }),
      ...(typeof entry.from === 'string' && entry.from && entry.from.length <= 200 && { from: entry.from })
    })
  }
  return [...entries.values()]
}
const isWithdrawal = (entry) => entry.kind === 'invalidate'

// What a failed peer answer is called in an error: only the HTTP status or a fixed phrase, never text the peer
// wrote (its JSON `error`, its HTTP reason phrase), which would reach the logs, the state file and status()
const answerProblem = (answer) => {
  const status = answer?.status
  if (!Number.isInteger(status) || status === 0) return 'peer not reached'
  return status >= 300 ? `HTTP ${status}` : 'not a valid answer'
}

// The state file as stored, with defaults for anything missing or out of bounds
const normalize = (raw, nowIso) => {
  const state = isPlainObject(raw) ? raw : {}
  const stored = isPlainObject(state.settings) ? state.settings : {}
  const settings = Object.fromEntries(Object.entries(DEFAULTS).map(([key, value]) => [key, settingProblem(key, stored[key]) ? value : stored[key]]))
  return {
    settings,
    blockedAuthors: Array.isArray(state.blockedAuthors) ? state.blockedAuthors.filter(isAuthor) : [],
    peers: peerStates(state.peers),
    pendingApply: pendingEntries(state.pendingApply, nowIso),
    budgetNotified: state.budgetNotified === true,
    memoryRoots: Array.isArray(state.memoryRoots) ? [...new Set(state.memoryRoots.filter(isRecordCid))] : [],
    reconcileWithdrawals: state.reconcileWithdrawals === true
  }
}

// rootsInUse(roots) resolves the Set of those roots a memory on this server points at (it rejects when the graph
// cannot say): such a root, and its patches and withdrawals by the root's author, are not dropped.
const createRecordMirror = ({ store, ipfs, peers, fetchPeer, applyMirrored, lineageOf, notify, features, claimOwn = async () => {}, burnMeets = async () => false, rootsInUse = async () => new Set(), file = dataPath('federation', 'record-mirror.json'), now = () => new Date(), verify = verifyRecord }) => {
  const read = async () => normalize(await readJson(file, {}), now().toISOString())
  const update = (fn) => updateJson(file, {}, async (raw) => {
    const state = normalize(raw, now().toISOString())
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

  // The author's mirrored corrections and withdrawals were ignored while the author was blocked: per record, its
  // withdrawal, else its current version when that is a correction, is queued, so the next run applies them
  const unblockAuthor = async (author) => {
    assertAuthor(author)
    if (!(await isBlocked(author))) return blockedAuthors()
    const roots = new Set()
    for (const entry of await store.list({ originPrefix: PEER_PREFIX, author })) if (APPLICABLE.has(entry.kind) && entry.root) roots.add(entry.root)
    const queued = []
    const used = await usedRoots([...roots])
    for (const root of roots) {
      if (used && !used.has(root)) continue
      const lineage = (await lineageOf(root))?.lineage
      if (lineage?.withdrawn) queued.push(pendingEntry(lineage.withdrawn.cid, { kind: 'invalidate', root }))
      else if (lineage && lineage.head !== root) queued.push(pendingEntry(lineage.head, { kind: 'patch', root }))
    }
    const state = await update((s) => {
      if (!s.blockedAuthors.includes(author)) return
      s.blockedAuthors = s.blockedAuthors.filter((a) => a !== author)
      addPending(s, queued)
    })
    return state.blockedAuthors
  }

  // The peers the mode selects, in the order the peer list gives them
  const selectedPeers = (mode) => peers.list().filter((p) => TRUST_BY_MODE[mode].includes(p.trustLevel))
  const trustedIds = () => new Set(peers.list().filter((p) => p.trustLevel === 'trusted').map((p) => p.serverId))

  // The roots of `roots` a memory on this server points at, asked ROOTS_PER_QUERY at a time, or null when the graph
  // cannot say
  const usedRoots = async (roots) => {
    const used = new Set()
    for (let i = 0; i < roots.length; i += ROOTS_PER_QUERY) {
      const batch = await rootsInUse(roots.slice(i, i + ROOTS_PER_QUERY)).catch(() => null)
      if (!batch) return null
      for (const root of batch) used.add(root)
    }
    return used
  }
  // How many times addPending has pushed out a withdrawal in this process
  let withdrawalsPushedOut = 0

  const pendingEntry = (cid, { kind, root, attempts = 0, from } = {}) =>
    ({ cid, since: now().toISOString(), attempts, ...(kind && { kind }), ...(root && { root }), ...(from && { from }) })

  // Appends to the pending list, oldest first, with one withdrawal per root. Over MAX_PENDING, the oldest proposals
  // are pushed out first, then the oldest corrections, then the oldest withdrawals of roots not in memoryRoots (and
  // the next run the graph answers reconciles withdrawals); a withdrawal of a root in memoryRoots never is, so the
  // list can only pass MAX_PENDING by withdrawals of roots memories point at.
  const addPending = (state, entries) => {
    const held = new Set(state.pendingApply.map((e) => e.cid))
    const withdrawn = new Set(state.pendingApply.filter(isWithdrawal).map((e) => e.root))
    for (const entry of entries) {
      if (held.has(entry.cid) || (isWithdrawal(entry) && entry.root && withdrawn.has(entry.root))) continue
      held.add(entry.cid)
      if (isWithdrawal(entry)) withdrawn.add(entry.root)
      state.pendingApply.push(entry)
    }
    const over = state.pendingApply.length - MAX_PENDING
    if (over <= 0) return
    const dropped = state.pendingApply.filter((e) => e.from).slice(0, over)
    dropped.push(...state.pendingApply.filter((e) => !e.from && !isWithdrawal(e)).slice(0, over - dropped.length))
    const inUse = new Set(state.memoryRoots)
    const withdrawals = state.pendingApply.filter((e) => isWithdrawal(e) && !inUse.has(e.root)).slice(0, Math.max(0, over - dropped.length))
    if (withdrawals.length) {
      state.reconcileWithdrawals = true
      withdrawalsPushedOut++
    }
    dropped.push(...withdrawals)
    if (!dropped.length) return
    const gone = new Set(dropped)
    state.pendingApply = state.pendingApply.filter((e) => !gone.has(e))
    console.log(`⚠️ Mirror: ${dropped.length} records dropped from the retry list (at most ${MAX_PENDING}): ${dropped.map((e) => e.cid).join(', ')}`)
  }
  const removePending = (cids) => update((s) => { s.pendingApply = s.pendingApply.filter((e) => !cids.includes(e.cid)) })

  const savePeer = (serverId, entry, pending = []) => update((s) => {
    s.peers[serverId] = entry
    addPending(s, pending)
  })

  // One record's applyMirrored answer, or null when it rejected (logged with the CID and the error's kind only). With
  // burnToPropose on, a publish is proposed only when its verified burn meets the minimum for its kind (ADR 0027): an
  // unburned one stays stored, can still be reviewed by hand, and is not retried.
  const apply = async (cid, label, { burnToPropose = false, ...options }) => {
    if (options.propose && burnToPropose && !(await burnMeets(cid).catch(() => false))) return { outcome: 'unburned' }
    return Promise.resolve()
      .then(() => applyMirrored(cid, options))
      .catch((err) => {
        console.log(`⚠️ Mirror ${label}: record ${cid} could not be applied (${err?.status || err?.code || err?.name})`)
        return null
      })
  }

  // The proposals a run may still make for a peer: MAX_PROPOSALS_PER_PEER, counted across retries and walks
  const proposalBudget = () => {
    const made = new Map()
    return (serverId) => {
      const count = made.get(serverId) ?? 0
      if (count >= MAX_PROPOSALS_PER_PEER) return false
      made.set(serverId, count + 1)
      return true
    }
  }

  // The pending list, applied again in order before any peer is asked. A record that answers (without retry), or
  // that the store no longer holds, leaves the list; a retry answer means the graph is still down, so the rest wait.
  // A rejected apply counts an attempt; any entry but a withdrawal is given up after MAX_ATTEMPTS of them. A publish
  // to propose is dropped once autoPropose is off or its peer is no longer trusted, and waits for a later run when
  // the run's proposals for its peer are used up.
  const retryPending = async ({ state, signal, mayPropose }) => {
    const trusted = trustedIds()
    const done = []
    const failed = []
    const givenUp = []
    let applied = 0
    let acted = 0
    for (const entry of state.pendingApply) {
      if (signal?.aborted) break
      const { cid, from } = entry
      if (!(await store.has(cid))) {
        done.push(cid)
        continue
      }
      const propose = Boolean(from) && state.settings.autoPropose && trusted.has(from)
      if (from && !propose) {
        done.push(cid)
        continue
      }
      if (propose && !mayPropose(from)) continue
      const answer = await apply(cid, 'retry', { propose, burnToPropose: state.settings.burnToPropose })
      if (!answer) {
        failed.push(cid)
        if (!isWithdrawal(entry) && entry.attempts + 1 >= MAX_ATTEMPTS) givenUp.push(cid)
        continue
      }
      if (answer.retry) break
      done.push(cid)
      applied++
      if (ACTED.has(answer.outcome)) acted++
    }
    if (state.pendingApply.length) {
      await update((s) => {
        const gone = new Set([...done, ...givenUp])
        s.pendingApply = s.pendingApply.filter((e) => !gone.has(e.cid))
        for (const e of s.pendingApply) if (failed.includes(e.cid)) e.attempts++
      })
      if (givenUp.length) console.log(`⚠️ Mirror: given up after ${MAX_ATTEMPTS} failed applies: ${givenUp.join(', ')}`)
      console.log(`🪞 Mirror: ${applied} pending records applied, ${acted} acted, ${state.pendingApply.length - done.length - givenUp.length} still pending`)
    }
    return { applied, acted }
  }

  // Before a run: the records a stopped run stored and never applied are queued (its `running` mark is still set),
  // the kind of pending entries saved without one is filled in from the store, and the saved state of peers no
  // longer in the peer list (removed, not merely blocked) is pruned
  const prepare = async (state) => {
    const known = new Set(peers.known())
    const interrupted = Object.entries(state.peers).filter(([, saved]) => saved.running)
    const removed = Object.keys(state.peers).filter((serverId) => !known.has(serverId))
    const untyped = state.pendingApply.some((e) => !e.kind)
    if (!interrupted.length && !removed.length && !untyped) return state
    const trusted = trustedIds()
    const queued = []
    for (const [serverId, { running }] of interrupted) {
      const propose = state.settings.autoPropose && trusted.has(serverId)
      const before = queued.length
      for (const { cid, kind, root, at } of await store.list({ origin: `${PEER_PREFIX}${serverId}` })) {
        if (at < running) continue
        if (APPLICABLE.has(kind)) queued.push(pendingEntry(cid, { kind, root }))
        else if (propose && kind === 'publish') queued.push(pendingEntry(cid, { kind, from: serverId }))
      }
      console.log(`🪞 Mirror ${serverId}: the last run stopped before it finished; ${queued.length - before} stored records queued to apply`)
    }
    if (removed.length) console.log(`🪞 Mirror: saved state of ${removed.length} removed peers pruned`)
    const used = await usedRoots([...new Set(queued.filter((e) => e.root).map((e) => e.root))])
    if (used) queued.splice(0, queued.length, ...queued.filter((e) => !e.root || used.has(e.root)))
    const held = untyped ? new Map((await store.list()).map((e) => [e.cid, e])) : new Map()
    return update((s) => {
      for (const [serverId] of interrupted) if (s.peers[serverId]) delete s.peers[serverId].running
      for (const serverId of removed) delete s.peers[serverId]
      for (const e of s.pendingApply) {
        const entry = e.kind ? null : held.get(e.cid)
        if (!entry) continue
        e.kind = entry.kind
        if (entry.root) e.root = entry.root
      }
      addPending(s, queued)
    })
  }

  // One peer: its head answer, then for each accepted head the walks from its resume points and from the head, then
  // applyMirrored for what was stored. Resolves the peer's result; `run` carries the run-wide budget, signal and
  // stop flags.
  const mirrorPeer = async (peer, run) => {
    const { serverId } = peer
    const { settings } = run
    const timeout = settings.fetchTimeoutMs
    const resume = Object.assign(Object.create(null), run.state.peers[serverId]?.resume)
    const origin = peerOrigin(serverId)
    // Publish records from a trusted peer are proposed to the inbox only with autoPropose on
    const propose = settings.autoPropose && peer.trustLevel === 'trusted'
    const walks = [] // the CIDs stored by each walk, newest first
    const storedInfo = new Map() // every stored CID -> { kind, root, from }: from names this peer on a publish to propose
    let count = 0
    let error = null
    let useRoute = false // set by the first IPFS failure for this peer in this run
    let peerStopped = false

    // A run that stops before its result is saved leaves this mark, so the next run applies what it stored
    await update((s) => { s.peers[serverId] = { ...s.peers[serverId], running: now().toISOString() } })

    // `point` is the resume point being fetched, if this is one: its first try goes to IPFS without moving the rest
    // of the run to the route, and one that failed before comes from the route only, so it costs no IPFS timeout
    const fetchBytes = async (cid, point) => {
      if (!useRoute && !(point?.failures > 0)) {
        const bytes = await ipfs.getBlock(cid, { timeout, maxBytes: MAX_RECORD_BYTES }).catch((err) => {
          console.log(`⚠️ Mirror ${serverId}: IPFS could not fetch ${cid} (${causeOf(err)}), trying the peer's route`)
          return null
        })
        if (bytes) return { bytes, fromRoute: false }
        if (!point) useRoute = true
      }
      const answer = await fetchPeer(peer, `${RECORD_PATH}${cid}`, { raw: true, maxBytes: MAX_RECORD_BYTES, timeout })
      if (!answer?.ok || !Buffer.isBuffer(answer.bytes)) throw new Error(`Could not fetch ${cid}: ${answerProblem(answer)}`)
      return { bytes: answer.bytes, fromRoute: true }
    }

    // Pins (or adds) and stores one verified record, under the lock a failed import takes its pins back in; resolves
    // an error message, or null when it is stored. A failure is logged with its cause. When the store write fails,
    // the pin is taken back only if this call added it (the pin registry did not list it before) and the store still
    // does not hold the record, so a pin something else needs is never removed.
    let pinned // the pin registry, read once per peer run and kept current as this run pins; null when unreadable
    const keep = (cid, bytes, fromRoute) => withLock(PIN_AND_STORE_LOCK, async () => {
      const failure = (message, err) => {
        console.log(`⚠️ Mirror ${serverId}: ${message} (${causeOf(err)})`)
        return message
      }
      pinned ??= await ipfs.pinnedCids().then((cids) => new Set(cids), () => null)
      const pinnedBefore = pinned ? pinned.has(cid) : null
      if (fromRoute) {
        const added = await ipfs.addRecord(bytes, cid).catch((err) => {
          failure(`Could not add ${cid} to IPFS`, err)
          return null
        })
        if (added !== cid) return added ? `IPFS added ${cid} as ${added}` : `Could not add ${cid} to IPFS`
      } else {
        const pinError = await ipfs.pinCid(cid, { name: cid, size: bytes.length }).then(() => null, (err) => err ?? new Error('unknown'))
        if (pinError) return failure(`Could not pin ${cid}`, pinError)
      }
      const storeError = await store.add({ cid, bytes, origin }).then(() => null, (err) => err ?? new Error('unknown'))
      if (storeError) {
        if (pinnedBefore === false && !(await store.has(cid))) {
          await ipfs.unpin(cid).catch((err) => console.log(`⚠️ Mirror ${serverId}: could not unpin ${cid} after the failed store (${causeOf(err)})`))
        }
        return failure(`Could not store ${cid}`, storeError)
      }
      pinned?.add(cid)
      // A record by a wallet on this server is own from the moment it is stored, so it is never unpinned or dropped
      return claimOwn(cid).then(() => null, (err) => {
        console.log(`⚠️ Could not claim record ${cid} as own: ${err.message}`)
        return null
      })
    })

    // One walk down `author`'s chain, from a resume point or (point null) from the head. Resolves { at, failed }:
    // at is undefined when the walk reached a held or dropped record or the chain's start; otherwise where a later
    // run should resume, or null when there is no such point: a loop, or a cut at the head (which no verified record
    // named as prev). failed says the cut was a failure (fetch, verify, author, pin or store), not a limit.
    const walk = async (author, start, point) => {
      const stored = []
      walks.push(stored)
      const seen = new Set()
      const cut = (cid, message) => {
        if (message) error ||= message
        return { at: point || stored.length ? cid : null, failed: Boolean(message) }
      }
      let cid = start
      while (cid) {
        if (seen.has(cid)) {
          error ||= `Record ${cid} repeats in its chain`
          return { at: null, failed: true }
        }
        seen.add(cid)
        if ((await store.has(cid)) || (await store.wasDropped(cid))) return { at: undefined, failed: false }
        if (count >= settings.maxPerPeer) {
          peerStopped = true
          return cut(cid)
        }
        if (run.signal?.aborted) {
          run.aborted = true
          return cut(cid)
        }
        const fetched = await fetchBytes(cid, cid === start ? point : null).catch((err) => ({ failed: err.message }))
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
        const { kind } = verified.record
        storedInfo.set(cid, { kind, root: verified.record.root ?? undefined, from: propose && kind === 'publish' ? serverId : undefined })
        count++
        cid = verified.record.prev
      }
      return { at: undefined, failed: false }
    }

    const stopped = () => peerStopped || run.aborted || run.stoppedForBudget

    // The author's resume points after this run: each walked (unless the run stopped first), then the head walk's
    // cut added. A point that failed again counts the failure and is given up after MAX_RESUME_FAILURES.
    const walkAuthor = async (author, head) => {
      const kept = []
      const keepPoint = (cid, failures) => {
        const same = kept.find((p) => p.cid === cid)
        if (same) same.failures = Math.max(same.failures, failures)
        else if (failures < MAX_RESUME_FAILURES) kept.push({ cid, failures })
        else console.log(`⚠️ Mirror ${serverId}: resume point ${cid} given up after ${failures} failed fetches`)
      }
      for (const point of resume[author] ?? []) {
        if (stopped()) {
          kept.push(point)
          continue
        }
        if (await store.has(point.cid)) continue
        const { at, failed } = await walk(author, point.cid, point)
        if (at === point.cid) keepPoint(at, failed ? point.failures + 1 : point.failures)
        else if (at) keepPoint(at, failed ? 1 : 0)
      }
      if (!stopped()) {
        const { at, failed } = await walk(author, head, null)
        if (at) keepPoint(at, failed ? 1 : 0)
      }
      const over = kept.length - MAX_RESUME_POINTS
      if (over > 0) console.log(`⚠️ Mirror ${serverId}: ${over} resume points dropped (at most ${MAX_RESUME_POINTS} per author)`)
      if (kept.length) resume[author] = kept.slice(-MAX_RESUME_POINTS)
      else delete resume[author]
    }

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
        await walkAuthor(author, head)
      }
    }

    const storedCids = walks.flatMap((stored) => [...stored].reverse())
    let acted = 0
    const pending = []
    for (const cid of storedCids) {
      const entry = storedInfo.get(cid)
      const canAct = APPLICABLE.has(entry.kind) || Boolean(entry.from)
      // A stopped run (shutdown) applies nothing more, and a proposal over this run's budget waits: what could act
      // is applied at the start of a later run
      if (run.signal?.aborted || (entry.from && !run.mayPropose(serverId))) {
        if (canAct) pending.push(pendingEntry(cid, entry))
        continue
      }
      const answer = await apply(cid, serverId, { propose: Boolean(entry.from), burnToPropose: settings.burnToPropose })
      if (!answer) pending.push(pendingEntry(cid, { ...entry, attempts: 1 }))
      else if (answer.retry) pending.push(pendingEntry(cid, entry))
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

  // While the graph answers: the held roots memories point at are saved, and after a withdrawal was pushed out of the
  // pending list, every mirrored withdrawal of such a root is queued again (applying one twice changes nothing)
  // Only roots with a held correction or withdrawal are asked about: no other root has anything to apply.
  const refreshMemoryRoots = async (state) => {
    const pushedOut = withdrawalsPushedOut
    const held = await store.list()
    const used = await usedRoots([...new Set(held.filter((e) => APPLICABLE.has(e.kind) && e.root).map((e) => e.root))])
    if (!used) return state
    const queued = state.reconcileWithdrawals
      ? held.filter((e) => e.kind === 'invalidate' && e.root && used.has(e.root) && e.origin?.startsWith(PEER_PREFIX)).map((e) => pendingEntry(e.cid, { kind: e.kind, root: e.root }))
      : []
    if (state.reconcileWithdrawals) console.log(`🪞 Mirror: ${queued.length} withdrawals of roots memories point at queued again after the retry list was full`)
    return update((s) => {
      s.memoryRoots = [...used].sort()
      // memoryRoots is exact now, so a withdrawal pushed out here is of a root no memory points at. One pushed out
      // since the store was listed (an unblock) may not be in `queued`: the flag then stays for the next run.
      const noneSince = withdrawalsPushedOut === pushedOut
      addPending(s, queued)
      if (noneSince) s.reconcileWithdrawals = false
    })
  }

  const runOnce = async ({ signal } = {}) => {
    const state = await prepare(await refreshMemoryRoots(await read()))
    const { settings } = state
    const mayPropose = proposalBudget()
    // Applying needs neither the mode nor IPFS, so the pending list is retried in every run
    const retried = await retryPending({ state, signal, mayPropose })
    const selected = selectedPeers(settings.mode)
    const off = settings.mode === 'off' ? 'Mirroring is off' : !features.isEnabled('ipfs') ? 'The IPFS feature is off' : null
    if (off) {
      const results = []
      for (const peer of selected) results.push(await skip(peer, state, off))
      return { peers: results, stored: 0, stoppedForBudget: false, retried }
    }

    const run = {
      state,
      mayPropose,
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

  // Mirrored records grouped by author, largest first: one pass over the store
  const authors = async ({ limit }) => {
    const grouped = [...(await store.usageByAuthor({ originPrefix: PEER_PREFIX }))].map(([author, { count, bytes }]) => ({ author, count, bytes }))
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
    ipfs: {
      getBlock: ipfsService.getBlock,
      pinCid: ipfsService.pinCid,
      unpin: ipfsService.unpin,
      addRecord: ipfsAddRecord,
      pinnedCids: async () => (await ipfsService.listPins()).map((p) => p.cid)
    },
    peers: {
      list: () => getFederationService().listPeers(),
      // Every peer still in the peer list, blocked ones included: saved state of any other is pruned
      known: () => getFederationService().listPeers({ includeBlocked: true }).map((p) => p.serverId)
    },
    fetchPeer: (peer, path, options) => peerRequest(peer.endpoint, path, { ...options, signedBy: getFederationService(), audience: peer.serverId }),
    // Required here, not at load: the importer asks the mirror whether an author is blocked
    applyMirrored: (cid, options) => require('./record-import').getRecordImporter().applyMirrored(cid, options),
    lineageOf: (root) => require('./record-service').getRecordService().lineageOf(root),
    rootsInUse: async (roots) => new Set((await require('./record-service').neo4jGraph().memoriesOfRoots(roots)).keys()),
    notify: (notification) => getNotifications().notify(notification),
    features: getFeatureRegistry(),
    claimOwn: (cid) => require('./record-service').getRecordService().claimOwnRecords({ cid }),
    burnMeets: (cid) => require('./record-burns').getRecordBurns().meetsMinimum(cid)
  })
  return shared
}

// Shutdown hook: removes the job without creating the mirror
const stop = () => shared?.stop()

module.exports = { createRecordMirror, getRecordMirror, stop }
