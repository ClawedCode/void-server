// Subsystem probes for the aggregate health report. Each one reuses its service's own status call
// and maps the answer to { status, message, hint, details }. Services are injectable for tests and
// required lazily, so lite/bootstrap mode (no Neo4j, IPFS or Ollama) never loads them.
const fs = require('fs')
const { DATA_DIR } = require('../utils/data-dir')
const { DEFAULT_TIMEOUT_MS } = require('./health-service')

const GiB = 1024 ** 3
const DISK_FAIL_BYTES = 1 * GiB
const DISK_WARN_BYTES = 5 * GiB
const DISK_WARN_RATIO = 0.05

const ok = (message, details) => ({ status: 'ok', message, ...(details && { details }) })
const warn = (message, hint, details) => ({ status: 'warn', message, hint, ...(details && { details }) })
const fail = (message, hint, details) => ({ status: 'fail', message, hint, ...(details && { details }) })

const hideCredentials = (url) => String(url ?? '').replace(/\/\/[^@/]*@/, '//')
const gib = (bytes) => `${(bytes / GiB).toFixed(1)} GiB`
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`
const hasModel = (ids, model) => ids.includes(model) || (!model.includes(':') && ids.includes(`${model}:latest`))

const defaults = () => ({
  bootstrap: false,
  dataDir: DATA_DIR,
  env: process.env,
  timeoutMs: DEFAULT_TIMEOUT_MS,
  neo4j: () => require('./neo4j-service').getNeo4jService(),
  ipfs: () => require('./ipfs-service'),
  ollamaStatus: () => require('./ai/runtimes/ollama').ollamaStatus(),
  embedding: () => require('./embedding-service').getEmbeddingService(),
  getLoadFailures: () => require('../plugin-loader').getLoadFailures(),
  getLoadedPlugins: () => require('../plugin-loader').getLoadedPlugins(),
  statfs: (dir) => fs.promises.statfs(dir),
  runPm2: (args, opts) => require('./pm2-service').runPm2(args, opts)
})

const createHealthProbes = (overrides = {}) => {
  const deps = { ...defaults(), ...overrides }

  const neo4j = {
    id: 'neo4j',
    label: 'Neo4j',
    run: async () => {
      const service = deps.neo4j()
      if (!service.isMemoryEnabled()) return ok('Memory system is turned off')
      const status = await service.getFullStatus()
      const uri = hideCredentials(status.uri)
      if (status.connected) return ok(`Connected to ${uri}`)
      return fail(`Not connected to ${uri}: ${status.error?.message || 'unreachable'}`, 'Start it with docker compose up -d neo4j, or check the connection in Settings')
    }
  }

  const ipfs = {
    id: 'ipfs',
    label: 'IPFS',
    feature: 'ipfs',
    run: async () => {
      const service = deps.ipfs()
      const config = await service.loadConfig()
      if (config.enabled === false) return ok('IPFS is turned off')
      const apiUrl = hideCredentials(config.apiUrl)
      return service.checkDaemon({ timeout: deps.timeoutMs }).then(
        status => ok(`Daemon online${status.peerId ? ` (peer ${String(status.peerId).slice(0, 16)}…)` : ''}`),
        err => fail(`Daemon not reachable at ${apiUrl}: ${err.message}`, 'Start it with docker compose up -d ipfs')
      )
    }
  }

  const ollama = {
    id: 'ollama',
    label: 'Ollama',
    run: async () => {
      const status = await deps.ollamaStatus()
      const endpoint = hideCredentials(status.endpoint)
      if (status.state === 'running') return ok(`Running${status.version ? ` ${status.version}` : ''} at ${endpoint}`)
      return warn(`Not running at ${endpoint}; memory embeddings are unavailable`, status.startHint)
    }
  }

  const embeddingModel = {
    id: 'embedding-model',
    label: 'Embedding model',
    run: async () => {
      const service = deps.embedding()
      const model = service.model
      const available = await service.getAvailableModels()
      if (available.error) return warn(`Cannot check ${model}: Ollama is not reachable at ${hideCredentials(service.apiUrl)}`, 'Start Ollama (see the Ollama row)')
      if (hasModel(available.embedding || [], model)) return ok(`${model} is available`)
      return warn(`${model} is not pulled`, `Run: ollama pull ${model}`)
    }
  }

  const plugins = {
    id: 'plugins',
    label: 'Plugins',
    run: () => {
      const failures = deps.getLoadFailures()
      const loaded = deps.getLoadedPlugins().length
      if (!failures.length) return ok(`${plural(loaded, 'plugin')} loaded`)
      // Names only in the message (it is hashed for dismissals); reasons go in details.
      return warn(`${plural(failures.length, 'plugin')} failed to load: ${failures.map(f => f.name).join(', ')}`,
        'See each reason below and the server log (npm run logs); fix or disable the plugin in Plugins',
        failures.map(({ name, reason }) => ({ name, reason })))
    }
  }

  const disk = {
    id: 'disk',
    label: 'Disk space',
    run: async () => {
      const stats = await deps.statfs(deps.dataDir)
      const free = Number(stats.bavail) * Number(stats.bsize)
      const total = Number(stats.blocks) * Number(stats.bsize)
      const ratio = total ? free / total : 0
      const message = `${gib(free)} free of ${gib(total)} for the data directory`
      const details = { freeBytes: free, totalBytes: total }
      if (free < DISK_FAIL_BYTES) return fail(message, 'Free up disk space now: saving chats, memories and settings can fail on a full disk', details)
      if (free < DISK_WARN_BYTES || ratio < DISK_WARN_RATIO) return warn(message, 'Free up disk space soon (old backups in data/backups are a good place to start)', details)
      return ok(message, details)
    }
  }

  // PM2 copies its process fields into the app's env (pm_id, restart_time, ...); fall back to jlist.
  const pm2 = {
    id: 'pm2',
    label: 'PM2',
    run: async () => {
      const env = deps.env
      if (env.pm_id === undefined) return ok('Not running under PM2')
      let restarts = Number(env.restart_time)
      let unstable = Number(env.unstable_restarts || 0)
      if (env.restart_time === undefined) {
        const stdout = String(await deps.runPm2(['jlist'], { timeout: deps.timeoutMs }))
        const list = JSON.parse(stdout.slice(Math.max(stdout.indexOf('['), 0)))
        const self = list.find(p => String(p.pm_id) === String(env.pm_id))
        restarts = Number(self?.pm2_env?.restart_time || 0)
        unstable = Number(self?.pm2_env?.unstable_restarts || 0)
      }
      const details = { restarts, unstableRestarts: unstable }
      const message = `${plural(restarts, 'restart')}${unstable ? `, ${unstable} unstable` : ''}`
      if (unstable) return warn(message, 'The server crashed shortly after starting; read npm run logs', details)
      return ok(message, details)
    }
  }

  // Lite/bootstrap mode runs without Neo4j, IPFS, Ollama and plugins.
  const fullMode = deps.bootstrap ? [] : [neo4j, ipfs, ollama, embeddingModel, plugins]
  return [...fullMode, disk, pm2]
}

module.exports = { createHealthProbes }
