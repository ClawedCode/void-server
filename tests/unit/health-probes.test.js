// server/services/health-probes.js: each subsystem probe maps its service's own status call to
// ok/warn/fail. Services are injected, so no Neo4j, IPFS, Ollama or PM2 is needed.
const test = require('node:test')
const assert = require('node:assert/strict')
const { createHealthProbes } = require('../../server/services/health-probes')

const GiB = 1024 ** 3

const fakes = (overrides = {}) => ({
  bootstrap: false,
  dataDir: '/data',
  env: {},
  neo4j: () => ({ isMemoryEnabled: () => true, getFullStatus: async () => ({ connected: true, uri: 'bolt://localhost:7687' }) }),
  ipfs: () => ({ loadConfig: async () => ({ enabled: true, apiUrl: 'http://localhost:5001' }), checkDaemon: async () => ({ online: true, peerId: '12D3KooWabcdefghijklmnop' }) }),
  ollamaStatus: async () => ({ state: 'running', version: '0.9.0', endpoint: 'http://127.0.0.1:11434', models: ['nomic-embed-text:latest'], startHint: 'brew services start ollama' }),
  embedding: () => ({ model: 'nomic-embed-text', apiUrl: 'http://127.0.0.1:11434/v1', getAvailableModels: async () => ({ embedding: ['nomic-embed-text:latest'] }) }),
  getLoadFailures: () => [],
  getLoadedPlugins: () => [{ name: 'void-plugin-a' }, { name: 'void-plugin-b' }],
  statfs: async () => ({ bavail: 100 * GiB / 4096, bsize: 4096, blocks: 500 * GiB / 4096 }),
  runPm2: async () => { throw new Error('pm2 should not run') },
  ...overrides
})

const runProbe = async (deps, id) => {
  const found = createHealthProbes(deps).find(p => p.id === id)
  assert.ok(found, `no probe ${id}`)
  return found.run()
}

test('probe list: every subsystem in full mode; lite/bootstrap mode skips the Docker services', () => {
  assert.deepEqual(createHealthProbes(fakes()).map(p => p.id), ['neo4j', 'ipfs', 'ollama', 'embedding-model', 'plugins', 'disk', 'pm2'])
  assert.deepEqual(createHealthProbes(fakes({ bootstrap: true })).map(p => p.id), ['disk', 'pm2'])
  for (const p of createHealthProbes(fakes())) assert.equal(typeof p.label, 'string')
})

test('neo4j: ok connected, fail disconnected, ok when memory is off', async () => {
  assert.equal((await runProbe(fakes(), 'neo4j')).status, 'ok')
  const down = await runProbe(fakes({ neo4j: () => ({ isMemoryEnabled: () => true, getFullStatus: async () => ({ connected: false, uri: 'bolt://neo4j:secret@localhost:7687', error: { message: 'Connection refused' } }) }) }), 'neo4j')
  assert.equal(down.status, 'fail')
  assert.match(down.message, /Connection refused/)
  assert.doesNotMatch(JSON.stringify(down), /secret/)
  assert.match(down.hint, /docker compose up -d neo4j/)
  const off = await runProbe(fakes({ neo4j: () => ({ isMemoryEnabled: () => false, getFullStatus: async () => { throw new Error('should not connect') } }) }), 'neo4j')
  assert.equal(off.status, 'ok')
  assert.match(off.message, /off/)
})

test('ipfs: ok online, fail offline, ok when turned off; passes the probe timeout to checkDaemon', async () => {
  let seen = null
  const deps = fakes({ timeoutMs: 1234, ipfs: () => ({ loadConfig: async () => ({ enabled: true, apiUrl: 'http://localhost:5001' }), checkDaemon: async (opts) => { seen = opts; return { online: true, peerId: '12D3KooWabcdefghijklmnop' } } }) })
  assert.equal((await runProbe(deps, 'ipfs')).status, 'ok')
  assert.equal(seen.timeout, 1234)
  const down = await runProbe(fakes({ ipfs: () => ({ loadConfig: async () => ({ enabled: true, apiUrl: 'http://localhost:5001' }), checkDaemon: async () => { throw new Error('connect ECONNREFUSED') } }) }), 'ipfs')
  assert.equal(down.status, 'fail')
  assert.match(down.hint, /docker compose up -d ipfs/)
  const off = await runProbe(fakes({ ipfs: () => ({ loadConfig: async () => ({ enabled: false }), checkDaemon: async () => { throw new Error('no') } }) }), 'ipfs')
  assert.equal(off.status, 'ok')
})

test('ollama: ok running, warn stopped with the platform start hint', async () => {
  assert.equal((await runProbe(fakes(), 'ollama')).status, 'ok')
  const down = await runProbe(fakes({ ollamaStatus: async () => ({ state: 'stopped', endpoint: 'http://127.0.0.1:11434', models: [], startHint: 'brew services start ollama' }) }), 'ollama')
  assert.equal(down.status, 'warn')
  assert.equal(down.hint, 'brew services start ollama')
})

test('embedding-model: ok pulled, warn missing, warn unreachable', async () => {
  const ok = await runProbe(fakes(), 'embedding-model')
  assert.equal(ok.status, 'ok')
  assert.match(ok.message, /nomic-embed-text/)
  const missing = await runProbe(fakes({ embedding: () => ({ model: 'mxbai-embed-large', apiUrl: 'x', getAvailableModels: async () => ({ embedding: ['nomic-embed-text:latest'] }) }) }), 'embedding-model')
  assert.equal(missing.status, 'warn')
  assert.match(missing.hint, /ollama pull mxbai-embed-large/)
  const down = await runProbe(fakes({ embedding: () => ({ model: 'nomic-embed-text', apiUrl: 'http://127.0.0.1:11434/v1', getAvailableModels: async () => ({ embedding: [], error: 'Ollama is not reachable' }) }) }), 'embedding-model')
  assert.equal(down.status, 'warn')
})

test('plugins: ok with none failed, warn listing names (reasons in details)', async () => {
  const ok = await runProbe(fakes(), 'plugins')
  assert.equal(ok.status, 'ok')
  assert.match(ok.message, /2 plugins loaded/)
  const failures = [{ name: 'void-plugin-x', reason: 'Failed to initialize: boom' }, { name: 'void-plugin-y', reason: 'Failed to load: SyntaxError' }]
  const warn = await runProbe(fakes({ getLoadFailures: () => failures }), 'plugins')
  assert.equal(warn.status, 'warn')
  assert.match(warn.message, /void-plugin-x, void-plugin-y/)
  assert.doesNotMatch(warn.message, /boom/, 'reasons stay out of the (hashed) message')
  assert.deepEqual(warn.details, failures)
})

test('disk: ok with room, warn when low, fail when nearly full', async () => {
  const at = (freeGiB, totalGiB) => fakes({ statfs: async () => ({ bavail: freeGiB * GiB / 4096, bsize: 4096, blocks: totalGiB * GiB / 4096 }) })
  assert.equal((await runProbe(at(100, 500), 'disk')).status, 'ok')
  assert.equal((await runProbe(at(3, 500), 'disk')).status, 'warn')
  assert.equal((await runProbe(at(0.5, 500), 'disk')).status, 'fail')
  const msg = (await runProbe(at(100, 500), 'disk')).message
  assert.match(msg, /100\.0 GiB free of 500\.0 GiB/)
})

test('pm2: not under PM2, restart count from the env, from jlist, and unstable restarts warn', async () => {
  assert.match((await runProbe(fakes(), 'pm2')).message, /Not running under PM2/)
  const fromEnv = await runProbe(fakes({ env: { pm_id: '3', restart_time: '7', unstable_restarts: '0' } }), 'pm2')
  assert.equal(fromEnv.status, 'ok')
  assert.match(fromEnv.message, /7 restarts/)
  assert.equal(fromEnv.details.restarts, 7)
  let args = null
  const fromJlist = await runProbe(fakes({
    env: { pm_id: '3' },
    runPm2: async (a, opts) => { args = [a, opts]; return 'noise\n' + JSON.stringify([{ pm_id: 1, pm2_env: { restart_time: 99 } }, { pm_id: 3, pm2_env: { restart_time: 4, unstable_restarts: 2 } }]) }
  }), 'pm2')
  assert.deepEqual(args[0], ['jlist'])
  assert.ok(args[1].timeout > 0)
  assert.equal(fromJlist.status, 'warn')
  assert.match(fromJlist.message, /4 restarts/)
  assert.match(fromJlist.message, /2 unstable/)
})
