// scripts/doctor.js: every check's ok/warn/fail, home-path scrubbing, --json and the exit code.
// All probes (child processes, TCP, HTTP, pid liveness) are injected; nothing here needs Docker,
// Neo4j, IPFS, Ollama or PM2, and nothing touches the real data/ or home directory.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { runDoctor, checks, buildContext, scrubHome, formatText, main, satisfiesRange } = require('../../scripts/doctor')

const write = (file, text = '', mode) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text)
  if (mode !== undefined) fs.chmodSync(file, mode)
}

const setTime = (file, seconds) => fs.utimesSync(file, seconds, seconds)

const COMPOSE = `services:
  neo4j:
    image: neo4j:5-community
    ports:
      - "7687:7687"
  ipfs:
    image: ipfs/kubo:latest
  ollama:
    image: ollama/ollama:latest
    profiles: ["ollama"]

volumes:
  neo4j_data:
`

// A healthy checkout in a temp "home" directory.
const fixture = (t) => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-home-')))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const root = path.join(home, 'void-server')
  write(path.join(root, 'package.json'), JSON.stringify({ name: 'void-server', version: '1.2.3', engines: { node: '>=20' } }))
  write(path.join(root, 'package-lock.json'), '{}')
  write(path.join(root, 'node_modules', '.package-lock.json'), '{}')
  write(path.join(root, 'client', 'node_modules', '.package-lock.json'), '{}')
  write(path.join(root, 'client', 'src', 'main.jsx'), 'x')
  write(path.join(root, 'client', 'index.html'), 'x')
  write(path.join(root, 'client', 'dist', 'index.html'), 'x')
  setTime(path.join(root, 'package-lock.json'), 1000)
  setTime(path.join(root, 'node_modules', '.package-lock.json'), 2000)
  setTime(path.join(root, 'client', 'src', 'main.jsx'), 1000)
  setTime(path.join(root, 'client', 'index.html'), 1000)
  setTime(path.join(root, 'client', 'dist', 'index.html'), 2000)
  write(path.join(root, 'data_template', 'neo4j.json'), '{}')
  write(path.join(root, 'data_template', 'prompts', 'templates.json'), '{}')
  write(path.join(root, 'data', 'neo4j.json'), JSON.stringify({ uri: 'bolt://localhost:7687' }), 0o600)
  write(path.join(root, 'data', 'prompts', 'templates.json'), '{}')
  write(path.join(root, 'data', '.owner-key'), 'secret-owner-key-value', 0o600)
  write(path.join(root, 'docker-compose.yml'), COMPOSE)
  write(path.join(root, 'plugins', 'void-plugin-good', 'manifest.json'), JSON.stringify({ name: 'void-plugin-good', capabilities: ['ai'] }))
  write(path.join(root, 'plugins', 'void-plugin-good', 'package.json'), JSON.stringify({ main: 'server/index.js' }))
  write(path.join(root, 'plugins', 'void-plugin-good', 'server', 'index.js'), 'module.exports = () => {}')
  write(path.join(home, '.pm2', 'pm2.pid'), '4242')
  return { home, root }
}

const composePs = JSON.stringify([
  { Service: 'neo4j', State: 'running', Health: 'healthy' },
  { Service: 'ipfs', State: 'running', Health: 'healthy' }
])

// Fake probes for a fully healthy machine; override per test.
const fakeDeps = ({ home, root }, overrides = {}) => {
  const calls = []
  const runResults = {
    docker: { code: 0, stdout: '27.0.1\n', stderr: '' },
    'docker compose': { code: 0, stdout: composePs, stderr: '' },
    pm2: { code: 0, stdout: JSON.stringify([{ name: 'void-server', pm_id: 0, pm2_env: { status: 'online', restart_time: 2 } }]), stderr: '' },
    ...overrides.run
  }
  const httpResults = {
    'http://localhost:5001/api/v0/version': { ok: true, status: 200, body: { Version: '0.30.0' } },
    'http://127.0.0.1:11434/api/tags': { ok: true, status: 200, body: { models: [{ name: 'nomic-embed-text:latest' }] } },
    'http://127.0.0.1:4420/health': { ok: true, status: 200, body: { status: 'ok', version: '1.2.3' } },
    ...overrides.http
  }
  const open = { 'localhost:7687': true, '127.0.0.1:4420': false, ...overrides.tcp }
  return {
    calls,
    root,
    home,
    env: { ...overrides.env },
    platform: overrides.platform || 'linux',
    nodeVersion: overrides.nodeVersion || '22.1.0',
    isAlive: overrides.isAlive || ((pid) => pid === 4242),
    run: async (file, args, opts) => {
      calls.push({ kind: 'run', file, args, opts })
      const key = args[0] === 'compose' ? 'docker compose' : (file === 'docker' ? 'docker' : 'pm2')
      const result = runResults[key]
      if (typeof result === 'function') return result()
      return result
    },
    connect: async (host, port, timeout) => {
      calls.push({ kind: 'connect', host, port, timeout })
      return !!open[`${host}:${port}`]
    },
    fetchJson: async (url, opts = {}) => {
      calls.push({ kind: 'fetch', url, opts })
      return httpResults[url] || { ok: false, status: 0, error: 'connect ECONNREFUSED' }
    }
  }
}

const runCheck = async (deps, id) => checks[id](await buildContext(deps))

test('satisfiesRange understands common engines ranges', () => {
  assert.equal(satisfiesRange('22.1.0', '>=20'), true)
  assert.equal(satisfiesRange('18.19.0', '>=20'), false)
  assert.equal(satisfiesRange('20.11.1', '^20.10.0'), true)
  assert.equal(satisfiesRange('21.0.0', '^20.10.0'), false)
  assert.equal(satisfiesRange('20.5.0', '>=18 <21'), true)
  assert.equal(satisfiesRange('22.0.0', '18.x || 22.x'), true)
  assert.equal(satisfiesRange('19.0.0', '18.x || 22.x'), false)
})

test('node: ok inside engines, fail outside, warn without an engines field', async (t) => {
  const fx = fixture(t)
  assert.equal((await runCheck(fakeDeps(fx), 'node')).status, 'ok')
  const old = await runCheck(fakeDeps(fx, { nodeVersion: '18.0.0' }), 'node')
  assert.equal(old.status, 'fail')
  assert.match(old.hint, />=20/)
  write(path.join(fx.root, 'package.json'), JSON.stringify({ version: '1.2.3' }))
  assert.equal((await runCheck(fakeDeps(fx), 'node')).status, 'warn')
})

test('dependencies: ok when installed, warn when the lockfile is newer, fail when missing', async (t) => {
  const fx = fixture(t)
  assert.equal((await runCheck(fakeDeps(fx), 'dependencies')).status, 'ok')
  setTime(path.join(fx.root, 'package-lock.json'), 3000)
  const stale = await runCheck(fakeDeps(fx), 'dependencies')
  assert.equal(stale.status, 'warn')
  assert.match(stale.hint, /npm install/)
  fs.rmSync(path.join(fx.root, 'client', 'node_modules'), { recursive: true })
  const missing = await runCheck(fakeDeps(fx), 'dependencies')
  assert.equal(missing.status, 'fail')
  assert.match(missing.hint, /npm install --prefix client/)
})

test('client-build: ok when fresh, warn when sources are newer, fail when not built', async (t) => {
  const fx = fixture(t)
  assert.equal((await runCheck(fakeDeps(fx), 'client-build')).status, 'ok')
  setTime(path.join(fx.root, 'client', 'src', 'main.jsx'), 3000)
  const stale = await runCheck(fakeDeps(fx), 'client-build')
  assert.equal(stale.status, 'warn')
  assert.match(stale.hint, /npm run build/)
  fs.rmSync(path.join(fx.root, 'client', 'dist'), { recursive: true })
  assert.equal((await runCheck(fakeDeps(fx), 'client-build')).status, 'fail')
})

test('data: ok when seeded, warn on missing template entries, fail when data is not a directory', async (t) => {
  const fx = fixture(t)
  assert.equal((await runCheck(fakeDeps(fx), 'data')).status, 'ok')
  fs.rmSync(path.join(fx.root, 'data', 'prompts'), { recursive: true })
  const partial = await runCheck(fakeDeps(fx), 'data')
  assert.equal(partial.status, 'warn')
  assert.match(partial.detail, /prompts/)
  const other = path.join(fx.home, 'not-a-dir')
  write(other, 'x')
  const bad = await runCheck(fakeDeps(fx, { env: { VOID_DATA_DIR: other } }), 'data')
  assert.equal(bad.status, 'fail')
})

test('owner-key: ok at 0600, fail when group/other can read, warn when missing; never prints the key', async (t) => {
  const fx = fixture(t)
  const keyFile = path.join(fx.root, 'data', '.owner-key')
  const ok = await runCheck(fakeDeps(fx), 'owner-key')
  assert.equal(ok.status, 'ok')
  assert.match(ok.detail, /0600/)
  fs.chmodSync(keyFile, 0o644)
  const open = await runCheck(fakeDeps(fx), 'owner-key')
  assert.equal(open.status, 'fail')
  assert.match(open.detail, /0644/)
  assert.match(open.hint, /chmod 600/)
  assert.doesNotMatch(JSON.stringify(open), /secret-owner-key-value/)
  fs.rmSync(keyFile)
  assert.equal((await runCheck(fakeDeps(fx), 'owner-key')).status, 'warn')
})

test('secret-files: ok when absent or owner-only, fail naming each exposed file; never prints a secret', async (t) => {
  const fx = fixture(t)
  assert.equal((await runCheck(fakeDeps(fx), 'secret-files')).status, 'ok')
  const data = path.join(fx.root, 'data')
  write(path.join(data, 'wallets', 'wallets.json'), '{"seed":"do-not-print"}', 0o600)
  write(path.join(data, 'federation', 'identity.json'), '{"secretKey":"do-not-print"}', 0o600)
  assert.equal((await runCheck(fakeDeps(fx), 'secret-files')).status, 'ok')
  fs.chmodSync(path.join(data, 'wallets', 'wallets.json'), 0o640)
  fs.chmodSync(path.join(data, 'federation', 'identity.json'), 0o644)
  fs.mkdirSync(path.join(data, 'browsers', 'main'), { recursive: true, mode: 0o755 })
  fs.chmodSync(path.join(data, 'browsers', 'main'), 0o755)
  const open = await runCheck(fakeDeps(fx), 'secret-files')
  assert.equal(open.status, 'fail')
  assert.match(open.detail, /3 secrets/)
  assert.match(open.detail, /wallets\/wallets\.json \(wallet seeds\) 0640/)
  assert.match(open.detail, /federation\/identity\.json \(federation signing key\) 0644/)
  assert.match(open.detail, /browsers\/main \(secrets directory\) 0755/)
  assert.match(open.hint, /chmod 600 .*identity\.json/)
  assert.match(open.hint, /chmod 700 .*main/)
  assert.doesNotMatch(JSON.stringify(open), /do-not-print/)
  // The owner key has its own check
  fs.chmodSync(path.join(data, '.owner-key'), 0o644)
  assert.doesNotMatch((await runCheck(fakeDeps(fx), 'secret-files')).detail, /owner-key/)
  assert.equal((await runCheck(fakeDeps(fx, { platform: 'win32' }), 'secret-files')).status, 'ok')
})

test('docker: ok when the daemon answers, fail when missing or stopped, warn on timeout', async (t) => {
  const fx = fixture(t)
  const deps = fakeDeps(fx)
  const ok = await runCheck(deps, 'docker')
  assert.equal(ok.status, 'ok')
  const call = deps.calls.find(c => c.kind === 'run' && c.file === 'docker')
  assert.ok(Array.isArray(call.args))
  assert.ok(call.opts.timeout > 0)
  const missing = await runCheck(fakeDeps(fx, { run: { docker: { code: null, error: { code: 'ENOENT', message: 'spawn docker ENOENT' } } } }), 'docker')
  assert.equal(missing.status, 'fail')
  assert.match(missing.detail, /not installed/i)
  const stopped = await runCheck(fakeDeps(fx, { run: { docker: { code: 1, stdout: '', stderr: 'Cannot connect to the Docker daemon' } } }), 'docker')
  assert.equal(stopped.status, 'fail')
  assert.match(stopped.detail, /not running/i)
  const slow = await runCheck(fakeDeps(fx, { run: { docker: { code: null, error: { killed: true, signal: 'SIGTERM', message: 'timed out' } } } }), 'docker')
  assert.equal(slow.status, 'warn')
})

test('compose: ok when services are up, warn when unhealthy, fail when one is missing', async (t) => {
  const fx = fixture(t)
  const deps = fakeDeps(fx)
  assert.equal((await runCheck(deps, 'compose')).status, 'ok')
  const call = deps.calls.find(c => c.kind === 'run' && c.args[0] === 'compose')
  assert.deepEqual(call.args, ['compose', 'ps', '--format', 'json'])
  assert.equal(call.opts.cwd, fx.root)
  // Older compose prints one JSON object per line.
  const lines = [{ Service: 'neo4j', State: 'running', Health: 'starting' }, { Service: 'ipfs', State: 'running', Health: '' }]
    .map(o => JSON.stringify(o)).join('\n')
  const warn = await runCheck(fakeDeps(fx, { run: { 'docker compose': { code: 0, stdout: lines } } }), 'compose')
  assert.equal(warn.status, 'warn')
  assert.match(warn.detail, /neo4j/)
  const one = JSON.stringify([{ Service: 'neo4j', State: 'running', Health: 'healthy' }])
  const fail = await runCheck(fakeDeps(fx, { run: { 'docker compose': { code: 0, stdout: one } } }), 'compose')
  assert.equal(fail.status, 'fail')
  assert.match(fail.detail, /ipfs/)
  assert.match(fail.hint, /docker compose up -d/)
})

test('neo4j: ok when bolt answers, fail when not, warn when memory is off; host and port from config', async (t) => {
  const fx = fixture(t)
  const deps = fakeDeps(fx)
  assert.equal((await runCheck(deps, 'neo4j')).status, 'ok')
  const probe = deps.calls.find(c => c.kind === 'connect')
  assert.equal(probe.host, 'localhost')
  assert.equal(probe.port, 7687)
  assert.ok(probe.timeout > 0)
  assert.equal((await runCheck(fakeDeps(fx, { tcp: { 'localhost:7687': false } }), 'neo4j')).status, 'fail')
  write(path.join(fx.root, 'data', 'neo4j.json'), JSON.stringify({ uri: 'neo4j://db.internal:7999', memoryEnabled: false }))
  const offDeps = fakeDeps(fx)
  assert.equal((await runCheck(offDeps, 'neo4j')).status, 'warn')
  assert.deepEqual(offDeps.calls.filter(c => c.kind === 'connect').map(c => [c.host, c.port]), [['db.internal', 7999]])
})

test('neo4j: NEO4J_URI from .env overrides data/neo4j.json, and the process env overrides .env', async (t) => {
  const fx = fixture(t)
  write(path.join(fx.root, '.env'), '# comment\nNEO4J_URI="bolt://envfile:7001"\n')
  const fileDeps = fakeDeps(fx)
  await runCheck(fileDeps, 'neo4j')
  assert.deepEqual(fileDeps.calls.filter(c => c.kind === 'connect').map(c => [c.host, c.port]), [['envfile', 7001]])
  const envDeps = fakeDeps(fx, { env: { NEO4J_URI: 'bolt://procenv:7002' } })
  await runCheck(envDeps, 'neo4j')
  assert.deepEqual(envDeps.calls.filter(c => c.kind === 'connect').map(c => [c.host, c.port]), [['procenv', 7002]])
})

test('ipfs: ok when the API answers, warn on an HTTP error, fail when unreachable', async (t) => {
  const fx = fixture(t)
  const deps = fakeDeps(fx)
  const ok = await runCheck(deps, 'ipfs')
  assert.equal(ok.status, 'ok')
  const call = deps.calls.find(c => c.kind === 'fetch')
  assert.equal(call.opts.method, 'POST')
  assert.ok(call.opts.timeout > 0)
  const warn = await runCheck(fakeDeps(fx, { http: { 'http://localhost:5001/api/v0/version': { ok: false, status: 403, body: null } } }), 'ipfs')
  assert.equal(warn.status, 'warn')
  const fail = await runCheck(fakeDeps(fx, { http: { 'http://localhost:5001/api/v0/version': { ok: false, status: 0, error: 'ECONNREFUSED' } } }), 'ipfs')
  assert.equal(fail.status, 'fail')
  write(path.join(fx.root, 'data', 'ipfs.json'), JSON.stringify({ enabled: true, apiUrl: 'http://127.0.0.1:5009' }))
  const custom = fakeDeps(fx)
  await runCheck(custom, 'ipfs')
  assert.equal(custom.calls.find(c => c.kind === 'fetch').url, 'http://127.0.0.1:5009/api/v0/version')
})

test('ollama: ok when reachable, warn when not, fail when embeddings are assigned to it and it is down', async (t) => {
  const fx = fixture(t)
  assert.equal((await runCheck(fakeDeps(fx), 'ollama')).status, 'ok')
  const down = { http: { 'http://127.0.0.1:11434/api/tags': { ok: false, status: 0, error: 'ECONNREFUSED' } } }
  const warn = await runCheck(fakeDeps(fx, down), 'ollama')
  assert.equal(warn.status, 'warn')
  assert.match(warn.hint, /docker compose --profile ollama up -d/)
  assert.match((await runCheck(fakeDeps(fx, { ...down, platform: 'darwin' }), 'ollama')).hint, /brew services start ollama/)
  write(path.join(fx.root, 'data', 'ai-providers.json'), JSON.stringify({
    presets: { emb: { backend: 'ollama', endpoint: 'http://gpu-box:11434/v1' } },
    assignments: { embeddings: { preset: 'emb', model: 'mxbai-embed-large' } }
  }))
  const assigned = fakeDeps(fx)
  assert.equal((await runCheck(assigned, 'ollama')).status, 'fail')
  assert.equal(assigned.calls.find(c => c.kind === 'fetch').url, 'http://gpu-box:11434/api/tags')
})

test('embedding-model: ok when pulled, warn when missing or Ollama is down; OLLAMA_EMBEDDING_MODEL wins', async (t) => {
  const fx = fixture(t)
  assert.equal((await runCheck(fakeDeps(fx), 'embedding-model')).status, 'ok')
  const missing = await runCheck(fakeDeps(fx, { env: { OLLAMA_EMBEDDING_MODEL: 'mxbai-embed-large' } }), 'embedding-model')
  assert.equal(missing.status, 'warn')
  assert.match(missing.hint, /ollama pull mxbai-embed-large/)
  const down = await runCheck(fakeDeps(fx, { http: { 'http://127.0.0.1:11434/api/tags': { ok: false, status: 0 } } }), 'embedding-model')
  assert.equal(down.status, 'warn')
  const url = fakeDeps(fx, { env: { OLLAMA_URL: 'http://other:11434/v1' } })
  await runCheck(url, 'embedding-model')
  assert.equal(url.calls.find(c => c.kind === 'fetch').url, 'http://other:11434/api/tags')
})

test('port: ok when free or held by this server, warn on another version, fail when held by something else', async (t) => {
  const fx = fixture(t)
  const free = await runCheck(fakeDeps(fx), 'port')
  assert.equal(free.status, 'ok')
  assert.match(free.detail, /4420/)
  const held = await runCheck(fakeDeps(fx, { tcp: { '127.0.0.1:4420': true } }), 'port')
  assert.equal(held.status, 'ok')
  assert.match(held.detail, /void-server/)
  const other = await runCheck(fakeDeps(fx, {
    tcp: { '127.0.0.1:4420': true },
    http: { 'http://127.0.0.1:4420/health': { ok: true, status: 200, body: { status: 'ok', version: '0.9.0' } } }
  }), 'port')
  assert.equal(other.status, 'warn')
  const foreign = await runCheck(fakeDeps(fx, {
    tcp: { '127.0.0.1:5555': true },
    env: { PORT: '5555' },
    http: { 'http://127.0.0.1:5555/health': { ok: false, status: 404, body: null } }
  }), 'port')
  assert.equal(foreign.status, 'fail')
  assert.match(foreign.detail, /5555/)
})

test('pm2: ok when registered and online, warn when absent or daemon down, fail when errored', async (t) => {
  const fx = fixture(t)
  const deps = fakeDeps(fx)
  const ok = await runCheck(deps, 'pm2')
  assert.equal(ok.status, 'ok')
  const jlist = deps.calls.find(c => c.kind === 'run' && c.args.includes('jlist'))
  assert.ok(jlist.opts.timeout > 0)
  assert.equal(jlist.opts.env.PM2_HOME, path.join(fx.home, '.pm2'))
  const absent = await runCheck(fakeDeps(fx, { run: { pm2: { code: 0, stdout: '[]' } } }), 'pm2')
  assert.equal(absent.status, 'warn')
  assert.match(absent.hint, /npm start/)
  const errored = await runCheck(fakeDeps(fx, { run: { pm2: { code: 0, stdout: JSON.stringify([{ name: 'void-server', pm2_env: { status: 'errored' } }]) } } }), 'pm2')
  assert.equal(errored.status, 'fail')
  // Daemon not running: pm2 is never invoked (it would start a daemon).
  const idle = fakeDeps(fx, { isAlive: () => false })
  const down = await runCheck(idle, 'pm2')
  assert.equal(down.status, 'warn')
  assert.equal(idle.calls.filter(c => c.kind === 'run').length, 0)
  // PM2_HOME is honored.
  const custom = path.join(fx.home, 'custom-pm2')
  const customDeps = fakeDeps(fx, { env: { PM2_HOME: custom } })
  const res = await runCheck(customDeps, 'pm2')
  assert.equal(res.status, 'warn')
  assert.match(res.detail, /custom-pm2/)
})

test('plugins: ok for valid manifests and client-only plugins, warn on unknown capabilities, fail on broken JSON, a bad name, a missing server entry or a newer minServerVersion', async (t) => {
  const fx = fixture(t)
  const okResults = await runCheck(fakeDeps(fx), 'plugins')
  assert.deepEqual(okResults.map(r => [r.id, r.status]), [['plugin:void-plugin-good', 'ok']])
  write(path.join(fx.root, 'plugins', 'void-plugin-odd', 'manifest.json'), JSON.stringify({ name: 'void-plugin-odd', capabilities: ['teleport'], bodyLimit: '1gb' }))
  write(path.join(fx.root, 'plugins', 'void-plugin-odd', 'index.js'), '')
  write(path.join(fx.root, 'plugins', 'void-plugin-broken', 'manifest.json'), '{ not json')
  write(path.join(fx.root, 'data', 'plugins', 'void-plugin-misnamed', 'manifest.json'), JSON.stringify({ name: 'misnamed' }))
  write(path.join(fx.root, 'data', 'plugins', 'void-plugin-misnamed', 'index.js'), '')
  write(path.join(fx.root, 'plugins', 'void-plugin-pages', 'manifest.json'), JSON.stringify({ name: 'void-plugin-pages' }))
  write(path.join(fx.root, 'plugins', 'void-plugin-declared', 'manifest.json'), JSON.stringify({ name: 'void-plugin-declared', server: { entry: 'server/main.js' } }))
  write(path.join(fx.root, 'plugins', 'void-plugin-declared', 'server', 'main.js'), '')
  write(path.join(fx.root, 'plugins', 'void-plugin-gone', 'manifest.json'), JSON.stringify({ name: 'void-plugin-gone', server: { entry: 'server/index.js' } }))
  write(path.join(fx.root, 'plugins', 'void-plugin-badmain', 'manifest.json'), JSON.stringify({ name: 'void-plugin-badmain' }))
  write(path.join(fx.root, 'plugins', 'void-plugin-badmain', 'package.json'), JSON.stringify({ main: 'server/index.js' }))
  write(path.join(fx.root, 'plugins', 'void-plugin-future', 'manifest.json'), JSON.stringify({ name: 'void-plugin-future', minServerVersion: '99.0.0' }))
  write(path.join(fx.root, 'plugins', 'void-plugin-future', 'index.js'), '')
  const results = Object.fromEntries((await runCheck(fakeDeps(fx), 'plugins')).map(r => [r.id, r]))
  assert.equal(results['plugin:void-plugin-good'].status, 'ok')
  assert.equal(results['plugin:void-plugin-odd'].status, 'warn')
  assert.match(results['plugin:void-plugin-odd'].detail, /teleport/)
  assert.match(results['plugin:void-plugin-odd'].detail, /bodyLimit/)
  assert.equal(results['plugin:void-plugin-broken'].status, 'fail')
  assert.match(results['plugin:void-plugin-broken'].detail, /manifest\.json/)
  assert.equal(results['plugin:void-plugin-misnamed'].status, 'fail')
  assert.equal(results['plugin:void-plugin-pages'].status, 'ok')
  assert.match(results['plugin:void-plugin-pages'].detail, /client only/)
  assert.equal(results['plugin:void-plugin-declared'].status, 'ok')
  assert.match(results['plugin:void-plugin-gone'].detail, /server\.entry "server\/index\.js" not found/)
  assert.equal(results['plugin:void-plugin-gone'].status, 'fail')
  assert.equal(results['plugin:void-plugin-badmain'].status, 'fail')
  assert.equal(results['plugin:void-plugin-future'].status, 'fail')
  assert.match(results['plugin:void-plugin-future'].detail, /requires void-server 99\.0\.0/)
})

test('plugins: the disabled state comes from data/config/plugins.json, or the legacy config/plugins.json before it is migrated', async (t) => {
  const fx = fixture(t)
  const detail = async () => (await runCheck(fakeDeps(fx), 'plugins')).find(r => r.id === 'plugin:void-plugin-good').detail
  assert.doesNotMatch(await detail(), /disabled/)
  write(path.join(fx.root, 'config', 'plugins.json'), JSON.stringify({ 'void-plugin-good': { enabled: false } }))
  assert.match(await detail(), /disabled/)
  write(path.join(fx.root, 'data', 'config', 'plugins.json'), JSON.stringify({ 'void-plugin-good': { enabled: true } }))
  assert.doesNotMatch(await detail(), /disabled/, 'the data dir copy wins')
})

test('plugins: a worker plugin reports its last saved worker state; a crashed worker warns with its code', async (t) => {
  const fx = fixture(t)
  write(path.join(fx.root, 'plugins', 'void-plugin-bot', 'manifest.json'), JSON.stringify({ name: 'void-plugin-bot', capabilities: ['worker'] }))
  write(path.join(fx.root, 'plugins', 'void-plugin-bot', 'index.js'), '')
  const statusFile = path.join(fx.root, 'data', 'plugin-workers', 'status.json')
  const check = async () => (await runCheck(fakeDeps(fx), 'plugins')).find(r => r.id === 'plugin:void-plugin-bot')

  assert.match((await check()).detail, /worker has not run yet/)
  write(statusFile, JSON.stringify({ version: 1, workers: { 'void-plugin-bot': { state: 'running', lastErrorCode: null, updatedAt: '2026-12-11T10:00:00.000Z' } } }))
  const running = await check()
  assert.equal(running.status, 'ok')
  assert.match(running.detail, /worker running/)
  write(statusFile, JSON.stringify({ version: 1, workers: { 'void-plugin-bot': { state: 'crashed', lastErrorCode: 'AUTH', gaveUp: true, updatedAt: '2026-12-11T10:00:00.000Z' } } }))
  const crashed = await check()
  assert.equal(crashed.status, 'warn')
  assert.match(crashed.detail, /worker crashed \(AUTH\)/)
  assert.match(crashed.detail, /gave up/)
})

test('scrubHome replaces the home directory everywhere in nested values', () => {
  const home = '/home/someone'
  const out = scrubHome({ a: '/home/someone/void-server/data', b: ['x /home/someone/y', 3], c: { d: '/home/someone' }, e: '/home/someoneelse/z' }, home)
  assert.deepEqual(out, { a: '~/void-server/data', b: ['x ~/y', 3], c: { d: '~' }, e: '/home/someoneelse/z' })
})

test('runDoctor: report has every check, paths scrubbed, and fails when any check fails', async (t) => {
  const fx = fixture(t)
  const report = await runDoctor(fakeDeps(fx))
  const ids = report.checks.map(c => c.id)
  for (const id of ['node', 'dependencies', 'client-build', 'data', 'owner-key', 'secret-files', 'docker', 'compose', 'neo4j', 'ipfs', 'ollama', 'embedding-model', 'port', 'pm2', 'plugin:void-plugin-good']) {
    assert.ok(ids.includes(id), `missing check ${id}`)
  }
  for (const c of report.checks) {
    assert.ok(['ok', 'warn', 'fail'].includes(c.status), `${c.id} status ${c.status}`)
    assert.equal(typeof c.detail, 'string')
    if (c.status !== 'ok') assert.equal(typeof c.hint, 'string', `${c.id} needs a hint`)
  }
  assert.equal(report.status, 'ok')
  const text = JSON.stringify(report) + formatText(report)
  assert.equal(text.includes(fx.home), false, 'home directory leaked')
  assert.match(report.root, /^~\//)

  const broken = await runDoctor(fakeDeps(fx, { nodeVersion: '16.0.0' }))
  assert.equal(broken.status, 'fail')
  assert.ok(broken.summary.fail >= 1)
})

test('a check that throws becomes a fail instead of crashing the report', async (t) => {
  const fx = fixture(t)
  const deps = fakeDeps(fx)
  deps.connect = async () => { throw new Error('boom') }
  const report = await runDoctor(deps)
  const neo4j = report.checks.find(c => c.id === 'neo4j')
  assert.equal(neo4j.status, 'fail')
  assert.match(neo4j.detail, /boom/)
})

test('main: --json prints the machine-readable report; exit code follows the worst status', async (t) => {
  const fx = fixture(t)
  let out = ''
  const code = await main(['--json'], { ...fakeDeps(fx), write: (s) => { out += s } })
  assert.equal(code, 0)
  const parsed = JSON.parse(out)
  assert.equal(parsed.status, 'ok')
  assert.ok(Array.isArray(parsed.checks))
  assert.equal(out.includes(fx.home), false)

  let text = ''
  const failCode = await main([], { ...fakeDeps(fx, { nodeVersion: '16.0.0' }), write: (s) => { text += s } })
  assert.equal(failCode, 1)
  assert.match(text, /FAIL/)
  assert.match(text, /Node\.js/)
  assert.equal(text.includes(fx.home), false)

  // Warnings alone do not fail the run.
  const warnCode = await main(['--json'], { ...fakeDeps(fx, { isAlive: () => false }), write: () => {} })
  assert.equal(warnCode, 0)
})

test('doctor.js requires only Node built-ins (directly or through checkout files that do)', () => {
  const doctorFile = path.join(__dirname, '../../scripts/doctor.js')
  const source = fs.readFileSync(doctorFile, 'utf8')
  const builtins = new Set(require('module').builtinModules)
  const visit = (file, seen = new Set()) => {
    if (seen.has(file)) return
    seen.add(file)
    const text = fs.readFileSync(file, 'utf8')
    for (const [, name] of text.matchAll(/require\(\s*['"]([^'"]+)['"]\s*\)/g)) {
      if (name.startsWith('.')) visit(require.resolve(path.resolve(path.dirname(file), name)), seen)
      else assert.ok(builtins.has(name.replace(/^node:/, '')), `${path.relative(path.dirname(doctorFile), file)} requires non-built-in ${name}`)
    }
  }
  visit(doctorFile)
  assert.doesNotMatch(source, /shell\s*:\s*true/)
  // child_process exec/execSync (RegExp#exec is fine)
  assert.doesNotMatch(source, /(?<![\w$.])exec(Sync)?\s*\(|\.execSync\s*\(|childProcess\.exec\s*\(/)
})

test('doctor plugin capabilities match the plugin loader', () => {
  const { CAPABILITIES } = require('../../scripts/doctor')
  assert.deepEqual(CAPABILITIES, require('../../server/plugin-loader').CAPABILITIES)
})
