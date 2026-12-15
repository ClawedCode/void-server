#!/usr/bin/env node
// `npm run doctor`: a read-only report on this install, meant to be pasted into an issue.
// Uses only Node built-ins (it must work before `npm install`) and changes nothing: no writes,
// no pm2 command that could start a daemon, no listening sockets. External commands run through
// execFile with argument arrays (never a shell), and every probe has a timeout.
// `--json` prints the machine-readable report. Exits 1 when any check fails.
const fs = require('fs')
const os = require('os')
const path = require('path')
const net = require('net')
const childProcess = require('child_process')
// Built-ins only, like this script
const { exposedSecretFiles } = require('../server/lib/secret-files')
const { normalizeBusManifest } = require('../server/lib/plugin-bus-manifest')

const PROBE_TIMEOUT_MS = 3000
const COMMAND_TIMEOUT_MS = 8000
const CHECK_TIMEOUT_MS = 15000
const DEFAULT_PORT = 4420
const DEFAULT_NEO4J_URI = 'bolt://localhost:7687'
const DEFAULT_IPFS_API = 'http://localhost:5001'
const DEFAULT_OLLAMA = 'http://127.0.0.1:11434'
const DEFAULT_EMBEDDING_MODEL = 'nomic-embed-text'

// Keep in step with server/plugin-loader.js (a unit test compares them).
const PLUGIN_PREFIX = 'void-plugin-'
const CAPABILITIES = ['ai', 'render', 'broadcast', 'walkthrough', 'secrets', 'schedule', 'tools', 'memory', 'notify', 'worker', 'imagegen', 'datasets', 'media', 'ipfs', 'queue', 'audio', 'checkout', 'chatContext', 'bus', 'federation', 'web', 'memoryScope']
const BODY_LIMIT_PATTERN = /^(\d{1,5})(kb|mb)$/
const MAX_BODY_LIMIT_BYTES = 16 * 1024 * 1024
const SAFE_ID = /^[A-Za-z0-9_-]{1,80}$/

const ok = (detail) => ({ status: 'ok', detail, hint: null })
const warn = (detail, hint) => ({ status: 'warn', detail, hint })
const fail = (detail, hint) => ({ status: 'fail', detail, hint })

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

// JSON.parse is the one call here that can only report bad input by throwing.
const parseJson = (text) => {
  try {
    return { value: JSON.parse(text) }
  } catch (err) {
    return { error: err.message }
  }
}

const statOf = (file) => (fs.existsSync(file) ? fs.statSync(file) : null)
const isDir = (file) => !!statOf(file)?.isDirectory()
const readText = (file) => (statOf(file)?.isFile() ? fs.readFileSync(file, 'utf8') : null)

// { value } for a parsed file, { error } for a broken one, null when absent.
const readJsonFile = (file) => {
  const text = readText(file)
  return text === null ? null : parseJson(text)
}

const configFrom = (file) => {
  const value = readJsonFile(file)?.value
  return value && typeof value === 'object' ? value : {}
}

const firstLine = (text) => String(text || '').trim().split('\n')[0].slice(0, 200)
const octal = (mode) => `0${(mode & 0o777).toString(8).padStart(3, '0')}`
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`

// URLs from config may carry credentials; never print them.
const displayUrl = (url) => String(url).replace(/\/\/[^@/]*@/, '//')

const hostPort = (uri, defaultPort) => {
  const match = /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/]*@)?(\[[^\]]+\]|[^:/?#]+)(?::(\d+))?/i.exec(String(uri))
  if (!match) return null
  return { host: match[1].replace(/^\[|\]$/g, ''), port: match[2] ? Number(match[2]) : defaultPort }
}

// KEY=value lines; quotes stripped; # comments ignored. Values never override the process env.
const parseDotEnv = (text) => Object.fromEntries(String(text || '').split(/\r?\n/)
  .map(line => /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line))
  .filter(Boolean)
  .map(([, key, raw]) => {
    const quoted = /^(['"])(.*)\1$/.exec(raw)
    return [key, quoted ? quoted[2] : raw.replace(/\s+#.*$/, '')]
  }))

// Newest file under the given paths (directories walked, node_modules skipped).
const newestFile = (paths) => {
  let newest = null
  const visit = (file) => {
    const stat = statOf(file)
    if (!stat) return
    if (stat.isDirectory()) {
      for (const entry of fs.readdirSync(file)) if (entry !== 'node_modules') visit(path.join(file, entry))
    } else if (!newest || stat.mtimeMs > newest.mtimeMs) {
      newest = { file, mtimeMs: stat.mtimeMs }
    }
  }
  paths.forEach(visit)
  return newest
}

// ---------------------------------------------------------------------------
// Node engines range (the subset package.json ranges use: >=, >, <=, <, =, ^, ~, x, ||)
// ---------------------------------------------------------------------------

const parseVersion = (text) => String(text).trim().replace(/^v/, '').split('.').map(part =>
  (/^[x*]$/i.test(part) || part === '' ? null : Number.parseInt(part, 10)))

const compareVersions = (a, b) => {
  for (let i = 0; i < 3; i++) {
    const diff = (a[i] || 0) - (b[i] || 0)
    if (diff) return Math.sign(diff)
  }
  return 0
}

// One comparator as a list of [operator, version] bounds.
const boundsFor = (comparator) => {
  const [, op = '', rest] = /^(>=|<=|>|<|=|\^|~)?(.*)$/.exec(comparator)
  if (rest === '' || /^[x*]$/i.test(rest)) return []
  const parts = parseVersion(rest)
  const [major, minor, patch] = parts
  const exact = [major || 0, minor || 0, patch || 0]
  const given = parts.filter(p => p !== null && !Number.isNaN(p)).length
  if (op === '^') {
    const upper = major > 0 || given < 2 ? [major + 1, 0, 0] : [0, (minor || 0) + 1, 0]
    return [['>=', exact], ['<', upper]]
  }
  if (op === '~') return [['>=', exact], ['<', given >= 2 ? [major, minor + 1, 0] : [major + 1, 0, 0]]]
  if (op === '' || op === '=') {
    if (given >= 3) return [['=', exact]]
    return [['>=', exact], ['<', given === 2 ? [major, minor + 1, 0] : [major + 1, 0, 0]]]
  }
  return [[op, exact]]
}

const satisfiesBound = (version, [op, bound]) => {
  const c = compareVersions(version, bound)
  return { '>=': c >= 0, '>': c > 0, '<=': c <= 0, '<': c < 0, '=': c === 0 }[op]
}

const satisfiesRange = (version, range) => {
  const v = parseVersion(version)
  return String(range).split('||').some(alternative => alternative
    .trim()
    .replace(/(>=|<=|>|<|=|\^|~)\s+/g, '$1')
    .split(/\s+/)
    .filter(Boolean)
    .flatMap(boundsFor)
    .every(bound => satisfiesBound(v, bound)))
}

// ---------------------------------------------------------------------------
// Context: resolved paths, merged env (.env < process env) and memoized shared probes
// ---------------------------------------------------------------------------

const buildContext = (deps) => {
  const root = path.resolve(deps.root)
  const env = { ...parseDotEnv(readText(path.join(root, '.env'))), ...deps.env }
  const dataDir = path.resolve(root, env.VOID_DATA_DIR || 'data')
  const memo = new Map()
  return {
    ...deps,
    root,
    env,
    dataDir,
    pkg: readJsonFile(path.join(root, 'package.json'))?.value || null,
    pm2Home: env.PM2_HOME || path.join(deps.home, '.pm2'),
    // Show paths inside the checkout relative to it; others in full (home is scrubbed later).
    show: (file) => {
      const rel = path.relative(root, file)
      return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel.split(path.sep).join('/') : file
    },
    once: (key, fn) => {
      if (!memo.has(key)) memo.set(key, fn())
      return memo.get(key)
    }
  }
}

// Where embeddings go: same order as the server (embeddings preset endpoint, then OLLAMA_URL,
// then the saved Ollama runtime endpoint, then the local default).
const embeddingTarget = (ctx) => {
  const cfg = configFrom(path.join(ctx.dataDir, 'ai-providers.json'))
  const assignment = cfg.assignments?.embeddings
  const preset = assignment && cfg.presets?.[assignment.preset]
  const raw = (typeof preset?.endpoint === 'string' && preset.endpoint) ||
    ctx.env.OLLAMA_URL || cfg.runtimes?.ollama?.endpoint || DEFAULT_OLLAMA
  return {
    endpoint: String(raw).replace(/\/+$/, '').replace(/\/v1$/, ''),
    model: assignment?.model || ctx.env.OLLAMA_EMBEDDING_MODEL || DEFAULT_EMBEDDING_MODEL,
    assigned: !!preset
  }
}

const ollamaTags = (ctx) => ctx.once('ollama-tags', () =>
  ctx.fetchJson(`${embeddingTarget(ctx).endpoint}/api/tags`, { timeout: PROBE_TIMEOUT_MS }))

const ollamaStartHint = (platform) => (platform === 'darwin'
  ? 'Open the Ollama app or run: brew services start ollama'
  : 'Start it with: docker compose --profile ollama up -d')

const dockerVersion = (ctx) => ctx.once('docker', () =>
  ctx.run('docker', ['version', '--format', '{{.Server.Version}}'], { timeout: COMMAND_TIMEOUT_MS }))

const timedOut = (result) => !!(result.error?.killed || result.error?.signal)
const notFound = (result) => result.error?.code === 'ENOENT'

// Services declared in docker-compose.yml; a service with `profiles:` is opt-in.
const composeServices = (text) => {
  const services = []
  let inServices = false
  for (const line of String(text || '').split(/\r?\n/)) {
    if (/^\S/.test(line) && !line.startsWith('#')) inServices = /^services:\s*$/.test(line)
    if (!inServices) continue
    const service = /^ {2}([A-Za-z0-9._-]+):\s*$/.exec(line)
    if (service) services.push({ name: service[1], optional: false })
    else if (/^ {4}profiles:/.test(line) && services.length) services[services.length - 1].optional = true
  }
  return services
}

// `docker compose ps --format json` prints a JSON array (newer) or one object per line (older).
const parseComposePs = (stdout) => {
  const text = String(stdout || '').trim()
  if (!text) return []
  if (text.startsWith('[')) return parseJson(text).value || []
  return text.split('\n').map(line => parseJson(line).value).filter(Boolean)
}

// The module require() finds for a plugin directory: package.json "main", else index.js
const nodeEntry = (dir) => {
  const main = readJsonFile(path.join(dir, 'package.json'))?.value?.main
  const mains = typeof main === 'string' && main ? [main, `${main}.js`, `${main}.json`, path.join(main, 'index.js')] : []
  const file = [...mains, 'index.js', 'index.json'].map(c => path.join(dir, c)).find(f => statOf(f)?.isFile())
  return { file: file || null, main }
}

// The server entry the plugin loader will require, resolved as server/lib/plugin-manifest.js does: manifest
// "server.entry", else nodeEntry. { file } (null: a client-only plugin) or { error }.
const pluginEntry = (dir, manifest) => {
  const declared = manifest?.server?.entry
  const declaredFile = typeof declared === 'string' && declared.trim() ? path.resolve(dir, declared) : null
  const inside = declaredFile && !path.relative(path.resolve(dir), declaredFile).startsWith('..')
  if (declaredFile && !inside) return { error: `server.entry ${JSON.stringify(declared)} is outside the plugin directory` }
  if (declaredFile && statOf(declaredFile)?.isFile()) return { file: declaredFile }
  const { file, main } = nodeEntry(dir)
  if (file) return { file }
  if (declaredFile) return { error: `server.entry ${JSON.stringify(declared)} not found` }
  if (main !== undefined) return { error: `package.json "main" ${JSON.stringify(main)} not found` }
  return { file: null }
}

const normalizeBodyLimit = (value) => {
  const match = typeof value === 'string' ? BODY_LIMIT_PATTERN.exec(value.trim().toLowerCase()) : null
  if (!match) return null
  const bytes = Number(match[1]) * (match[2] === 'mb' ? 1024 * 1024 : 1024)
  return bytes > 0 && bytes <= MAX_BODY_LIMIT_BYTES ? value : null
}

// The worker supervisor saves each worker's last state to data/plugin-workers/status.json (server/plugin-loader.js).
const workerNote = (ctx, name) => {
  const saved = readJsonFile(path.join(ctx.dataDir, 'plugin-workers', 'status.json'))?.value?.workers?.[name]
  if (!saved || typeof saved.state !== 'string') return { text: 'worker has not run yet', crashed: false }
  const since = typeof saved.updatedAt === 'string' ? ` as of ${saved.updatedAt}` : ''
  if (saved.state !== 'crashed') return { text: `worker ${saved.state}${since}`, crashed: false }
  const code = typeof saved.lastErrorCode === 'string' ? saved.lastErrorCode : 'error'
  return { text: `worker crashed (${code})${saved.gaveUp ? ', gave up restarting' : ''}${since}`, crashed: true }
}

const checkPlugin = (ctx, dir, disabled) => {
  const dirName = path.basename(dir)
  const base = { id: `plugin:${dirName}`, title: `Plugin ${dirName}` }
  const where = ctx.show(dir)
  const manifestFile = path.join(dir, 'manifest.json')
  const parsed = readJsonFile(manifestFile)
  if (parsed?.error) {
    return { ...base, ...fail(`${where}/manifest.json does not parse: ${parsed.error}`, 'Fix the JSON syntax in manifest.json') }
  }
  const manifest = parsed ? parsed.value : null
  if (parsed && (!manifest || typeof manifest !== 'object' || Array.isArray(manifest))) {
    return { ...base, ...fail(`${where}/manifest.json is not a JSON object`, 'Make manifest.json an object with at least a "name" field') }
  }
  const name = manifest?.name || dirName
  if (typeof name !== 'string' || !name.startsWith(PLUGIN_PREFIX) || !SAFE_ID.test(name)) {
    return { ...base, ...fail(`${where}: manifest name ${JSON.stringify(name)} must start with ${PLUGIN_PREFIX} and use only letters, digits, - and _`, 'Fix "name" in manifest.json; the loader skips this plugin') }
  }
  const entry = pluginEntry(dir, manifest)
  if (entry.error) {
    return { ...base, ...fail(`${where}: ${entry.error}`, 'Fix "server.entry" in manifest.json (remove it for a client-only plugin), or reinstall the plugin') }
  }
  const min = manifest?.minServerVersion
  const running = ctx.pkg?.version
  if (!disabled && typeof min === 'string' && running && compareVersions(parseVersion(running), parseVersion(min)) < 0) {
    return { ...base, ...fail(`${name} requires void-server ${min} or later (this is ${running}); the loader skips it`, 'Update void-server, or install an older version of the plugin') }
  }
  const notes = []
  const unknown = (Array.isArray(manifest?.capabilities) ? manifest.capabilities : []).filter(c => !CAPABILITIES.includes(c))
  if (unknown.length) notes.push(`unknown capabilities ignored: ${unknown.join(', ')}`)
  if (manifest?.bodyLimit !== undefined && !normalizeBodyLimit(manifest.bodyLimit)) {
    notes.push(`invalid bodyLimit ${JSON.stringify(manifest.bodyLimit)} ignored`)
  }
  if (manifest?.bus !== undefined) {
    const declaresBus = Array.isArray(manifest.capabilities) && manifest.capabilities.includes('bus')
    if (!declaresBus) notes.push('bus section ignored without the bus capability')
    const { rejected } = normalizeBusManifest(name, manifest.bus)
    if (declaresBus && rejected.length) notes.push(`invalid bus entries ignored: ${rejected.slice(0, 3).join('; ')}${rejected.length > 3 ? ` (+${rejected.length - 3} more)` : ''}`)
  }
  if (!manifest) notes.push('no manifest.json, loader defaults apply')
  const state = `${entry.file ? '' : ' (client only)'}${disabled ? ' (disabled)' : ''}`
  const worker = !disabled && Array.isArray(manifest?.capabilities) && manifest.capabilities.includes('worker') ? workerNote(ctx, name) : null
  if (worker?.crashed) {
    return { ...base, ...warn(`${name}: ${[worker.text, ...notes].join('; ')}`, 'Read the server log (npm run logs) and the plugin page; disable and enable the plugin, or restart the server, to try again') }
  }
  if (notes.length) {
    return { ...base, ...warn(`${name}${state}: ${notes.join('; ')}`, `Update ${where}/manifest.json (capabilities: ${CAPABILITIES.join(', ')}; bodyLimit like "4mb", at most 16mb)`) }
  }
  return { ...base, ...ok(`${name}${state} manifest is valid${worker ? `; ${worker.text}` : ''}`) }
}

// ---------------------------------------------------------------------------
// Checks. Each returns { status, detail, hint }; `plugins` returns one full result per plugin.
// ---------------------------------------------------------------------------

const checks = {
  node: (ctx) => {
    const range = ctx.pkg?.engines?.node
    if (!range) return warn(`Node ${ctx.nodeVersion}; package.json declares no engines.node range`, 'Check that package.json is from this checkout (git status)')
    return satisfiesRange(ctx.nodeVersion, range)
      ? ok(`Node ${ctx.nodeVersion} satisfies ${range}`)
      : fail(`Node ${ctx.nodeVersion} does not satisfy ${range}`, `Install a Node.js release matching ${range}`)
  },

  dependencies: (ctx) => {
    const sets = [
      { dir: '', label: 'node_modules', install: 'npm install' },
      { dir: 'client', label: 'client/node_modules', install: 'npm install --prefix client' }
    ]
    const missing = sets.filter(s => !isDir(path.join(ctx.root, s.dir, 'node_modules')))
    if (missing.length) {
      return fail(`Missing ${missing.map(s => s.label).join(' and ')}`, `Run ${missing.map(s => s.install).join(' and ')}`)
    }
    const stale = sets.filter(s => {
      const lock = statOf(path.join(ctx.root, s.dir, 'package-lock.json'))
      const installed = statOf(path.join(ctx.root, s.dir, 'node_modules', '.package-lock.json'))
      return lock && installed && lock.mtimeMs > installed.mtimeMs
    })
    if (stale.length) {
      return warn(`package-lock.json changed after the last install of ${stale.map(s => s.label).join(' and ')}`, `Run ${stale.map(s => s.install).join(' and ')}`)
    }
    return ok('node_modules and client/node_modules are installed')
  },

  'client-build': (ctx) => {
    const client = path.join(ctx.root, 'client')
    const built = statOf(path.join(client, 'dist', 'index.html'))
    if (!built) return fail('client/dist is not built', 'Run npm run build')
    const sources = ['src', 'index.html', 'vite.config.js', 'vite.config.mjs', 'vite.config.ts'].map(f => path.join(client, f))
    const newest = newestFile(sources)
    if (newest && newest.mtimeMs > built.mtimeMs) {
      return warn(`${ctx.show(newest.file)} changed after the last build`, 'Run npm run build')
    }
    return ok(`client/dist built ${new Date(built.mtimeMs).toISOString()}`)
  },

  data: (ctx) => {
    const dir = ctx.dataDir
    const stat = statOf(dir)
    if (stat && !stat.isDirectory()) return fail(`${ctx.show(dir)} is not a directory`, 'Move it aside (or fix VOID_DATA_DIR); the server creates the data directory on start')
    const start = 'Start the server once (npm start); services copy their defaults from data_template/'
    if (!stat) return warn(`${ctx.show(dir)} does not exist yet`, start)
    const templateDir = path.join(ctx.root, 'data_template')
    const expected = isDir(templateDir) ? fs.readdirSync(templateDir).filter(e => !e.startsWith('.')).sort() : []
    const missing = expected.filter(entry => !fs.existsSync(path.join(dir, entry)))
    if (missing.length) return warn(`${ctx.show(dir)} is missing data_template/ entries: ${missing.join(', ')}`, start)
    return ok(`${ctx.show(dir)} has all ${expected.length} data_template/ entries`)
  },

  'owner-key': (ctx) => {
    const file = path.join(ctx.dataDir, '.owner-key')
    const stat = statOf(file)
    if (!stat) return warn(`${ctx.show(file)} does not exist yet`, 'Start the server once (npm start); it creates the owner key')
    if (ctx.platform === 'win32') return ok(`${ctx.show(file)} exists (file modes are not checked on Windows)`)
    if (stat.mode & 0o077) return fail(`${ctx.show(file)} has mode ${octal(stat.mode)}; others can read the owner key`, `chmod 600 ${ctx.show(file)}`)
    return ok(`${ctx.show(file)} has mode ${octal(stat.mode)}`)
  },

  // Every credential file and secrets-only directory (server/lib/secret-files.js) but the owner key,
  // which the check above covers. The server repairs these modes when it starts.
  'secret-files': (ctx) => {
    if (ctx.platform === 'win32') return ok('File modes are not checked on Windows')
    const exposed = exposedSecretFiles(ctx.dataDir, { platform: ctx.platform }).filter(e => e.path !== '.owner-key')
    if (!exposed.length) return ok('Credential files are readable by their owner only')
    const shown = exposed.map(e => `${e.path} (${e.what}) ${octal(e.mode)}`).join(', ')
    const fix = exposed.map(e => `chmod ${e.wanted.toString(8)} ${ctx.show(path.join(ctx.dataDir, e.path))}`).join(' && ')
    return fail(`Group or others can read ${plural(exposed.length, 'secret')}: ${shown}`, `Restart void-server (it fixes them on start) or run: ${fix}`)
  },

  docker: async (ctx) => {
    const result = await dockerVersion(ctx)
    if (notFound(result)) return fail('Docker is not installed (docker not found on PATH)', 'Install Docker Desktop or Docker Engine, then run docker compose up -d')
    if (timedOut(result)) return warn(`Docker did not answer within ${COMMAND_TIMEOUT_MS / 1000}s`, 'Check that Docker Desktop is responsive, then run npm run doctor again')
    if (result.code !== 0) return fail(`Docker is installed but not running: ${firstLine(result.stderr) || `exit ${result.code}`}`, 'Start Docker Desktop (or the docker service), then run docker compose up -d')
    return ok(`Docker ${firstLine(result.stdout) || '(unknown version)'} is running`)
  },

  compose: async (ctx) => {
    const docker = await dockerVersion(ctx)
    if (notFound(docker) || timedOut(docker) || docker.code !== 0) return fail('Skipped: Docker is not available', 'Fix the Docker check first')
    const expected = composeServices(readText(path.join(ctx.root, 'docker-compose.yml')))
    if (!expected.length) return warn('docker-compose.yml lists no services', 'Restore docker-compose.yml from git')
    const result = await ctx.run('docker', ['compose', 'ps', '--format', 'json'], { cwd: ctx.root, timeout: COMMAND_TIMEOUT_MS })
    if (timedOut(result)) return warn(`docker compose ps did not answer within ${COMMAND_TIMEOUT_MS / 1000}s`, 'Check that Docker Desktop is responsive')
    if (result.code !== 0) return fail(`docker compose ps failed: ${firstLine(result.stderr) || `exit ${result.code}`}`, 'Check the Docker Compose plugin: docker compose version')
    const byService = new Map(parseComposePs(result.stdout).map(c => [c.Service, c]))
    const down = []
    const unhealthy = []
    const up = []
    for (const { name, optional } of expected) {
      const container = byService.get(name)
      if (!container || container.State !== 'running') {
        if (!optional) down.push(`${name} (${container?.State || 'not running'})`)
      } else if (container.Health && container.Health !== 'healthy') {
        unhealthy.push(`${name} (${container.Health})`)
      } else {
        up.push(name)
      }
    }
    if (down.length) return fail(`Not running: ${down.join(', ')}`, 'Run docker compose up -d')
    if (unhealthy.length) return warn(`Running but not healthy: ${unhealthy.join(', ')}`, 'Wait for the health checks, or see docker compose logs <service>')
    return ok(`Running: ${up.join(', ')}`)
  },

  neo4j: async (ctx) => {
    const file = path.join(ctx.dataDir, 'neo4j.json')
    const cfg = configFrom(file)
    const uri = ctx.env.NEO4J_URI || cfg.uri || DEFAULT_NEO4J_URI
    const target = hostPort(uri, 7687)
    if (!target) return fail(`Cannot read the Neo4j URI ${JSON.stringify(displayUrl(uri))}`, `Fix NEO4J_URI or "uri" in ${ctx.show(file)} (e.g. ${DEFAULT_NEO4J_URI})`)
    const reachable = await ctx.connect(target.host, target.port, PROBE_TIMEOUT_MS)
    const where = `${target.host}:${target.port}`
    if (reachable) return ok(`Bolt port ${where} is reachable`)
    if (cfg.memoryEnabled === false) return warn(`Bolt port ${where} is not reachable; the memory system is turned off in ${ctx.show(file)}`, 'Start Neo4j with docker compose up -d neo4j when you turn memories back on')
    return fail(`Bolt port ${where} is not reachable`, `Start it with docker compose up -d neo4j (or fix NEO4J_URI / ${ctx.show(file)})`)
  },

  ipfs: async (ctx) => {
    const file = path.join(ctx.dataDir, 'ipfs.json')
    const cfg = configFrom(file)
    if (cfg.enabled === false) return ok(`IPFS is turned off in ${ctx.show(file)}`)
    const apiUrl = String(ctx.env.IPFS_API_URL || cfg.apiUrl || DEFAULT_IPFS_API).replace(/\/+$/, '')
    const result = await ctx.fetchJson(`${apiUrl}/api/v0/version`, { method: 'POST', timeout: PROBE_TIMEOUT_MS })
    if (result.ok) return ok(`IPFS ${result.body?.Version || ''} API at ${displayUrl(apiUrl)}`.replace(/\s+/g, ' '))
    if (result.status) return warn(`IPFS API at ${displayUrl(apiUrl)} answered HTTP ${result.status}`, `Check IPFS_API_URL or "apiUrl" in ${ctx.show(file)}`)
    return fail(`IPFS API at ${displayUrl(apiUrl)} is not reachable`, 'Start it with docker compose up -d ipfs')
  },

  ollama: async (ctx) => {
    const target = embeddingTarget(ctx)
    const result = await ollamaTags(ctx)
    const where = displayUrl(target.endpoint)
    if (result.ok) return ok(`Ollama at ${where} answered (${plural((result.body?.models || []).length, 'model')})`)
    if (target.assigned) return fail(`Ollama at ${where} is not reachable, and the embeddings assignment uses it`, ollamaStartHint(ctx.platform))
    return warn(`Ollama at ${where} is not reachable; memory embeddings are unavailable until it runs`, ollamaStartHint(ctx.platform))
  },

  'embedding-model': async (ctx) => {
    const { model } = embeddingTarget(ctx)
    const result = await ollamaTags(ctx)
    if (!result.ok) return warn(`Skipped: Ollama is not reachable, so ${model} cannot be checked`, 'Fix the Ollama check first')
    const names = (Array.isArray(result.body?.models) ? result.body.models : []).map(m => m?.name)
    const pulled = names.includes(model) || (!model.includes(':') && names.includes(`${model}:latest`))
    if (pulled) return ok(`${model} is pulled`)
    return warn(`Embedding model ${model} is not pulled`, `Run: ollama pull ${model} (in Docker: docker compose exec ollama ollama pull ${model})`)
  },

  port: async (ctx) => {
    const port = Number.parseInt(ctx.env.PORT, 10) || DEFAULT_PORT
    const inUse = await ctx.connect('127.0.0.1', port, PROBE_TIMEOUT_MS)
    if (!inUse) return ok(`Port ${port} is free`)
    const health = await ctx.fetchJson(`http://127.0.0.1:${port}/health`, { timeout: PROBE_TIMEOUT_MS })
    if (health.ok && health.body?.status === 'ok') {
      const running = health.body.version
      const mine = ctx.pkg?.version
      if (!running || !mine || running === mine) return ok(`Port ${port} is held by void-server${running ? ` v${running}` : ''}`)
      return warn(`Port ${port} is held by void-server v${running}, but this checkout is v${mine}`, 'Restart it to run this checkout (pm2 restart void-server), or stop the other copy')
    }
    return fail(`Port ${port} is in use by another program`, 'Stop that program, or set PORT in .env to a free port')
  },

  pm2: async (ctx) => {
    const home = ctx.pm2Home
    if (!isDir(home)) return warn(`PM2 home ${home} does not exist`, 'Start the server with npm start')
    const pid = Number.parseInt(readText(path.join(home, 'pm2.pid')), 10)
    if (!pid || !ctx.isAlive(pid)) {
      const saved = (readText(path.join(home, 'dump.pm2')) || '').includes('"void-server"')
      return warn(`PM2 daemon (home ${home}) is not running${saved ? '; void-server is in its saved process list' : ''}`, 'Start the server with npm start')
    }
    const localBin = path.join(ctx.root, 'node_modules', 'pm2', 'bin', 'pm2')
    const [file, args] = fs.existsSync(localBin) ? [ctx.execPath, [localBin, 'jlist']] : ['pm2', ['jlist']]
    const result = await ctx.run(file, args, { timeout: COMMAND_TIMEOUT_MS, env: { ...ctx.env, PM2_HOME: home } })
    if (notFound(result)) return warn('The PM2 daemon is running but no pm2 command was found', 'Run npm install (pm2 is a dev dependency)')
    if (timedOut(result) || result.code !== 0) return warn(`pm2 jlist failed: ${firstLine(result.stderr) || result.error?.message || `exit ${result.code}`}`, 'Run npm run status to see what PM2 reports')
    const stdout = String(result.stdout || '')
    const list = parseJson(stdout.slice(Math.max(stdout.indexOf('['), 0))).value
    const app = Array.isArray(list) ? list.find(p => p?.name === 'void-server') : null
    if (!app) return warn(`No void-server app is registered in PM2 (home ${home})`, 'Start the server with npm start')
    const status = app.pm2_env?.status || 'unknown'
    const restarts = plural(Number(app.pm2_env?.restart_time) || 0, 'restart')
    if (status === 'online') return ok(`void-server is online (${restarts}; home ${home})`)
    if (status === 'errored') return fail(`void-server is errored in PM2 (${restarts})`, 'Read npm run logs, fix the error, then pm2 restart void-server')
    return warn(`void-server is ${status} in PM2`, 'Start it with npm start')
  },

  plugins: (ctx) => {
    // data/config/plugins.json, or the legacy config/plugins.json until migration 008 moves it
    // (the same order as server/lib/plugin-config.js, which this script cannot require)
    const configFile = [path.join(ctx.dataDir, 'config', 'plugins.json'), path.join(ctx.root, 'config', 'plugins.json')].find(file => fs.existsSync(file))
    const pluginConfig = configFile ? configFrom(configFile) : {}
    const dirs = [path.join(ctx.root, 'plugins'), path.join(ctx.dataDir, 'plugins')]
    const found = dirs.filter(isDir).flatMap(dir => fs.readdirSync(dir)
      .filter(name => name.startsWith(PLUGIN_PREFIX))
      .map(name => path.join(dir, name))
      .filter(isDir))
    if (!found.length) return [{ id: 'plugins', title: 'Plugins', ...ok('No plugins installed') }]
    return found.map(dir => checkPlugin(ctx, dir, pluginConfig[path.basename(dir)]?.enabled === false))
  }
}

const CHECKS = [
  ['node', 'Node.js version'],
  ['dependencies', 'Dependencies'],
  ['client-build', 'Client build'],
  ['data', 'Data directory'],
  ['owner-key', 'Owner key file'],
  ['secret-files', 'Secret files'],
  ['docker', 'Docker'],
  ['compose', 'Compose services'],
  ['neo4j', 'Neo4j'],
  ['ipfs', 'IPFS'],
  ['ollama', 'Ollama'],
  ['embedding-model', 'Embedding model'],
  ['port', 'Server port'],
  ['pm2', 'PM2'],
  ['plugins', 'Plugins']
]

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// Replaces the home directory with ~ in every string of a nested value.
const scrubHome = (value, home) => {
  if (!home || home === path.parse(home).root) return value
  const pattern = new RegExp(`${escapeRegExp(home)}(?![\\w.-])`, 'g')
  const scrub = (v) => {
    if (typeof v === 'string') return v.replace(pattern, '~')
    if (Array.isArray(v)) return v.map(scrub)
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, val]) => [k, scrub(val)]))
    return v
  }
  return scrub(value)
}

// A check that throws or hangs becomes a fail result instead of breaking the report.
const settle = (fn, ctx) => new Promise(resolve => {
  const timer = setTimeout(() => resolve(fail(`No result within ${CHECK_TIMEOUT_MS / 1000}s`, 'Something on this machine is very slow to answer; run npm run doctor again')), CHECK_TIMEOUT_MS)
  Promise.resolve()
    .then(() => fn(ctx))
    .then(result => result, err => fail(`Check crashed: ${err?.message || err}`, 'Include this report in an issue'))
    .then(result => { clearTimeout(timer); resolve(result) })
})

const runDoctor = async (deps) => {
  const ctx = buildContext(deps)
  const results = await Promise.all(CHECKS.map(async ([id, title]) => {
    const result = await settle(checks[id], ctx)
    return Array.isArray(result) ? result : [{ id, title, ...result }]
  }))
  const list = results.flat()
  const summary = { ok: 0, warn: 0, fail: 0 }
  list.forEach(c => { summary[c.status] += 1 })
  const report = {
    tool: 'void-server doctor',
    generatedAt: new Date().toISOString(),
    version: ctx.pkg?.version || null,
    node: ctx.nodeVersion,
    platform: `${ctx.platform}/${ctx.arch || os.arch()}`,
    root: ctx.root,
    dataDir: ctx.dataDir,
    status: summary.fail ? 'fail' : (summary.warn ? 'warn' : 'ok'),
    summary,
    checks: list
  }
  return scrubHome(report, ctx.home)
}

const LABELS = { ok: ' OK ', warn: 'WARN', fail: 'FAIL' }

const formatText = (report) => {
  const lines = [
    `void-server doctor  v${report.version || '?'}  node ${report.node}  ${report.platform}`,
    `root: ${report.root}`,
    `data: ${report.dataDir}`,
    ''
  ]
  for (const c of report.checks) {
    lines.push(`[${LABELS[c.status]}] ${c.title}: ${c.detail}`)
    if (c.status !== 'ok' && c.hint) lines.push(`       hint: ${c.hint}`)
  }
  const { ok: okCount, warn: warnCount, fail: failCount } = report.summary
  lines.push('', `${okCount} ok, ${warnCount} warn, ${failCount} fail`)
  return `${lines.join('\n')}\n`
}

// ---------------------------------------------------------------------------
// Real probes
// ---------------------------------------------------------------------------

// Resolves { code, stdout, stderr, error } and never rejects. No shell.
const run = (file, args, { timeout = COMMAND_TIMEOUT_MS, cwd, env } = {}) => new Promise(resolve => {
  childProcess.execFile(file, args, { timeout, cwd, env, windowsHide: true, maxBuffer: 4 * 1024 * 1024, shell: false }, (error, stdout, stderr) => {
    resolve({
      code: error ? (typeof error.code === 'number' ? error.code : null) : 0,
      stdout: String(stdout || ''),
      stderr: String(stderr || ''),
      error: error ? { code: error.code, killed: error.killed, signal: error.signal, message: error.message } : null
    })
  })
})

// True when something accepts a TCP connection; the socket is closed right away.
const connect = (host, port, timeout = PROBE_TIMEOUT_MS) => new Promise(resolve => {
  const socket = net.createConnection({ host, port })
  const timer = setTimeout(() => done(false), timeout)
  function done (value) {
    clearTimeout(timer)
    socket.destroy()
    resolve(value)
  }
  socket.once('connect', () => done(true))
  socket.once('error', () => done(false))
})

// Resolves { ok, status, body, error }; status 0 when nothing answered. Credentials in the URL
// move to a Basic auth header (fetch refuses URLs that carry them).
const fetchJson = (url, { method = 'GET', timeout = PROBE_TIMEOUT_MS } = {}) => Promise.resolve()
  .then(() => {
    const target = new URL(url)
    const headers = {}
    if (target.username || target.password) {
      headers.Authorization = `Basic ${Buffer.from(`${decodeURIComponent(target.username)}:${decodeURIComponent(target.password)}`).toString('base64')}`
      target.username = ''
      target.password = ''
    }
    return fetch(target, { method, headers, signal: AbortSignal.timeout(timeout) })
  })
  .then(res => res.text().then(text => ({ ok: res.ok, status: res.status, body: parseJson(text).value ?? null })))
  .catch(err => ({ ok: false, status: 0, body: null, error: err?.message || String(err) }))

// process.kill(pid, 0) reports liveness only by throwing; EPERM means it exists under another user.
const isAlive = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return err.code === 'EPERM'
  }
}

const defaultDeps = () => ({
  root: path.join(__dirname, '..'),
  home: os.homedir(),
  env: process.env,
  platform: process.platform,
  arch: process.arch,
  nodeVersion: process.versions.node,
  execPath: process.execPath,
  run,
  connect,
  fetchJson,
  isAlive,
  write: (text) => process.stdout.write(text)
})

const USAGE = 'Usage: npm run doctor [-- --json]\n\nRead-only checks of this void-server install. Exits 1 when any check fails.\n'

const main = async (argv = process.argv.slice(2), overrides = {}) => {
  const deps = { ...defaultDeps(), ...overrides }
  if (argv.includes('--help') || argv.includes('-h')) {
    deps.write(USAGE)
    return 0
  }
  const report = await runDoctor(deps)
  deps.write(argv.includes('--json') ? `${JSON.stringify(report, null, 2)}\n` : formatText(report))
  return report.status === 'fail' ? 1 : 0
}

if (require.main === module) {
  main().then(code => { process.exitCode = code })
}

module.exports = { main, runDoctor, checks, buildContext, scrubHome, formatText, satisfiesRange, parseDotEnv, CAPABILITIES }
