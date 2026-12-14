// Pinata's pin-by-CID protocol: ask Pinata to fetch a CID from the IPFS network and pin it under that same CID,
// then ask how the job is doing. Nothing is uploaded, so the CID cannot change (the re-upload path in ipfs-service
// does change it, which is why records never use that one).
//
// Two APIs, tried in this order (ADR 0016):
// - v3, current: POST /v3/files/public/pin_by_cid (key scope org:files:write); the queue at
//   GET /v3/files/public/pin_by_cid?cid= and the pinned file at GET /v3/files/public?cid= (org:files:read).
// - legacy: POST /pinning/pinByHash; the queue at GET /pinning/pinJobs?ipfs_pin_hash= and the pinned file at
//   GET /data/pinList?cid=&status=pinned. Used when the key is refused on v3 (a key scoped to legacy endpoints).
// Pinata offers pinning by CID only on paid plans: a plan without it, or a key without either scope, is refused on
// both, and that is reported as unsupported rather than worked around.
const httpClient = require('../../../lib/http-client')

const PINATA_API = 'https://api.pinata.cloud'
const TIMEOUT_MS = 30000
// Pinata takes up to five host nodes
const MAX_HOST_NODES = 5

// Pinata's queue statuses mapped to the job's state. Meanings from Pinata's pinning docs.
const QUEUED = new Set(['prechecking', 'backfilled'])
const SEARCHING = new Set(['searching', 'retrieving', 'retreiving'])
const FAILED = {
  expired: 'Pinata could not find the record on the IPFS network within a day of searching.',
  over_free_limit: 'Pinning it would put the Pinata account over its plan limit.',
  over_max_size: 'Pinata says the object is too large to pin.',
  invalid_object: 'Pinata could not read the object.',
  bad_host_node: 'A host node given to Pinata was invalid or unreachable.'
}

// A refusal of the key itself (not authorised, plan or scope): the next API may still accept it
const REFUSED = new Set([401, 402, 403])

const messageOf = (data) => {
  if (!data || typeof data !== 'object') return ''
  const raw = data.error?.details || data.error?.reason || data.error || data.message || data.raw || ''
  return String(typeof raw === 'object' ? JSON.stringify(raw) : raw).slice(0, 300)
}

// Retry-After in ms (seconds or an HTTP date), or null
const retryAfterOf = (headers, nowMs = Date.now()) => {
  const raw = headers?.['retry-after']
  if (!raw) return null
  const seconds = Number(raw)
  const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(raw) - nowMs
  return Number.isFinite(ms) && ms > 0 ? ms : null
}

// An answer that is not 2xx: `status` and, for a 429 or 503 that says so, `retryAfterMs`
const answerError = (what, res) => Object.assign(
  new Error(`Pinata ${what} answered ${res.status}${messageOf(res.data) ? `: ${messageOf(res.data)}` : ''}`),
  { status: res.status, retryAfterMs: retryAfterOf(res.headers) }
)

/**
 * Whether a failed request says Pinata (or the way to it, or the key) is unavailable for every job, not only this
 * one: no answer at all (network, timeout), rate limited, a server error, or the key refused
 */
const isOutage = (err) => !err?.status || err.status === 429 || err.status >= 500 || err.status === 401 || err.status === 403

/**
 * Map a Pinata queue status to { state, error }: queued, searching or failed (pinned is never a queue status: a
 * pinned job leaves the queue).
 */
const stateOf = (remoteStatus) => {
  if (QUEUED.has(remoteStatus)) return { state: 'queued', error: null }
  if (SEARCHING.has(remoteStatus)) return { state: 'searching', error: null }
  if (FAILED[remoteStatus]) return { state: 'failed', error: FAILED[remoteStatus] }
  // A status Pinata adds later: still in the queue, so still looking
  return { state: 'searching', error: null }
}

/**
 * @param {object} options
 * @param {() => Promise<string>} options.jwt the Pinata JWT, read when needed
 * @param {string} [options.baseUrl] Pinata's API origin (a stub server in tests)
 * @param {Function} [options.request] http-client's request (status and parsed body, never throws on a status)
 */
const createPinataPinByCid = ({ jwt, baseUrl = PINATA_API, request = httpClient.request }) => {
  const call = async (method, pathAndQuery, body) => {
    const token = await jwt()
    if (!token) throw new Error('Pinata JWT not configured')
    return request(new URL(pathAndQuery, baseUrl).toString(), {
      method,
      headers: { Authorization: `Bearer ${token}` },
      ...(body ? { body } : {}),
      timeout: TIMEOUT_MS
    })
  }

  const submitV3 = (cid, { name, keyvalues, hostNodes }) => call('POST', '/v3/files/public/pin_by_cid', {
    cid,
    name,
    keyvalues,
    ...(hostNodes.length ? { host_nodes: hostNodes } : {})
  })

  const submitLegacy = (cid, { name, keyvalues, hostNodes }) => call('POST', '/pinning/pinByHash', {
    hashToPin: cid,
    pinataMetadata: { name, keyvalues },
    ...(hostNodes.length ? { pinataOptions: { hostNodes } } : {})
  })

  const SUBMIT = {
    v3: { send: submitV3, read: (data) => ({ remoteId: data?.data?.id ?? null, remoteStatus: data?.data?.status ?? null }) },
    legacy: { send: submitLegacy, read: (data) => ({ remoteId: data?.id ?? null, remoteStatus: data?.status ?? null }) }
  }

  /**
   * Ask Pinata to pin `cid`, on the APIs in `apis` in order. Resolves { accepted: true, api, remoteId, remoteStatus }
   * from the first that takes it, or { accepted: false, refusals: [{ api, status, message }] } when every one refused
   * the key (401, 402 or 403). Any other answer rejects: the request failed, not the plan.
   */
  const submit = async (cid, { apis = ['v3', 'legacy'], name, keyvalues = {}, hostNodes = [] } = {}) => {
    const refusals = []
    const nodes = hostNodes.slice(0, MAX_HOST_NODES)
    for (const api of apis) {
      const res = await SUBMIT[api].send(cid, { name, keyvalues, hostNodes: nodes })
      if (res.ok) return { accepted: true, api, ...SUBMIT[api].read(res.data) }
      if (!REFUSED.has(res.status)) throw answerError(`pin by CID (${api})`, res)
      refusals.push({ api, status: res.status, message: messageOf(res.data) })
    }
    return { accepted: false, refusals }
  }

  const queueV3 = async (cid) => {
    const res = await call('GET', `/v3/files/public/pin_by_cid?cid=${encodeURIComponent(cid)}&limit=10`)
    if (!res.ok) throw answerError('pin queue (v3)', res)
    return (res.data?.data?.jobs ?? []).find((j) => j.cid === cid) ?? null
  }

  const pinnedV3 = async (cid) => {
    const res = await call('GET', `/v3/files/public?cid=${encodeURIComponent(cid)}&limit=1`)
    if (!res.ok) throw answerError('file list (v3)', res)
    return (res.data?.data?.files ?? []).some((f) => f.cid === cid)
  }

  const queueLegacy = async (cid) => {
    const res = await call('GET', `/pinning/pinJobs?ipfs_pin_hash=${encodeURIComponent(cid)}&limit=10`)
    if (!res.ok) throw answerError('pin jobs (legacy)', res)
    return (res.data?.rows ?? []).find((j) => j.ipfs_pin_hash === cid) ?? null
  }

  const pinnedLegacy = async (cid) => {
    const res = await call('GET', `/data/pinList?cid=${encodeURIComponent(cid)}&status=pinned&pageLimit=1`)
    if (!res.ok) throw answerError('pin list (legacy)', res)
    return (res.data?.rows ?? []).some((r) => r.ipfs_pin_hash === cid)
  }

  const CHECK = { v3: { queue: queueV3, pinned: pinnedV3 }, legacy: { queue: queueLegacy, pinned: pinnedLegacy } }

  /**
   * How the pin of `cid` is doing on `api`: { state: 'pinned' } once Pinata holds it, the queue job's state and raw
   * status while it is queued, or { state: null } when it is in neither (between the two, or gone without a trace).
   */
  const check = async (cid, api) => {
    // The file list first: a job that finished between the two reads is then seen as pinned, not as missing
    if (await CHECK[api].pinned(cid)) return { state: 'pinned', remoteStatus: 'pinned', error: null }
    const job = await CHECK[api].queue(cid)
    if (job) return { ...stateOf(job.status), remoteStatus: job.status }
    return { state: null, remoteStatus: null, error: null }
  }

  return { submit, check }
}

module.exports = { createPinataPinByCid, stateOf, isOutage, retryAfterOf }
