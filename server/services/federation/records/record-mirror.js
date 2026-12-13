// Mirrors peers' published records onto this server. A scheduler job asks each chosen peer for the head of every
// author's record chain, walks `prev` links back to a record already held (or dropped, or the chain's start),
// verifies each record against its CID and author, pins it and stores it with origin `peer:<serverId>`. Stored
// records then go to the importer's applyMirrored, which acts on corrections and withdrawals of memories this
// server imported and, only with the autoPropose setting on, proposes a publish record from a trusted peer to the
// memory inbox (as an untrusted `record` item, like an import by CID). Nothing here writes to the graph.
//
// Settings, blocked authors and per-peer run state live in data/federation/record-mirror.json:
// { settings, blockedAuthors, peers: { [serverId]: { lastRun, result, stored, error, resume, running? } },
//   pendingApply, budgetNotified }.
// resume: { [author]: [{ cid, failures }] }, oldest first, at most MAX_RESUME_POINTS. A resume point is where a walk
// was cut (by the per-peer limit, the budget, an abort or a failure) and is only ever a CID a verified record of that
// author named as prev, so a peer's unsigned head answer cannot plant one. The next run walks from each point before
// walking from the head. A point whose fetch failed is tried from the peer's route only (no IPFS timeout) and is
// given up after MAX_RESUME_FAILURES failures in a row; a new cut is added beside it, never in its place.
// running: when the peer's current run started, cleared when its result is saved. A run that finds it set (the
// process stopped mid-run) queues the records stored since then that could act, so their apply is not lost.
// pendingApply: [{ cid, since, attempts, from? }], oldest first, at most MAX_PENDING: stored records whose apply
// asked to be retried (the graph was down) or failed, the ones a stopped run did not apply, and the ones of an
// unblocked author. `from` marks a publish record to propose, with the peer it came from. Every run applies them
// again before asking any peer, with mirroring or IPFS off too, so a withdrawal stored meanwhile is not lost. An
// entry is given up after MAX_ATTEMPTS failed applies or MAX_PENDING_AGE_MS.
const { HttpError } = require('../../../lib/http-error')
const { readJson, updateJson } = require('../../../lib/atomic-json')
const { dataPath } = require('../../../utils/data-dir')
const { getScheduler } = require('../../scheduler')
const { isRelayOnly } = require('../peer-http')
const { verifyRecord, isRecordCid } = require('./record-format')
const { peerOrigin } = require('./record-store')

const DEFAULTS = Object.freeze({ mode: 'trusted', maxBytes: 268435456, maxPerPeer: 500, fetchTimeoutMs: 30000, autoPropose: false })
const MODES = ['trusted', 'verified', 'off']
const TRUST_BY_MODE = { trusted: ['trusted'], verified: ['verified', 'trusted'], off: [] }
const BOUNDS = { maxBytes: [1048576, 17179869184], maxPerPeer: [1, 5000], fetchTimeoutMs: [1000, 120000] }
const BOOLEANS = new Set(['autoPropose'])
const MAX_RECORD_BYTES = 65536
const MAX_HEADS = 8
const MAX_BLOCKED = 1000
const MAX_PENDING = 1000
const MAX_ATTEMPTS = 10
const MAX_PENDING_AGE_MS = 30 * 86400000
const MAX_RESUME_POINTS = 4
const MAX_RESUME_FAILURES = 5
// The applyMirrored outcomes that did something for the owner
const ACTED = new Set(['edit-held', 'withdrawn', 'held'])
// The record kinds applyMirrored can act on; a publish only when it is proposed
const APPLICABLE = new Set(['patch', 'invalidate'])
const AUTHOR = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/
const PEER_PREFIX = 'peer:'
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

// The pending list, oldest first: one entry per CID. A bare CID (as an earlier version saved it) starts its age now.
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
      ...(typeof entry.from === 'string' && entry.from && entry.from.length <= 200 && { from: entry.from })
    })
  }
  return [...entries.values()].slice(-MAX_PENDING)
}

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
    budgetNotified: state.budgetNotified === true
  }
}

const createRecordMirror = ({ store, ipfs, peers, fetchPeer, applyMirrored, notify, features, file = dataPath('federation', 'record-mirror.json'), now = () => new Date(), verify = verifyRecord }) => {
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

  // The author's mirrored corrections and withdrawals were ignored while the author was blocked: one per record
  // (its withdrawal, else its latest correction) is queued, so the next run applies them
  const unblockAuthor = async (author) => {
    assertAuthor(author)
    const byRoot = new Map()
    for (const entry of await store.list({ originPrefix: PEER_PREFIX, author })) {
      if (!APPLICABLE.has(entry.kind) || !entry.root || byRoot.get(entry.root)?.kind === 'invalidate') continue
      byRoot.set(entry.root, entry)
    }
    const state = await update((s) => {
      if (!s.blockedAuthors.includes(author)) return
      s.blockedAuthors = s.blockedAuthors.filter((a) => a !== author)
      addPending(s, [...byRoot.values()].map((entry) => pendingEntry(entry.cid)))
    })
    return state.blockedAuthors
  }

  // The peers the mode selects, in the order the peer list gives them
  const selectedPeers = (mode) => peers.list().filter((p) => TRUST_BY_MODE[mode].includes(p.trustLevel))
  const trustedIds = () => new Set(peers.list().filter((p) => p.trustLevel === 'trusted').map((p) => p.serverId))

  const pendingEntry = (cid, { attempts = 0, from } = {}) => ({ cid, since: now().toISOString(), attempts, ...(from && { from }) })

  // Appends to the pending list, oldest first. Over MAX_PENDING, the oldest proposals go first, then the oldest
  // others, so publish records to propose cannot push out a withdrawal.
  const addPending = (state, entries) => {
    const held = new Set(state.pendingApply.map((e) => e.cid))
    for (const entry of entries) {
      if (held.has(entry.cid)) continue
      held.add(entry.cid)
      state.pendingApply.push(entry)
    }
    const over = state.pendingApply.length - MAX_PENDING
    if (over <= 0) return
    const dropped = new Set(state.pendingApply.filter((e) => e.from).slice(0, over))
    for (const entry of state.pendingApply) if (dropped.size < over) dropped.add(entry)
    state.pendingApply = state.pendingApply.filter((e) => !dropped.has(e))
    console.log(`⚠️ Mirror: ${over} records dropped from the retry list (at most ${MAX_PENDING})`)
  }
  const removePending = (cids) => update((s) => { s.pendingApply = s.pendingApply.filter((e) => !cids.includes(e.cid)) })

  const savePeer = (serverId, entry, pending = []) => update((s) => {
    s.peers[serverId] = entry
    addPending(s, pending)
  })

  // One record's applyMirrored answer, or null when it rejected (logged with the CID and the error's kind only)
  const apply = (cid, label, options) => Promise.resolve()
    .then(() => applyMirrored(cid, options))
    .catch((err) => {
      console.log(`⚠️ Mirror ${label}: record ${cid} could not be applied (${err?.status || err?.code || err?.name})`)
      return null
    })

  const expired = (entry) => entry.attempts >= MAX_ATTEMPTS || now().getTime() - Date.parse(entry.since) >= MAX_PENDING_AGE_MS

  // The pending list, applied again in order before any peer is asked. A record that answers (without retry), or
  // that the store no longer holds, leaves the list; a retry answer means the graph is still down, so the rest wait.
  // A rejected apply counts an attempt; an entry with MAX_ATTEMPTS of them, or older than MAX_PENDING_AGE_MS, is
  // given up. A publish to propose is dropped once autoPropose is off or its peer is no longer trusted.
  const retryPending = async ({ state, signal }) => {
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
      if (expired(entry)) {
        givenUp.push(cid)
        continue
      }
      const propose = Boolean(from) && state.settings.autoPropose && trusted.has(from)
      if (from && !propose) {
        done.push(cid)
        continue
      }
      const answer = await apply(cid, 'retry', { propose })
      if (!answer) {
        failed.push(cid)
        if (entry.attempts + 1 >= MAX_ATTEMPTS) givenUp.push(cid)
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
      if (givenUp.length) console.log(`⚠️ Mirror: ${givenUp.length} records given up after ${MAX_ATTEMPTS} failed applies or ${MAX_PENDING_AGE_MS / 86400000} days on the retry list`)
      console.log(`🪞 Mirror: ${applied} pending records applied, ${acted} acted, ${state.pendingApply.length - done.length - givenUp.length} still pending`)
    }
    return { applied, acted }
  }

  // Before a run: the records a stopped run stored and never applied are queued (its `running` mark is still set),
  // and the saved state of peers no longer in the peer list (removed, not merely blocked) is pruned
  const prepare = async (state) => {
    const known = new Set(peers.known())
    const interrupted = Object.entries(state.peers).filter(([, saved]) => saved.running)
    const removed = Object.keys(state.peers).filter((serverId) => !known.has(serverId))
    if (!interrupted.length && !removed.length) return state
    const trusted = trustedIds()
    const queued = []
    for (const [serverId, { running }] of interrupted) {
      const propose = state.settings.autoPropose && trusted.has(serverId)
      const before = queued.length
      for (const entry of await store.list({ origin: `${PEER_PREFIX}${serverId}` })) {
        if (entry.at < running) continue
        if (APPLICABLE.has(entry.kind)) queued.push(pendingEntry(entry.cid))
        else if (propose && entry.kind === 'publish') queued.push(pendingEntry(entry.cid, { from: serverId }))
      }
      console.log(`🪞 Mirror ${serverId}: the last run stopped before it finished; ${queued.length - before} stored records queued to apply`)
    }
    if (removed.length) console.log(`🪞 Mirror: saved state of ${removed.length} removed peers pruned`)
    return update((s) => {
      for (const [serverId] of interrupted) if (s.peers[serverId]) delete s.peers[serverId].running
      for (const serverId of removed) delete s.peers[serverId]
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
    const applicable = new Map() // the stored CIDs applyMirrored can act on -> the peer to note for a proposal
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

    // Pins (or adds) and stores one verified record; resolves an error message, or null when it is stored. A pin
    // whose store write fails is removed again, so no pin is left without its record entry.
    const keep = async (cid, bytes, fromRoute) => {
      const failure = (message, err) => {
        console.log(`⚠️ Mirror ${serverId}: ${message} (${causeOf(err)})`)
        return message
      }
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
      if (!storeError) return null
      await ipfs.unpin(cid).catch((err) => console.log(`⚠️ Mirror ${serverId}: could not unpin ${cid} after the failed store (${causeOf(err)})`))
      return failure(`Could not store ${cid}`, storeError)
    }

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
        if (APPLICABLE.has(kind)) applicable.set(cid, undefined)
        else if (propose && kind === 'publish') applicable.set(cid, serverId)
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
      const from = applicable.get(cid)
      // A stopped run (shutdown) applies nothing more: what could act is applied at the start of the next run
      if (run.signal?.aborted) {
        if (applicable.has(cid)) pending.push(pendingEntry(cid, { from }))
        continue
      }
      const answer = await apply(cid, serverId, { propose: Boolean(from) })
      if (!answer) pending.push(pendingEntry(cid, { attempts: 1, from }))
      else if (answer.retry) pending.push(pendingEntry(cid, { from }))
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
    const state = await prepare(await read())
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

  // Droppability is checked first, so a refused drop unpins nothing
  const dropRecord = async (cid) => {
    const entry = (await store.list()).find((e) => e.cid === cid)
    if (!entry) throw DROP_ERRORS.RECORD_NOT_HELD()
    if (typeof entry.origin !== 'string' || !entry.origin.startsWith(PEER_PREFIX)) throw DROP_ERRORS.RECORD_NOT_DROPPABLE()
    const dropped = await unpinAndDrop(cid)
    await removePending([cid])
    console.log(`🪞 Dropped mirrored record ${cid} (${dropped.bytes} bytes)`)
    return dropped
  }

  const dropAuthor = async (author) => {
    assertAuthor(author)
    let bytes = 0
    const cids = []
    for (const entry of await store.list({ originPrefix: PEER_PREFIX, author })) {
      bytes += (await unpinAndDrop(entry.cid)).bytes
      cids.push(entry.cid)
    }
    await removePending(cids)
    console.log(`🪞 Dropped ${cids.length} mirrored records by ${author} (${bytes} bytes)`)
    return { count: cids.length, bytes }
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
    ipfs: { getBlock: ipfsService.getBlock, pinCid: ipfsService.pinCid, unpin: ipfsService.unpin, addRecord: ipfsAddRecord },
    peers: {
      list: () => getFederationService().listPeers(),
      // Every peer still in the peer list, blocked ones included: saved state of any other is pruned
      known: () => getFederationService().listPeers({ includeBlocked: true }).map((p) => p.serverId)
    },
    fetchPeer: (peer, path, options) => peerRequest(peer.endpoint, path, { ...options, signedBy: getFederationService(), audience: peer.serverId }),
    // Required here, not at load: the importer asks the mirror whether an author is blocked
    applyMirrored: (cid, options) => require('./record-import').getRecordImporter().applyMirrored(cid, options),
    notify: (notification) => getNotifications().notify(notification),
    features: getFeatureRegistry()
  })
  return shared
}

// Shutdown hook: removes the job without creating the mirror
const stop = () => shared?.stop()

module.exports = { createRecordMirror, getRecordMirror, stop }
