// Test code may only connect to the throwaway Neo4j test instance (bolt port 4432, docker-compose.test.yml)
// or a URI named in VOID_TEST_NEO4J_URI; a developer's real graph on 7687 is refused before any driver exists.
const test = require('node:test')
const assert = require('node:assert/strict')
const { spawnSync } = require('child_process')
const path = require('path')

const { assertTestNeo4jUri, TEST_NEO4J_URI } = require('../../scripts/lib/test-neo4j-guard')
const { OFFLINE } = require('../../scripts/test-unit')

test('the default test URI is the compose test instance on 4432', () => {
  assert.equal(TEST_NEO4J_URI, 'bolt://localhost:4432')
  assert.equal(assertTestNeo4jUri(TEST_NEO4J_URI, {}), TEST_NEO4J_URI)
})

test('the test instance port is accepted on any loopback address and scheme', () => {
  for (const uri of ['bolt://127.0.0.1:4432', 'neo4j://localhost:4432', 'bolt://[::1]:4432']) {
    assert.equal(assertTestNeo4jUri(uri, {}), uri)
  }
})

test('the default Neo4j port, other hosts and junk are refused loudly', () => {
  const refused = [
    'bolt://localhost:7687',
    'neo4j://127.0.0.1:7687',
    'bolt://localhost',
    'bolt://graph.example.com:4432',
    OFFLINE.NEO4J_URI, // the unit runner's dead address is not a test instance either
    'not a uri',
    '',
    undefined
  ]
  for (const uri of refused) {
    assert.throws(() => assertTestNeo4jUri(uri, {}), /Refusing to connect test code to Neo4j/, String(uri))
  }
  assert.throws(() => assertTestNeo4jUri('bolt://localhost:7687', {}), /VOID_TEST_NEO4J_URI/)
})

test('VOID_TEST_NEO4J_URI allows exactly the URI it names', () => {
  const env = { VOID_TEST_NEO4J_URI: 'bolt://neo4j-test:7687' }
  assert.equal(assertTestNeo4jUri('bolt://neo4j-test:7687', env), 'bolt://neo4j-test:7687')
  assert.throws(() => assertTestNeo4jUri('bolt://localhost:7687', env), /Refusing/)
})

test('the unit runner still forces Neo4j to the dead 127.0.0.1:9 address', () => {
  assert.equal(OFFLINE.NEO4J_URI, 'bolt://127.0.0.1:9')
})

test('seed-test-data refuses a real graph before it opens a connection', () => {
  const script = path.join(__dirname, '../../scripts/seed-test-data.js')
  const env = { PATH: process.env.PATH, NEO4J_URI: 'bolt://localhost:7687' }
  const out = spawnSync(process.execPath, [script, 'seed'], { env, encoding: 'utf8', timeout: 20000 })
  assert.notEqual(out.status, 0)
  assert.match(out.stderr, /Refusing to connect test code to Neo4j at bolt:\/\/localhost:7687/)
  assert.doesNotMatch(out.stdout, /Connecting to Neo4j/)
})
