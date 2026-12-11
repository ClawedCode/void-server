// Unit tests must never reach the owner's real services (a Neo4j, model server or IPFS node running on
// this machine): the runner points every endpoint at a port that refuses connections, whatever the shell
// exports, and gives each run a throwaway data dir.
const test = require('node:test')
const assert = require('node:assert/strict')
const { unitTestEnv } = require('../../scripts/test-unit')

test('the unit runner environment points Neo4j, Ollama and IPFS at a refused port', () => {
  const env = unitTestEnv({ NEO4J_URI: 'bolt://localhost:7687', OLLAMA_URL: 'http://localhost:11434', IPFS_API_URL: 'http://localhost:5001', PATH: '/bin' }, '/tmp/x')
  for (const name of ['NEO4J_URI', 'OLLAMA_URL', 'IPFS_API_URL']) assert.match(env[name], /127\.0\.0\.1:9$/, name)
  assert.equal(env.VOID_DATA_DIR, '/tmp/x/data')
  assert.equal(env.PATH, '/bin')
})

test('an explicit VOID_DATA_DIR is kept; the endpoints are still forced offline', () => {
  const env = unitTestEnv({ VOID_DATA_DIR: '/elsewhere', NEO4J_URI: 'bolt://localhost:7687' }, null)
  assert.equal(env.VOID_DATA_DIR, '/elsewhere')
  assert.match(env.NEO4J_URI, /127\.0\.0\.1:9$/)
})
