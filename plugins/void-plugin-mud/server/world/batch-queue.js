// Background batch generation into the staging area. The owner queues up to 10 requests at a time (at
// most `maxPending` waiting or running); they run one at a time, oldest first. The queue lives on disk as
// the staging entries' statuses, so it survives a restart: start() puts entries that were running back in
// the queue and carries on. stop() abandons the running generation (its result is never written) and the
// entry runs again on the next start().
const { HttpError, assertSafeId } = require('../lib/json-store')

const SIZES = ['small', 'medium', 'large', 'xl']
const MAX_BATCH = 10
const ROOMS = { min: 3, max: 30, fallback: 10 }
const REQUEST_KEYS = ['theme', 'size', 'seed', 'roomCount', 'replaceMapId']
const MAX_SEED = 2 ** 31 - 1

const bad = (message) => new HttpError(400, message)

/**
 * Checks a batch of generation requests and fills in defaults; seeds left out count up from now().
 * @returns {{ theme: string, size: string, seed: number, roomCount: number, replaceMapId: string|null }[]}
 */
const normalizeRequests = (requests, now = Date.now) => {
  if (!Array.isArray(requests) || !requests.length || requests.length > MAX_BATCH) throw bad(`requests must be a list of 1 to ${MAX_BATCH} entries`)
  const base = now() % MAX_SEED
  return requests.map((request, i) => {
    const at = `requests[${i}]`
    if (!request || typeof request !== 'object' || Array.isArray(request)) throw bad(`${at} must be an object`)
    const unknown = Object.keys(request).find(key => !REQUEST_KEYS.includes(key))
    if (unknown) throw bad(`${at}: unknown key ${unknown}`)
    const { theme, size = 'medium', seed = base + i, roomCount = ROOMS.fallback, replaceMapId = null } = request
    assertSafeId(theme, `${at}.theme`)
    if (!SIZES.includes(size)) throw bad(`${at}.size must be one of ${SIZES.join(', ')}`)
    if (!Number.isInteger(seed) || seed < 0 || seed > MAX_SEED) throw bad(`${at}.seed must be an integer from 0 to ${MAX_SEED}`)
    if (!Number.isInteger(roomCount) || roomCount < ROOMS.min || roomCount > ROOMS.max) throw bad(`${at}.roomCount must be an integer from ${ROOMS.min} to ${ROOMS.max}`)
    if (replaceMapId !== null) assertSafeId(replaceMapId, `${at}.replaceMapId`)
    return { theme, size, seed, roomCount, replaceMapId }
  })
}

/**
 * @param {object} deps
 * @param {object} deps.store - staging store
 * @param {(entry: object, opts: { signal: AbortSignal }) => Promise<object>} deps.generate - staged world for an entry
 * @param {(world: object) => Promise<object>} deps.validate - world validator report for a staged world
 * @param {(request: object) => Promise<void>} [deps.checkRequest] - rejects a request before anything is queued
 */
const createBatchQueue = ({ store, generate, validate, checkRequest = async () => {}, log, maxPending = 20, now = Date.now }) => {
  let started = false
  let draining = null
  let current = null

  const pendingCount = async () => (await store.list()).filter(e => e.status === 'queued' || e.status === 'running').length

  const runEntry = async (entry) => {
    const controller = new AbortController()
    current = { id: entry.id, controller }
    await store.update(entry.id, { status: 'running', startedAt: new Date().toISOString(), error: null })
    log.info(`🏗️ Generating staged world ${entry.id} (${entry.request.theme}, seed ${entry.request.seed})`)
    const outcome = await generate(entry, { signal: controller.signal })
      .then(async world => ({ world, report: await validate(world) }), error => ({ error }))
    current = null
    if (controller.signal.aborted) return
    if (outcome.error) {
      log.warn(`⚠️ Staged world ${entry.id} failed: ${outcome.error.message}`)
      await store.update(entry.id, { status: 'failed', finishedAt: new Date().toISOString(), error: String(outcome.error.message).slice(0, 500) })
      return
    }
    const saved = await store.saveResult(entry.id, outcome.world, outcome.report)
    log.info(`✅ Staged world ${entry.id} ready: ${saved.summary.rooms} rooms, ${saved.summary.errors} errors, ${saved.summary.warnings} warnings`)
  }

  // Runs queued entries oldest first until none is left or the queue is stopped
  const drain = async () => {
    for (;;) {
      const next = started && (await store.list()).find(e => e.status === 'queued')
      if (!next) return
      // An entry discarded meanwhile, or a write that fails, must not stop the queue
      await runEntry(next).catch(err => log.error(`❌ Staged world ${next.id}: ${err.message}`))
    }
  }

  // Starts draining, or asks the running drain to look again when it is done
  let again = false
  const kick = () => {
    if (!started) return
    if (draining) {
      again = true
      return
    }
    again = false
    draining = drain()
      .catch(err => log.error(`❌ Staging queue: ${err.message}`))
      .finally(() => {
        draining = null
        if (again) kick()
      })
  }

  /** Entries that were running when the server stopped go back in the queue; then the queue runs. */
  const start = async () => {
    if (started) return
    for (const entry of await store.list()) {
      if (entry.status === 'running') await store.update(entry.id, { status: 'queued', startedAt: null })
    }
    started = true
    kick()
  }

  const stop = async () => {
    started = false
    current?.controller.abort()
    current = null
  }

  const enqueue = async (requests) => {
    const normalized = normalizeRequests(requests, now)
    for (const request of normalized) await checkRequest(request)
    const waiting = await pendingCount()
    if (waiting + normalized.length > maxPending) {
      throw new HttpError(429, `Generation queue is full (${waiting} of ${maxPending} pending); wait for some to finish`)
    }
    const entries = []
    for (const request of normalized) entries.push(await store.create(request))
    kick()
    return entries
  }

  // The pending count is read from the entries, so it can never disagree with them: a finished, failed,
  // discarded or recovered entry changes the count in the same write that changes its status
  const status = async () => ({ running: current?.id || null, pending: await pendingCount(), max: maxPending })

  return { start, stop, enqueue, status }
}

module.exports = { createBatchQueue, normalizeRequests, MAX_SEED }
