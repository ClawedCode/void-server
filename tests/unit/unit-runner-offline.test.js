// Unit tests must never reach the owner's real services (a Neo4j, model server or IPFS node running on
// this machine): the runner points every endpoint at a port that refuses connections, whatever the shell
// exports, and gives each run a throwaway data dir. A failing test can never hang the run.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')
const { spawnSync } = require('child_process')
const { unitTestEnv, HANG_GUARD_ARGS } = require('../../scripts/test-unit')
const { tmpDir } = require('./helpers/tmp-dir')

test('the unit runner environment points Neo4j, Ollama, IPFS and the relay hub at a refused port', () => {
  const env = unitTestEnv({ NEO4J_URI: 'bolt://localhost:7687', OLLAMA_URL: 'http://localhost:11434', IPFS_API_URL: 'http://localhost:5001', RELAY_URL: 'https://relay.example', FEDERATION_AUTOSTART: 'true', PATH: '/bin' }, '/tmp/x')
  for (const name of ['NEO4J_URI', 'OLLAMA_URL', 'IPFS_API_URL', 'RELAY_URL']) assert.match(env[name], /127\.0\.0\.1:9$/, name)
  assert.equal(env.FEDERATION_AUTOSTART, 'false')
  assert.equal(env.VOID_DATA_DIR, '/tmp/x/data')
  assert.equal(env.PATH, '/bin')
})

test('an explicit VOID_DATA_DIR is kept; the endpoints are still forced offline', () => {
  const env = unitTestEnv({ VOID_DATA_DIR: '/elsewhere', NEO4J_URI: 'bolt://localhost:7687' }, null)
  assert.equal(env.VOID_DATA_DIR, '/elsewhere')
  assert.match(env.NEO4J_URI, /127\.0\.0\.1:9$/)
})

test('the unit runner environment drops a git hook\'s repository, index and work tree', () => {
  const env = unitTestEnv({ PATH: '/bin', GIT_DIR: '/repo/.git', GIT_WORK_TREE: '/repo', GIT_INDEX_FILE: '/repo/.git/index', GIT_COMMON_DIR: '/repo/.git', GIT_PREFIX: 'sub/', GIT_AUTHOR_NAME: 'kept' }, '/tmp/x')
  for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_PREFIX']) assert.equal(name in env, false, name)
  assert.equal(env.GIT_AUTHOR_NAME, 'kept')
  assert.equal(env.PATH, '/bin')
})

test('a file left with an open server by a throwing after hook fails by name instead of hanging the run', (t) => {
  const file = path.join(tmpDir('unit-runner-hang-', t), 'leak.test.js')
  fs.writeFileSync(file, [
    "const test = require('node:test')",
    "const http = require('http')",
    "test('cleanup that throws', (t) => {",
    '  const server = http.createServer().listen(0)',
    "  t.after(() => { throw new Error('cleanup failed') })",
    '  t.after(() => server.close()) // skipped: the hook before it threw',
    '})'
  ].join('\n'))
  // Unset, so the nested runner reports to stdout instead of to this test process
  const { NODE_TEST_CONTEXT: _context, ...env } = process.env
  const result = spawnSync(process.execPath, ['--test', '--test-reporter=spec', ...HANG_GUARD_ARGS, file], { env, encoding: 'utf8', timeout: 30000 })
  assert.equal(result.signal, null, 'the run ended by itself')
  assert.equal(result.status, 1)
  assert.match(result.stdout, /cleanup that throws/)
  assert.match(result.stdout, /cleanup failed/)
})
