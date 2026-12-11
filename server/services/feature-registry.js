/**
 * Feature registry
 *
 * Optional parts of void-server that the owner can switch off in Settings › Features. Whether a
 * feature is on resolves, in order, from:
 *   1. a stored override in data/config/features.json ({ version: 1, overrides: { <id>: bool } }),
 *   2. auto-detection, where a feature has a cheap and honest check (detect() returns
 *      { enabled, reason } or null when it has no opinion),
 *   3. the feature's default (on, except image generation, which is off until a generator is set up).
 * A feature required by the current run mode (federation and the wallet on a bootstrap/lite node)
 * is locked on and refuses overrides.
 *
 * Turning a feature off hides its pages, suspends its scheduler jobs, answers its API routes with
 * 404 { success: false, error: 'Feature disabled' } (middleware/feature-gate.js) and shows its
 * health row as disabled. Nothing here ever touches a feature's data: switching it back on brings
 * everything back as it was.
 */
const fs = require('fs')
const path = require('path')
const { DATA_DIR, dataPath } = require('../utils/data-dir')
const { readJsonSync, writeJsonAtomic, withLock } = require('../lib/atomic-json')
const { HttpError } = require('../lib/http-error')
const { hasEnabledAdapter } = require('./imagegen/detect')

const FILE_VERSION = 1
const MAX_SCAN_DEPTH = 4

// The shipped optional features. `routes` are API path prefixes the gate blocks while the feature
// is off (a path may need several features); `dataPaths` (relative to data/) are what the owner
// would lose sight of, used only to ask before switching off. Core subsystems the rest of the app
// is built on (chat, prompts, memories, AI, backups, logs, plugins) are not optional.
const FEATURES = [
  {
    id: 'wallet',
    label: 'Wallet',
    description: 'Solana wallets: balances, tokens, sending and message signing.',
    defaultEnabled: true,
    requiredInBootstrap: true,
    routes: ['/wallet/api'],
    dataPaths: ['wallets/wallets.json']
  },
  {
    id: 'federation',
    label: 'Federation',
    description: 'The peer network: relay connection, DHT discovery, peers and their health checks, memory and audio sharing.',
    defaultEnabled: true,
    requiredInBootstrap: true,
    routes: ['/api/federation'],
    dataPaths: ['federation', 'federation-session.json']
  },
  {
    id: 'ipfs',
    label: 'IPFS',
    description: 'Pin and share files and memories over IPFS, with optional Pinata publishing.',
    defaultEnabled: true,
    routes: ['/api/ipfs', '/api/federation/ipfs'],
    dataPaths: ['ipfs']
  },
  {
    id: 'audio',
    label: 'Audio',
    description: 'Mood-tagged music library and training, shared with peers when federation is on.',
    defaultEnabled: true,
    routes: ['/api/audio', '/api/federation/audio', '/api/federation/gated/audio'],
    dataPaths: ['audio']
  },
  {
    id: 'browsers',
    label: 'Browsers',
    description: 'Saved browser profiles that keep sign-in sessions for plugins.',
    defaultEnabled: true,
    routes: ['/api/browsers'],
    dataPaths: ['browsers']
  },
  {
    id: 'renders',
    label: 'Renders',
    description: 'Render GLSL, canvas and three.js code to MP4, WebM, GIF or PNG in a sandboxed headless browser.',
    defaultEnabled: true,
    routes: ['/api/media/renders'],
    dataPaths: ['media/renders']
  },
  {
    id: 'plugin-workers',
    label: 'Plugin workers',
    description: 'Long-running plugin workers (the worker capability), such as a chat bot connection. Off stops every worker; plugin pages and data stay.',
    defaultEnabled: true,
    routes: [],
    dataPaths: ['plugin-workers']
  },
  {
    id: 'walkthroughs',
    label: 'Walkthroughs',
    description: 'Scripted, recordable tours of void-server and plugin pages.',
    defaultEnabled: true,
    routes: ['/api/walkthroughs'],
    dataPaths: ['walkthroughs/sessions']
  },
  {
    id: 'imagegen',
    label: 'Image generation',
    description: 'Generate images with a Stable Diffusion WebUI API, ComfyUI or OpenAI Images backend. Turns on by itself once a generator is enabled in Settings › Image generation.',
    defaultEnabled: false,
    // Settings and adapter health (/api/imagegen/config, /adapters) stay open so a generator can be set up while off.
    routes: ['/api/imagegen/generate', '/api/imagegen/jobs', '/api/imagegen/images'],
    dataPaths: ['imagegen/images'],
    detect: ({ dataDir }) => (hasEnabledAdapter(dataDir)
      ? { enabled: true, reason: 'An image generator is enabled' }
      : { enabled: false, reason: 'No image generator is enabled' })
  }
]

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

// True when the path is a file, or a directory holding a file somewhere below it.
const holdsData = (target, depth = 0) => {
  const stat = fs.statSync(target, { throwIfNoEntry: false })
  if (!stat) return false
  if (!stat.isDirectory()) return true
  if (depth >= MAX_SCAN_DEPTH) return true
  return fs.readdirSync(target).some(name => holdsData(path.join(target, name), depth + 1))
}

// Only boolean values count; anything else in the file is ignored (and dropped on the next write).
const readOverrides = (file) => {
  const stored = readJsonSync(file, { version: FILE_VERSION, overrides: {} })
  const overrides = isPlainObject(stored?.overrides) ? stored.overrides : {}
  return Object.fromEntries(Object.entries(overrides).filter(([, v]) => typeof v === 'boolean'))
}

/**
 * @param {object} [options]
 * @param {string} [options.file]       data/config/features.json
 * @param {string} [options.dataDir]    root that dataPaths are relative to
 * @param {Array}  [options.features]   feature definitions (FEATURES)
 * @param {boolean} [options.bootstrap] bootstrap/lite node: requiredInBootstrap features are locked on
 * @param {Function} [options.log]
 */
const createFeatureRegistry = ({
  file = dataPath('config', 'features.json'),
  dataDir = DATA_DIR,
  features = FEATURES,
  bootstrap = false,
  log = (line) => console.log(line)
} = {}) => {
  const byId = new Map(features.map(f => [f.id, f]))
  const routes = features.flatMap(f => (f.routes || []).map(prefix => ({ id: f.id, prefix: prefix.toLowerCase() })))
  const subscribers = new Set()

  let overrides = {}
  let loadError = null
  try {
    overrides = readOverrides(file)
  } catch (err) {
    // A corrupt file is the owner's to fix: run on defaults and refuse to write over it.
    loadError = `${path.basename(file)} is not valid JSON (${err.message}); fix or remove it`
    log(`❌ Features: ${loadError}`)
  }

  const resolve = (feature) => {
    if (bootstrap && feature.requiredInBootstrap) {
      return { enabled: true, source: 'detected', locked: true, reason: 'Required on a bootstrap or lite node' }
    }
    if (typeof overrides[feature.id] === 'boolean') {
      return { enabled: overrides[feature.id], source: 'override', locked: false, reason: 'Set in Settings › Features' }
    }
    const detected = feature.detect ? feature.detect({ bootstrap, dataDir }) : null
    if (detected && typeof detected.enabled === 'boolean') {
      return { enabled: detected.enabled, source: 'detected', locked: false, reason: detected.reason || 'Detected' }
    }
    const enabled = feature.defaultEnabled !== false
    return { enabled, source: 'default', locked: false, reason: enabled ? 'On by default' : 'Off by default' }
  }

  // Ids the registry does not know are not optional, so they are always on.
  const isEnabled = (id) => (byId.has(id) ? resolve(byId.get(id)).enabled : true)

  const describe = (feature) => {
    const paths = feature.dataPaths || []
    return {
      id: feature.id,
      label: feature.label,
      description: feature.description,
      ...resolve(feature),
      overridden: typeof overrides[feature.id] === 'boolean',
      hasData: paths.some(p => holdsData(path.join(dataDir, p))),
      dataPaths: paths.map(p => `data/${p}`)
    }
  }

  const get = (id) => (byId.has(id) ? describe(byId.get(id)) : null)
  const list = () => features.map(describe)

  const notify = (event) => {
    for (const fn of subscribers) {
      // One failing listener must not stop the others or fail the owner's request.
      try {
        fn(event)
      } catch (err) {
        log(`⚠️ Features: a listener failed on ${event.id}: ${err.message}`)
      }
    }
  }

  // enabled: true/false stores an override, null clears it. Resolves the new descriptor.
  const set = (id, enabled) => withLock(`features:${path.resolve(file)}`, async () => {
    const feature = byId.get(id)
    if (!feature) throw new HttpError(404, `Unknown feature: ${id}`)
    if (enabled !== null && typeof enabled !== 'boolean') throw new HttpError(400, 'enabled must be true, false or null')
    if (loadError) throw new HttpError(500, loadError)
    const before = resolve(feature)
    if (before.locked) throw new HttpError(409, `${feature.label} cannot be changed: ${before.reason.toLowerCase()}`)

    const { [id]: _previous, ...rest } = overrides
    const next = enabled === null ? rest : { ...rest, [id]: enabled }
    await writeJsonAtomic(file, { version: FILE_VERSION, overrides: next })
    overrides = next

    const after = resolve(feature)
    log(`✏️ Feature ${id}: ${enabled === null ? 'override cleared' : `override ${enabled ? 'on' : 'off'}`} (now ${after.enabled ? 'on' : 'off'}, ${after.source})`)
    if (after.enabled !== before.enabled) notify({ id, enabled: after.enabled, previous: before.enabled })
    return describe(feature)
  })

  const subscribe = (fn) => {
    subscribers.add(fn)
    return () => subscribers.delete(fn)
  }

  // Features gating an API path: every feature with a route prefix covering whole path segments.
  const featuresForPath = (requestPath) => {
    const p = String(requestPath).toLowerCase()
    return [...new Set(routes.filter(r => p === r.prefix || p.startsWith(`${r.prefix}/`)).map(r => r.id))]
  }

  return { isEnabled, get, list, set, subscribe, featuresForPath, loadError: () => loadError }
}

// Shared registry for the server process. Bootstrap mode comes from the environment, so services
// that load before index.js finishes booting see the same answer.
let instance = null
const getFeatureRegistry = () => {
  if (!instance) instance = createFeatureRegistry({ bootstrap: require('../lib/run-mode').BOOTSTRAP_MODE })
  return instance
}

module.exports = { createFeatureRegistry, getFeatureRegistry, FEATURES }
