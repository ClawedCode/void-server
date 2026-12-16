// Remote pins of held records: ask Pinata to pin a record this server holds under its own CID (pin by CID, never a
// re-upload, which would give it another CID), then follow the job until Pinata holds it or gives up.
//
// The job model is not tied to records: createRemotePins takes what it pins as a `subject` (its CID check, how a
// held one is looked up, its wording, its jobs file and scheduler job). Records are the default; the owner's own
// plugin statements use it too (plugin-manager/statements/statement-pins.js, ADR 0033), with a file of their own.
//
// A job is queued (Pinata took it and is prechecking, or it waits behind others), searching (Pinata is looking for
// the record on the IPFS network or retrieving it), pinned or failed. Pinata fetches the record itself, so a node
// holding it (this one, or a peer that mirrors it) must be reachable until the pin lands; Pinata searches for a day.
// Active jobs are checked with backoff by a scheduler job; the jobs and whether the configured key may pin by CID
// are saved in data/federation/record-remote-pins.json, so a restart picks the checks up where they were.
const crypto = require('crypto')
const { readJson, updateJson } = require('../../../lib/atomic-json')
const { HttpError } = require('../../../lib/http-error')
const { dataPath } = require('../../../utils/data-dir')
const { getScheduler } = require('../../scheduler')
const { createPinataPinByCid, stateOf, isOutage } = require('./pinata-pin-by-cid')
const { isRecordCid } = require('./record-format')

const JOB_ID = 'federation-record-remote-pins'
// How often the scheduler looks for due checks; each job waits longer after every check that left it active
const TICK_MS = 30 * 1000
const BACKOFF_MS = [30, 60, 120, 300, 600, 1800].map((s) => s * 1000)
// Pinata stops searching after a day: a job still not pinned well past that is failed here
const GIVE_UP_MS = 26 * 60 * 60 * 1000
// Settled jobs past this many are forgotten, oldest first; active ones always stay
const MAX_SETTLED = 500
const ACTIVE = new Set(['queued', 'searching'])
// At most this many checks per run (one every 30 s): the rest stay due for the next run
const MAX_CHECKS_PER_RUN = 20
// A Retry-After longer than this is not waited out in full
const MAX_RETRY_AFTER_MS = 60 * 60 * 1000

const NOT_CONFIGURED = 'Pinata is not set up. Turn it on and add a JWT on the IPFS page to pin records remotely.'
const UNSUPPORTED = 'This Pinata plan or API key does not support pinning by CID. It needs a paid Pinata plan and a key allowed to pin by CID (scope org:files:write, or the legacy pinByHash endpoint). Records are never re-uploaded instead: that would give them another CID.'
const NOT_HELD = 'This server does not hold a record with this CID.'
const NO_JOB = 'No remote pin of this record was asked for.'
const GAVE_UP = 'Pinata did not pin the record within a day. Make sure a node holding it is reachable, then try again.'
const KEY_REJECTED = 'Pinata did not accept the JWT (401): it is invalid or was revoked. Check it on the IPFS page.'
const GONE = 'Pinata no longer holds the record. Pin it again to bring it back.'

// What record remote pins are of: the default subject (see createRemotePins)
const RECORD_SUBJECT = Object.freeze({
  noun: 'record',
  isCid: isRecordCid,
  notCid: 'Not a record CID',
  notConfigured: NOT_CONFIGURED,
  unsupported: UNSUPPORTED,
  notHeld: NOT_HELD,
  noJob: NO_JOB,
  gaveUp: GAVE_UP,
  gone: GONE,
  pinName: (cid) => `void-record-${cid}`,
  pinnedTitle: 'Record pinned on Pinata',
  failedTitle: 'Remote pin of a record failed',
  pinnedBody: (cid) => `Pinata now holds record ${cid} under the same CID.`,
  failedBody: (job) => `Record ${job.cid}: ${job.error}`,
  notifySource: 'core:records',
  dedupPrefix: 'record-remote-pin-',
  link: '/federation?tab=records',
  // A 401 from every API is not saved for records: the owner asks per record anyway
  rememberRejectedKey: false,
  jobId: JOB_ID,
  jobName: 'Check remote pins of records',
  feature: 'federation'
})

const EMPTY = () => ({ capability: null, jobs: {} })

// A short fingerprint of the JWT: a saved capability answer belongs to the key it was asked with
const keyOf = (jwt) => crypto.createHash('sha256').update(String(jwt)).digest('hex').slice(0, 16)

// Where the record came from, for the list: own, mirrored from a peer, or imported by CID
const sourceOf = (origin) => {
  if (origin === 'own') return 'own'
  if (typeof origin === 'string' && origin.startsWith('peer:')) return 'mirrored'
  return 'imported'
}

const iso = (date) => date.toISOString()

/**
 * @param {object} options
 * @param {object} [options.store] the record store (list); what `lookup` reads by default
 * @param {(cid) => Promise<{ kind, source } | null>} [options.lookup] a held item's kind and source, or null when this
 *   server does not hold one it may pin; by default the record store's entry
 * @param {object} [options.subject] what is pinned: RECORD_SUBJECT's fields (CID check, wording, scheduler job)
 * @param {() => Promise<{ enabled, jwt }>} options.pinataConfig the Pinata settings from ipfs.json
 * @param {object} [options.client] { submit, check } (createPinataPinByCid); built from pinataConfig when absent
 * @param {() => Promise<{ status, message, hostNodes }>} options.reachability whether this node can serve the record
 * @param {(notification) => Promise} options.notify the notification center
 * @param {string} [options.file] where jobs and the capability answer are saved
 */
const createRemotePins = ({ store, lookup, subject = RECORD_SUBJECT, pinataConfig, client, reachability, notify, file = dataPath('federation', 'record-remote-pins.json'), now = () => new Date() }) => {
  const pinata = client ?? createPinataPinByCid({ jwt: async () => (await pinataConfig()).jwt })
  const read = () => readJson(file, EMPTY())
  const update = (fn) => updateJson(file, EMPTY(), async (state) => {
    await fn(state)
    prune(state)
    return state
  })

  const prune = (state) => {
    const settled = Object.values(state.jobs).filter((j) => !ACTIVE.has(j.state)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    for (const job of settled.slice(MAX_SETTLED)) delete state.jobs[job.cid]
  }

  const configured = async () => {
    const config = await pinataConfig()
    return config?.enabled && config?.jwt ? config : null
  }

  // The saved capability answer, when it was given for the key configured now
  const capabilityFor = (state, config) => (config && state.capability?.key === keyOf(config.jwt) ? state.capability : null)

  const status = async () => {
    const config = await configured()
    const state = await read()
    const capability = capabilityFor(state, config)
    const jobs = Object.values(state.jobs).sort((a, b) => b.requestedAt.localeCompare(a.requestedAt))
    return {
      configured: Boolean(config),
      reason: config ? null : subject.notConfigured,
      capability: capability
        ? { supported: capability.supported, api: capability.api, reason: capability.supported ? null : capability.rejected ? KEY_REJECTED : subject.unsupported, checkedAt: capability.checkedAt }
        : { supported: null, api: null, reason: null, checkedAt: null },
      jobs
    }
  }

  const heldRecord = async (cid) => {
    const entry = typeof cid === 'string' ? (await store.list({ root: cid })).find((e) => e.cid === cid) : null
    return entry ? { kind: entry.kind, source: sourceOf(entry.origin) } : null
  }
  const held = lookup ?? heldRecord

  /**
   * Ask Pinata to pin a held record by its CID. Resolves { job, reused }: reused when a job for it is already active
   * or pinned. 400 for anything but a record CID, 404 when the record is not held, 409 when Pinata is not set up,
   * refuses the JWT, or the plan or key does not support pinning by CID, 502 when Pinata's answer is none of these.
   * One ask per CID at a time: a second click while Pinata answers the first waits for it and reuses its job.
   */
  const asking = new Map()
  const pin = (cid) => {
    if (asking.has(cid)) return asking.get(cid).then(({ job }) => ({ job, reused: true }))
    const run = pinOnce(cid).finally(() => asking.delete(cid))
    asking.set(cid, run)
    return run
  }

  const pinOnce = async (cid) => {
    if (!subject.isCid(cid)) throw new HttpError(400, subject.notCid)
    const entry = await held(cid)
    if (!entry) throw new HttpError(404, subject.notHeld)
    const config = await configured()
    if (!config) throw new HttpError(409, subject.notConfigured)
    const state = await read()
    const existing = state.jobs[cid]
    if (existing && (ACTIVE.has(existing.state) || existing.state === 'pinned')) return { job: existing, reused: true }

    const reach = await reachability().catch(() => ({ status: 'unknown', message: null, hostNodes: [] }))
    const known = capabilityFor(state, config)
    // A key known to work only on the legacy API skips v3; any other (unknown, refused before) tries both again
    const apis = known?.supported && known.api === 'legacy' ? ['legacy'] : ['v3', 'legacy']
    const result = await pinata.submit(cid, {
      apis,
      name: subject.pinName(cid),
      keyvalues: { source: 'void-server', kind: entry.kind },
      hostNodes: reach.hostNodes ?? []
    }).catch((err) => {
      throw new HttpError(502, `Pinata did not take the pin: ${err.message}`)
    })
    const at = iso(now())
    const key = keyOf(config.jwt)

    // A 401 from every API is a bad key, not a plan answer: for records nothing is saved. A subject that pins on its
    // own (rememberRejectedKey) keeps it as this key's answer, so it is not asked again until Try again; a new key
    // starts unknown either way
    if (!result.accepted && result.refusals.every((r) => r.status === 401)) {
      console.log(`☁️ Pinata refused the JWT while pinning ${cid} (401)`)
      if (subject.rememberRejectedKey) {
        await update((s) => {
          s.capability = { key, supported: false, rejected: true, api: null, checkedAt: at, refusals: result.refusals }
        })
      }
      throw new HttpError(409, KEY_REJECTED)
    }
    if (!result.accepted) {
      await update((s) => {
        s.capability = { key, supported: false, api: null, checkedAt: at, refusals: result.refusals }
      })
      console.log(`☁️ Pinata refused pinning ${cid} by CID: ${result.refusals.map((r) => `${r.api} ${r.status}`).join(', ')}`)
      throw new HttpError(409, subject.unsupported)
    }

    const { state: jobState, error } = result.remoteStatus ? stateOf(result.remoteStatus) : { state: 'queued', error: null }
    const job = {
      cid,
      kind: entry.kind,
      source: entry.source,
      api: result.api,
      remoteId: result.remoteId,
      state: jobState,
      remoteStatus: result.remoteStatus,
      error,
      requestedAt: at,
      updatedAt: at,
      checkedAt: null,
      checks: 0,
      nextCheckAt: ACTIVE.has(jobState) ? iso(new Date(now().getTime() + BACKOFF_MS[0])) : null,
      attempts: (existing?.attempts ?? 0) + 1,
      reachability: { status: reach.status, message: reach.message ?? null }
    }
    await update((s) => {
      s.capability = { key, supported: true, api: result.api, checkedAt: at }
      s.jobs[cid] = job
    })
    console.log(`☁️ Asked Pinata to pin ${subject.noun} ${cid} by CID (${result.api}): ${job.state}`)
    return { job, reused: false }
  }

  const settle = async (job) => {
    const pinned = job.state === 'pinned'
    await notify({
      title: pinned ? subject.pinnedTitle : subject.failedTitle,
      body: pinned ? subject.pinnedBody(job.cid) : subject.failedBody(job),
      priority: pinned ? 'low' : 'normal',
      source: subject.notifySource,
      dedupKey: `${subject.dedupPrefix}${job.cid}`,
      link: subject.link
    }).catch((err) => console.log(`⚠️ Remote pin notification failed: ${err?.message}`))
  }

  // The wait before the next check of a job that has had `checks` checks
  const backoff = (checks) => BACKOFF_MS[Math.min(checks, BACKOFF_MS.length - 1)]
  const later = (ms) => iso(new Date(now().getTime() + ms))

  // Ask Pinata how one job is doing and save the answer. Resolves { job, outage }: the job as saved, and when the
  // check failed in a way that holds for every job (see isOutage) the wait Pinata asked for, if any
  const checkJob = async (job) => {
    let outage = null
    const answer = await pinata.check(job.cid, job.api).catch((err) => {
      if (isOutage(err)) outage = { retryAfterMs: err.retryAfterMs ?? null }
      return { failure: err.message }
    })
    const t = now()
    const next = { ...job, checkedAt: iso(t), checks: job.checks + 1 }
    if (answer.failure) {
      next.lastCheckError = answer.failure
    } else {
      delete next.lastCheckError
      if (answer.state) {
        next.state = answer.state
        next.remoteStatus = answer.remoteStatus
        next.error = answer.error
      } else if (job.state === 'pinned') {
        // Checked again after it was pinned, and Pinata holds it no more (unpinned there)
        next.state = 'failed'
        next.remoteStatus = null
        next.error = subject.gone
      }
    }
    if (ACTIVE.has(next.state) && t.getTime() - Date.parse(job.requestedAt) > GIVE_UP_MS) {
      next.state = 'failed'
      next.error = subject.gaveUp
    }
    const wait = Math.max(backoff(next.checks), Math.min(outage?.retryAfterMs ?? 0, MAX_RETRY_AFTER_MS))
    next.nextCheckAt = ACTIVE.has(next.state) ? later(wait) : null
    if (next.state !== job.state) next.updatedAt = iso(t)
    let saved = next
    await update((s) => {
      // A newer attempt for the same CID replaced this one while the check ran: keep that one
      if (s.jobs[job.cid]?.requestedAt !== job.requestedAt) {
        saved = s.jobs[job.cid] ?? null
        return
      }
      s.jobs[job.cid] = next
    })
    if (saved === next && next.state !== job.state) {
      console.log(`☁️ Remote pin of ${subject.noun} ${job.cid}: ${next.state}${next.error ? ` (${next.error})` : ''}`)
      if (!ACTIVE.has(next.state)) await settle(next)
    }
    return { job: saved, outage }
  }

  // One check per CID at a time: Check now and the scheduled run share it, so one check counts and notifies once.
  // A caller while a check runs gets its result; a later one reads the job again, with what that check saved.
  const checking = new Map()
  const checkCid = (cid, { due = null } = {}) => {
    if (checking.has(cid)) return checking.get(cid)
    const run = (async () => {
      const job = (await read()).jobs[cid]
      if (!job) return { job: null, outage: null }
      // A scheduled check of a job another check already moved on is skipped
      if (due && !(ACTIVE.has(job.state) && (!job.nextCheckAt || Date.parse(job.nextCheckAt) <= due))) return { job, outage: null, skipped: true }
      return checkJob(job)
    })().finally(() => checking.delete(cid))
    checking.set(cid, run)
    return run
  }

  /**
   * Check one job now, whatever its backoff says: an active job, or a pinned one to see whether Pinata still holds
   * it. 404 when there is none; a failed job is returned as it is.
   */
  const checkNow = async (cid) => {
    const job = (await read()).jobs[cid]
    if (!job) throw new HttpError(404, subject.noJob)
    if (job.state === 'failed') return job
    if (!(await configured())) throw new HttpError(409, subject.notConfigured)
    return (await checkCid(cid)).job
  }

  /**
   * Check the active jobs whose next check is due, oldest due first, at most MAX_CHECKS_PER_RUN. When a check finds
   * Pinata unavailable (no answer, 429, 5xx, the key refused), the run ends and every due job it did not reach waits
   * for Pinata's Retry-After, or else its own next backoff step, so an outage costs one request per run, not one per
   * job. Without Pinata set up nothing is asked.
   */
  const runDue = async ({ signal } = {}) => {
    if (!(await configured())) return { checked: 0, deferred: 0 }
    const t = now().getTime()
    const due = Object.values((await read()).jobs)
      .filter((j) => ACTIVE.has(j.state) && (!j.nextCheckAt || Date.parse(j.nextCheckAt) <= t))
      .sort((a, b) => String(a.nextCheckAt ?? '').localeCompare(String(b.nextCheckAt ?? '')))
    let checked = 0
    let outage = null
    const reached = new Set()
    for (const job of due.slice(0, MAX_CHECKS_PER_RUN)) {
      if (signal?.aborted) break
      const result = await checkCid(job.cid, { due: t })
      reached.add(job.cid)
      if (result.skipped) continue
      checked++
      if (result.outage) {
        outage = result.outage
        break
      }
    }
    let deferred = 0
    if (outage) {
      const retryAfter = Math.min(outage.retryAfterMs ?? 0, MAX_RETRY_AFTER_MS)
      await update((s) => {
        for (const { cid } of due) {
          const job = s.jobs[cid]
          if (reached.has(cid) || !job || !ACTIVE.has(job.state) || (job.nextCheckAt && Date.parse(job.nextCheckAt) > t)) continue
          job.nextCheckAt = later(Math.max(retryAfter, backoff(job.checks + 1)))
          deferred++
        }
      })
      console.log(`⚠️ Pinata is unavailable for remote pin checks; ${deferred} due check(s) put off${outage.retryAfterMs ? ` (Retry-After ${Math.round(outage.retryAfterMs / 1000)}s)` : ''}`)
    }
    return { checked, deferred }
  }

  let jobId = null
  const start = () => {
    if (jobId) return
    jobId = getScheduler().register({
      id: subject.jobId,
      name: subject.jobName,
      owner: 'core',
      feature: subject.feature,
      schedule: { type: 'interval', everyMs: TICK_MS },
      run: (ctx) => runDue({ signal: ctx.signal })
    }).id
  }
  const stop = () => {
    if (!jobId) return
    getScheduler().unregister(jobId)
    jobId = null
  }

  return { status, pin, checkNow, runDue, start, stop }
}

// What the owner is told about reaching a record: Pinata fetches it from this node or a peer that mirrors it
const RECORD_REACH = Object.freeze({
  public: 'Pinata fetches the record from the IPFS network. Your node is publicly reachable: keep it online until the pin lands (Pinata searches for up to a day).',
  private: 'Pinata fetches the record from the IPFS network, so a node holding it must be reachable until the pin lands (Pinata searches for up to a day). Your IPFS node is not publicly reachable, so the pin lands only if a peer that mirrors the record is. Forward port 4001 (TCP and UDP) to this node, or keep a reachable mirror online.'
})

// This node's reachability for Pinata: the NAT check's status, what the owner should know (`messages`: what to say
// when it is publicly reachable and when not), and the node's public addresses as host nodes (only when it is
// publicly reachable: an address Pinata cannot reach fails the job)
const nodeReachability = async (messages = RECORD_REACH) => {
  const ipfsService = require('../../ipfs-service')
  const node = await ipfsService.checkDaemon({ timeout: 5000 }).catch(() => null)
  const nat = node ? await ipfsService.checkNatStatus().catch(() => null) : null
  const status = nat?.status ?? (node ? 'unknown' : 'offline')
  const withPeer = (addr) => (addr.includes('/p2p/') || !node?.peerId ? addr : `${addr}/p2p/${node.peerId}`)
  const hostNodes = status === 'public' ? nat.publicAddrs.map(withPeer) : []
  const message = status === 'public' ? messages.public : messages.private
  return { status, message, hostNodes }
}

let shared = null
const getRemotePins = () => {
  if (shared) return shared
  const ipfsService = require('../../ipfs-service')
  const { getRecordStore } = require('./record-store')
  const { getNotifications } = require('../../notifications')
  shared = createRemotePins({
    store: getRecordStore(),
    pinataConfig: async () => (await ipfsService.loadConfig()).pinata ?? {},
    reachability: () => nodeReachability(),
    notify: (notification) => getNotifications().notify(notification)
  })
  return shared
}

// Shutdown hook: removes the job without creating the service
const stop = () => shared?.stop()

module.exports = { createRemotePins, getRemotePins, stop, nodeReachability, RECORD_SUBJECT, BACKOFF_MS, MAX_CHECKS_PER_RUN, UNSUPPORTED, NOT_CONFIGURED, KEY_REJECTED }
