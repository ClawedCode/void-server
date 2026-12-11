// Image generation: the owner's settings (data/imagegen/config.json), adapter health, a one-at-a-time job queue and
// the gallery store. Each request is checked against the adapter's paramSpec with the owner's defaults, audited with
// the prompt's length and hash (never its text) and run as a job whose status goes to owner sockets as
// "imagegen:job" (no prompt text in events either). One job runs at a time; up to maxQueue wait; more is a 429.
const crypto = require('crypto')
const path = require('path')
const { DATA_DIR } = require('../../utils/data-dir')
const { readJson, updateJson } = require('../../lib/atomic-json')
const { HttpError } = require('../../lib/http-error')
const { scrub } = require('../../lib/scrub')
const { broadcastToOwner } = require('../../utils/broadcast')
const { ADAPTERS, getAdapter } = require('./adapters')
const { isPlainObject } = require('./adapters/shared')
const { validateParams } = require('./params')
const { createImageStore } = require('./store')
const { configFile } = require('./detect')
const { createTtlCache } = require('../../lib/ttl-cache')
const { createSerialQueue } = require('../../lib/serial-queue')

const CONFIG_VERSION = 1
const DEFAULT_MAX_QUEUE = 3
const HEALTH_TIMEOUT_MS = 4000
// Listing adapters must not call a paid API on every page load; a settings change gets a fresh check
const HEALTH_TTL_MS = 30_000
const UNHEALTHY_TTL_MS = 5_000
const KEEP_FINISHED_JOBS = 50
const FEATURE_ID = 'imagegen'

const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex')

const createImagegenService = ({
  dataDir = DATA_DIR,
  adapters = ADAPTERS,
  secrets = require('../secrets-service'),
  audit = require('../audit-log'),
  broadcast = broadcastToOwner,
  isEnabled = () => require('../feature-registry').getFeatureRegistry().isEnabled(FEATURE_ID),
  maxQueue = DEFAULT_MAX_QUEUE,
  log = (line) => console.log(line)
} = {}) => {
  const file = configFile(dataDir)
  const store = createImageStore({ dir: path.join(dataDir, 'imagegen', 'images') })

  // ---- settings ----

  // A stored adapter section that no longer validates (hand-edited) is read as switched off, with a log line.
  const adapterConfig = (adapter, raw) => {
    try {
      return adapter.validateConfig(raw)
    } catch (err) {
      log(`⚠️ Image generation: stored ${adapter.id} settings are invalid (${err.message}); treating it as off`)
      return adapter.validateConfig({})
    }
  }

  const normalize = (stored) => ({
    version: CONFIG_VERSION,
    defaultAdapter: typeof stored?.defaultAdapter === 'string' && stored?.adapters?.[stored.defaultAdapter]?.enabled ? stored.defaultAdapter : null,
    adapters: Object.fromEntries(adapters.map(a => [a.id, adapterConfig(a, stored?.adapters?.[a.id])]))
  })

  const getConfig = async () => normalize(await readJson(file, {}))

  const effectiveDefault = (config) => config.defaultAdapter || adapters.find(a => config.adapters[a.id].enabled)?.id || null

  // input: { defaultAdapter?, adapters?: { <id>: settings } }. Listed adapters are replaced, others kept.
  const saveConfig = async (input) => {
    if (!isPlainObject(input)) throw new HttpError(400, 'Settings must be an object')
    const unknownKey = Object.keys(input).find(k => k !== 'defaultAdapter' && k !== 'adapters')
    if (unknownKey) throw new HttpError(400, `Unknown setting: ${unknownKey}`)
    if (input.adapters !== undefined && !isPlainObject(input.adapters)) throw new HttpError(400, 'adapters must be an object')
    const updates = Object.entries(input.adapters || {}).map(([id, raw]) => {
      const adapter = getAdapter(id, adapters)
      if (!adapter) throw new HttpError(400, `Unknown adapter: ${id}`)
      return [id, adapter.validateConfig(raw)]
    })

    let changed = []
    const saved = await updateJson(file, {}, (stored) => {
      const current = normalize(stored)
      const next = { ...current.adapters, ...Object.fromEntries(updates) }
      changed = updates.map(([id]) => id).filter(id => JSON.stringify(current.adapters[id]) !== JSON.stringify(next[id]))
      const isOn = (id) => typeof id === 'string' && Object.hasOwn(next, id) && next[id].enabled
      if (input.defaultAdapter !== undefined && input.defaultAdapter !== null && !isOn(input.defaultAdapter)) {
        throw new HttpError(400, 'defaultAdapter must name an enabled adapter')
      }
      // A default that was switched off stops being the default.
      const wanted = input.defaultAdapter !== undefined ? input.defaultAdapter : current.defaultAdapter
      return { version: CONFIG_VERSION, defaultAdapter: isOn(wanted) ? wanted : null, adapters: next }
    })
    return { config: saved, changed }
  }

  // ---- adapters and health ----

  const healthCache = createTtlCache({ maxSize: 50 })
  const checkHealth = (adapter, settings) =>
    healthCache.getOrSet(`${adapter.id}:${sha256(JSON.stringify(settings))}`, (health) => (health?.ok ? HEALTH_TTL_MS : UNHEALTHY_TTL_MS), () =>
      adapter.checkHealth(settings, { signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS), secrets }))

  const listAdapters = async () => {
    const config = await getConfig()
    const list = await Promise.all(adapters.map(async (adapter) => {
      const settings = config.adapters[adapter.id]
      const health = settings.enabled ? await checkHealth(adapter, settings) : null
      return {
        id: adapter.id,
        label: adapter.label,
        kind: adapter.kind,
        paramSpec: adapter.paramSpec,
        sizes: adapter.sizes || null,
        enabled: settings.enabled,
        defaults: settings.defaults,
        health
      }
    }))
    return { adapters: list, defaultAdapter: effectiveDefault(config) }
  }

  // ---- jobs ----

  // What leaves the service (routes, sockets): no prompt, no parameters, no image bytes.
  const publicJob = (job) => ({
    id: job.id,
    adapter: job.adapter,
    source: job.source,
    status: job.status,
    count: job.count,
    position: job.status === 'queued' ? queue.position(job) : 0,
    createdAt: job.createdAt,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt,
    images: job.records.map(r => ({ id: r.id, mime: r.mime, seed: r.seed ?? null })),
    error: job.error,
    kind: job.kind
  })

  const emit = (job) => broadcast('imagegen:job', publicJob(job))

  const sidecarFor = (job, image, meta) => {
    const { prompt, negativePrompt, seed, initImage, ...params } = job.params
    return {
      adapter: job.adapter,
      model: meta?.model ?? job.settings.model ?? null,
      prompt,
      ...(negativePrompt !== undefined && { negativePrompt }),
      seed: image.seed ?? seed ?? null,
      params,
      ...(initImage && { initImage: { mime: initImage.mime, sha256: sha256(initImage.buffer) } }),
      jobId: job.id,
      source: job.source
    }
  }

  const finish = (job) => {
    job.finishedAt = new Date().toISOString()
    job.params = null
    emit(job)
    job.resolve(job)
  }

  // Never rejects: a failure is recorded on the job
  const run = (job) => {
    // Everyone still waiting moved up one place
    queue.waiting().forEach(emit)
    job.status = 'running'
    job.startedAt = new Date().toISOString()
    emit(job)
    const adapter = getAdapter(job.adapter, adapters)
    const started = Date.now()
    return Promise.resolve()
      .then(() => adapter.generate(job.params, { signal: AbortSignal.timeout(job.settings.timeoutMs), config: job.settings, secrets }))
      .then(async (result) => {
        for (const image of result.images.slice(0, job.count)) {
          job.records.push(await store.save(image.buffer, sidecarFor(job, image, result.meta)))
        }
        job.status = 'done'
        log(`🎨 Image job ${job.id}: ${job.records.length} image(s) from ${job.adapter} in ${((Date.now() - started) / 1000).toFixed(1)}s`)
      })
      .catch((err) => {
        job.status = 'failed'
        job.error = scrub(err?.message || String(err))
        job.kind = err?.kind || 'unknown'
        log(`❌ Image job ${job.id} (${job.adapter}) failed [${job.kind}]: ${job.error}`)
      })
      .finally(() => finish(job))
  }

  // The running job does not count toward maxQueue; the newest finished jobs (done or failed) stay listed
  const queue = createSerialQueue({
    run,
    maxPending: maxQueue,
    countRunning: false,
    keep: { when: (job) => job.finishedAt, max: KEEP_FINISHED_JOBS }
  })

  /**
   * Queues a generation. body: { adapter?, prompt, ...params }. Resolves the queued job (public view).
   * @param {object} options { req: the request or { auditActor } for the audit entry, source: 'owner' | 'plugin:<name>' }
   */
  const submit = async (body, { req = null, source = 'owner' } = {}) => {
    if (!isEnabled()) throw new HttpError(503, 'Image generation is turned off (Settings › Features)')
    if (!isPlainObject(body)) throw new HttpError(400, 'The request must be an object')
    const { adapter: requested, ...input } = body
    const config = await getConfig()
    const id = requested ?? effectiveDefault(config)
    if (!id) throw new HttpError(409, 'No image generator is enabled: set one up in Settings › Image generation')
    const adapter = typeof id === 'string' ? getAdapter(id, adapters) : null
    if (!adapter) throw new HttpError(400, `Unknown adapter: ${id}`)
    const settings = config.adapters[adapter.id]
    if (!settings.enabled) throw new HttpError(409, `${adapter.label} is not enabled (Settings › Image generation)`)
    const params = validateParams(input, adapter, { defaults: settings.defaults })
    if (queue.isFull()) throw new HttpError(429, `Image generation is busy (${queue.waiting().length} waiting); try again when a job finishes`)

    const job = {
      id: `job-${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}`,
      adapter: adapter.id,
      source,
      status: 'queued',
      count: params.count,
      createdAt: new Date().toISOString(),
      startedAt: null,
      finishedAt: null,
      records: [],
      error: null,
      kind: null,
      params,
      settings
    }
    job.done = new Promise(resolve => { job.resolve = resolve })
    queue.add(job)
    audit.record(req, 'imagegen.generate', job.id, {
      adapter: adapter.id,
      count: params.count,
      width: params.width,
      height: params.height,
      img2img: Boolean(params.initImage),
      promptLength: params.prompt.length,
      promptSha256: sha256(params.prompt).slice(0, 16)
    })
    emit(job)
    queue.pump()
    return publicJob(job)
  }

  const getJob = (id) => (queue.jobs.has(id) ? publicJob(queue.jobs.get(id)) : null)

  // Resolves { job, records } once the job has finished (done or failed).
  const waitFor = async (id) => {
    const job = queue.jobs.get(id)
    if (!job) throw new HttpError(404, 'Job not found')
    await job.done
    return { job: publicJob(job), records: job.records }
  }

  return { getConfig, saveConfig, listAdapters, submit, getJob, waitFor, images: store }
}

let instance = null
const getImagegenService = () => {
  if (!instance) instance = createImagegenService()
  return instance
}

module.exports = { createImagegenService, getImagegenService }
