// Remote pins of held records: ask Pinata to pin a record this server holds under its own CID (pin by CID, never a
// re-upload, which would give it another CID), then follow the job until Pinata holds it or gives up.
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
const { createPinataPinByCid, stateOf } = require('./pinata-pin-by-cid')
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

const NOT_CONFIGURED = 'Pinata is not set up. Turn it on and add a JWT on the IPFS page to pin records remotely.'
const UNSUPPORTED = 'This Pinata plan or API key does not support pinning by CID. It needs a paid Pinata plan and a key allowed to pin by CID (scope org:files:write, or the legacy pinByHash endpoint). Records are never re-uploaded instead: that would give them another CID.'
const NOT_HELD = 'This server does not hold a record with this CID.'
const NO_JOB = 'No remote pin of this record was asked for.'
const GAVE_UP = 'Pinata did not pin the record within a day. Make sure a node holding it is reachable, then try again.'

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
 * @param {object} options.store the record store (list)
 * @param {() => Promise<{ enabled, jwt }>} options.pinataConfig the Pinata settings from ipfs.json
 * @param {object} [options.client] { submit, check } (createPinataPinByCid); built from pinataConfig when absent
 * @param {() => Promise<{ status, message, hostNodes }>} options.reachability whether this node can serve the record
 * @param {(notification) => Promise} options.notify the notification center
 * @param {string} [options.file] where jobs and the capability answer are saved
 */
const createRemotePins = ({ store, pinataConfig, client, reachability, notify, file = dataPath('federation', 'record-remote-pins.json'), now = () => new Date() }) => {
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
      reason: config ? null : NOT_CONFIGURED,
      capability: capability
        ? { supported: capability.supported, api: capability.api, reason: capability.supported ? null : UNSUPPORTED, checkedAt: capability.checkedAt }
        : { supported: null, api: null, reason: null, checkedAt: null },
      jobs
    }
  }

  const held = async (cid) => (typeof cid === 'string' ? (await store.list({ root: cid })).find((e) => e.cid === cid) ?? null : null)

  /**
   * Ask Pinata to pin a held record by its CID. Resolves { job, reused }: reused when a job for it is already active
   * or pinned. 400 for anything but a record CID, 404 when the record is not held, 409 when Pinata is not set up or
   * the plan or key does not support pinning by CID, 502 when Pinata's answer is neither.
   */
  // One ask per CID at a time: a second click while Pinata answers the first waits for it and reuses its job
  const asking = new Map()
  const pin = (cid) => {
    if (asking.has(cid)) return asking.get(cid).then(({ job }) => ({ job, reused: true }))
    const run = pinOnce(cid).finally(() => asking.delete(cid))
    asking.set(cid, run)
    return run
  }

  const pinOnce = async (cid) => {
    if (!isRecordCid(cid)) throw new HttpError(400, 'Not a record CID')
    const entry = await held(cid)
    if (!entry) throw new HttpError(404, NOT_HELD)
    const config = await configured()
    if (!config) throw new HttpError(409, NOT_CONFIGURED)
    const state = await read()
    const existing = state.jobs[cid]
    if (existing && (ACTIVE.has(existing.state) || existing.state === 'pinned')) return { job: existing, reused: true }

    const reach = await reachability().catch(() => ({ status: 'unknown', message: null, hostNodes: [] }))
    const known = capabilityFor(state, config)
    // A key known to work only on the legacy API skips v3; any other (unknown, refused before) tries both again
    const apis = known?.supported && known.api === 'legacy' ? ['legacy'] : ['v3', 'legacy']
    const result = await pinata.submit(cid, {
      apis,
      name: `void-record-${cid}`,
      keyvalues: { source: 'void-server', kind: entry.kind },
      hostNodes: reach.hostNodes ?? []
    }).catch((err) => {
      throw new HttpError(502, `Pinata did not take the pin: ${err.message}`)
    })
    const at = iso(now())
    const key = keyOf(config.jwt)

    if (!result.accepted) {
      await update((s) => {
        s.capability = { key, supported: false, api: null, checkedAt: at, refusals: result.refusals }
      })
      console.log(`☁️ Pinata refused pinning ${cid} by CID: ${result.refusals.map((r) => `${r.api} ${r.status}`).join(', ')}`)
      throw new HttpError(409, UNSUPPORTED)
    }

    const { state: jobState, error } = result.remoteStatus ? stateOf(result.remoteStatus) : { state: 'queued', error: null }
    const job = {
      cid,
      kind: entry.kind,
      source: sourceOf(entry.origin),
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
    console.log(`☁️ Asked Pinata to pin record ${cid} by CID (${result.api}): ${job.state}`)
    return { job, reused: false }
  }

  const settle = async (job) => {
    const pinned = job.state === 'pinned'
    await notify({
      title: pinned ? 'Record pinned on Pinata' : 'Remote pin of a record failed',
      body: pinned ? `Pinata now holds record ${job.cid} under the same CID.` : `Record ${job.cid}: ${job.error}`,
      priority: pinned ? 'low' : 'normal',
      source: 'core:records',
      dedupKey: `record-remote-pin-${job.cid}`,
      link: '/federation?tab=records'
    }).catch((err) => console.log(`⚠️ Remote pin notification failed: ${err?.message}`))
  }

  // Ask Pinata how one active job is doing and save the answer; resolves the job as saved
  const checkJob = async (job) => {
    const answer = await pinata.check(job.cid, job.api).catch((err) => ({ failure: err.message }))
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
      }
    }
    if (ACTIVE.has(next.state) && t.getTime() - Date.parse(job.requestedAt) > GIVE_UP_MS) {
      next.state = 'failed'
      next.error = GAVE_UP
    }
    next.nextCheckAt = ACTIVE.has(next.state) ? iso(new Date(t.getTime() + BACKOFF_MS[Math.min(next.checks, BACKOFF_MS.length - 1)])) : null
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
      console.log(`☁️ Remote pin of record ${job.cid}: ${next.state}${next.error ? ` (${next.error})` : ''}`)
      if (!ACTIVE.has(next.state)) await settle(next)
    }
    return saved
  }

  /** Check one job now, whatever its backoff says. 404 when there is none; a settled job is returned as it is. */
  const checkNow = async (cid) => {
    const job = (await read()).jobs[cid]
    if (!job) throw new HttpError(404, NO_JOB)
    if (!ACTIVE.has(job.state)) return job
    if (!(await configured())) throw new HttpError(409, NOT_CONFIGURED)
    return checkJob(job)
  }

  /** Check every active job whose next check is due. Without Pinata set up nothing is asked. */
  const runDue = async ({ signal } = {}) => {
    if (!(await configured())) return { checked: 0 }
    const t = now().getTime()
    const due = Object.values((await read()).jobs).filter((j) => ACTIVE.has(j.state) && (!j.nextCheckAt || Date.parse(j.nextCheckAt) <= t))
    let checked = 0
    for (const job of due) {
      if (signal?.aborted) break
      await checkJob(job)
      checked++
    }
    return { checked }
  }

  let jobId = null
  const start = () => {
    if (jobId) return
    jobId = getScheduler().register({
      id: JOB_ID,
      name: 'Check remote pins of records',
      owner: 'core',
      feature: 'federation',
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

// This node's reachability for Pinata: the NAT check's status, what the owner should know, and the node's public
// addresses as host nodes (only when it is publicly reachable: an address Pinata cannot reach fails the job)
const nodeReachability = async () => {
  const ipfsService = require('../../ipfs-service')
  const node = await ipfsService.checkDaemon({ timeout: 5000 }).catch(() => null)
  const nat = node ? await ipfsService.checkNatStatus().catch(() => null) : null
  const status = nat?.status ?? (node ? 'unknown' : 'offline')
  const withPeer = (addr) => (addr.includes('/p2p/') || !node?.peerId ? addr : `${addr}/p2p/${node.peerId}`)
  const hostNodes = status === 'public' ? nat.publicAddrs.map(withPeer) : []
  const message = status === 'public'
    ? 'Pinata fetches the record from the IPFS network. Your node is publicly reachable: keep it online until the pin lands (Pinata searches for up to a day).'
    : 'Pinata fetches the record from the IPFS network, so a node holding it must be reachable until the pin lands (Pinata searches for up to a day). Your IPFS node is not publicly reachable, so the pin lands only if a peer that mirrors the record is. Forward port 4001 (TCP and UDP) to this node, or keep a reachable mirror online.'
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
    reachability: nodeReachability,
    notify: (notification) => getNotifications().notify(notification)
  })
  return shared
}

// Shutdown hook: removes the job without creating the service
const stop = () => shared?.stop()

module.exports = { createRemotePins, getRemotePins, stop, BACKOFF_MS, UNSUPPORTED, NOT_CONFIGURED }
