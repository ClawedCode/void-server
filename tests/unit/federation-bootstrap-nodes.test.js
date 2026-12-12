// Bootstrap node list (the built-in node is the relay hub, in code; only custom nodes on disk) and the
// DHT routes, which leave the DHT service untouched unless FEDERATION_MODE is dht. The federation
// service is a stub, so no relay, DHT bootstrap node or Neo4j is contacted.
process.env.NEO4J_URI = 'bolt://127.0.0.1:9'
// The relay hub, and so the built-in bootstrap node (a reserved name: it never resolves)
const HUB = 'https://hub.example'
process.env.RELAY_URL = HUB

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')

process.env.VOID_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'void-bootstrap-nodes-'))

const express = require('express')
const bootstrap = require('../../server/services/federation/bootstrap-nodes')
const federation = require('../../server/services/federation/federation-service')
const dht = require('../../server/services/federation/dht-service')
const { getScheduler } = require('../../server/services/scheduler')

// Only DHT mode reaches the service; the routes read the mode without creating it.
federation.getFederationService = () => ({
  getFederationMode: bootstrap.getFederationMode,
  identity: { publicKey: 'unit-test-public-key', serverId: 'void-unittest' }
})
const routes = require('../../server/routes/federation')

const DEFAULT = bootstrap.DEFAULT_RELAY_URL
const readFile = () => JSON.parse(fs.readFileSync(bootstrap.BOOTSTRAP_PATH, 'utf8'))
const reset = (nodes) => {
  fs.mkdirSync(path.dirname(bootstrap.BOOTSTRAP_PATH), { recursive: true })
  fs.writeFileSync(bootstrap.BOOTSTRAP_PATH, JSON.stringify(nodes))
}

let call = null
let server = null
test.before(async () => {
  const app = express()
  app.use(express.json())
  app.use('/api/federation', routes)
  server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  const { port } = server.address()
  call = async (method, route, body) => {
    const res = await fetch(`http://127.0.0.1:${port}/api/federation${route}`, {
      method,
      headers: { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body)
    })
    return { status: res.status, body: await res.json() }
  }
})
test.after(() => {
  delete process.env.FEDERATION_MODE
  delete process.env.RELAY_URL
  dht.stop()
  fs.rmSync(process.env.VOID_DATA_DIR, { recursive: true, force: true })
  return new Promise(resolve => server.close(resolve))
})
test.beforeEach((t) => {
  t.mock.method(console, 'log', () => {})
  delete process.env.FEDERATION_MODE
})

test('loading drops persisted copies of the default hub and repeats, and rewrites the file once', () => {
  reset([
    { endpoint: DEFAULT, name: 'ClawedCode Primary', trusted: true, protected: true },
    { endpoint: 'https://peer.example', name: 'a' },
    { endpoint: `${DEFAULT}/`, name: 'ClawedCode Primary' },
    { endpoint: 'https://peer.example/', name: 'a again' },
    { name: 'no endpoint' }
  ])
  assert.deepEqual(bootstrap.loadCustomBootstrapNodes(), [{ endpoint: 'https://peer.example', name: 'a' }])
  assert.deepEqual(readFile(), [{ endpoint: 'https://peer.example', name: 'a' }])
  assert.deepEqual(bootstrap.getBootstrapNodes().map(n => n.endpoint), [HUB, 'https://peer.example'])
})

test('adding persists only custom nodes, each endpoint once', () => {
  reset([])
  assert.equal(bootstrap.addBootstrapNode(HUB, 'dup of built-in'), false)
  assert.equal(bootstrap.addBootstrapNode(DEFAULT, 'the default hub'), false)
  assert.equal(bootstrap.addBootstrapNode('https://one.example', 'one'), true)
  assert.equal(bootstrap.addBootstrapNode('https://one.example/', 'one again'), false)
  assert.equal(bootstrap.addBootstrapNode('https://two.example', 'two'), true)
  assert.deepEqual(readFile(), [
    { endpoint: 'https://one.example', name: 'one' },
    { endpoint: 'https://two.example', name: 'two' }
  ])
  assert.equal(bootstrap.getBootstrapNodes().filter(n => n.endpoint === HUB).length, 1)
})

test('a missing or unreadable file means no custom nodes', (t) => {
  fs.rmSync(bootstrap.BOOTSTRAP_PATH, { force: true })
  assert.deepEqual(bootstrap.loadCustomBootstrapNodes(), [])
  t.mock.method(console, 'error', () => {})
  fs.writeFileSync(bootstrap.BOOTSTRAP_PATH, '{not json')
  assert.deepEqual(bootstrap.loadCustomBootstrapNodes(), [])
})

test('the relay URL defaults to the built-in hub and follows RELAY_URL, and so does the built-in node', (t) => {
  t.after(() => { process.env.RELAY_URL = HUB })
  reset([{ endpoint: 'https://relay.example', name: 'custom copy of the hub' }, { endpoint: 'https://peer.example', name: 'a' }])
  const builtIn = () => bootstrap.getBootstrapNodes().filter(n => n.protected)

  delete process.env.RELAY_URL
  assert.equal(bootstrap.getRelayUrl(), DEFAULT)
  assert.deepEqual(builtIn(), [{ endpoint: DEFAULT, name: 'ClawedCode Primary', trusted: true, protected: true }])

  // Stored as an origin; a custom node at the hub's address is left out while the hub is there, and kept on disk
  process.env.RELAY_URL = 'https://Relay.example/hub/'
  assert.equal(bootstrap.getRelayUrl(), 'https://Relay.example/hub/')
  assert.deepEqual(builtIn(), [{ endpoint: 'https://relay.example', name: 'Relay hub', trusted: true, protected: true }])
  assert.deepEqual(bootstrap.getBootstrapNodes().map(n => n.endpoint), ['https://relay.example', 'https://peer.example'])
  assert.equal(readFile().length, 2)

  // A hub on this machine is the owner's own setting: it is the built-in node too
  process.env.RELAY_URL = 'http://localhost:4430'
  assert.deepEqual(builtIn().map(n => n.endpoint), ['http://localhost:4430'])

  // A relay URL that is not http(s) gives no built-in node (and the default hub is not contacted instead)
  process.env.RELAY_URL = 'not a url'
  assert.deepEqual(builtIn(), [])
  assert.deepEqual(bootstrap.getBootstrapNodes().map(n => n.endpoint), ['https://relay.example', 'https://peer.example'])
})

test('in relay mode the DHT routes report it disabled and never start the DHT', async () => {
  reset([{ endpoint: 'https://peer.example', name: 'a' }])

  const status = await call('GET', '/dht/status')
  assert.equal(status.status, 200)
  assert.equal(status.body.success, true)
  assert.equal(status.body.enabled, false)
  assert.equal(status.body.mode, 'relay')
  assert.equal(status.body.nodeId, null)
  assert.equal(status.body.bootstrapNodes, 2)

  const nodes = await call('GET', '/dht/nodes')
  assert.deepEqual(nodes.body, { success: true, enabled: false, count: 0, nodes: [] })

  const list = await call('GET', '/dht/bootstrap-nodes')
  assert.deepEqual(list.body.bootstrapNodes.map(n => n.endpoint), [HUB, 'https://peer.example'])

  for (const [method, route, body] of [
    ['POST', '/dht/announce', {}],
    ['POST', '/dht/peer-push', {}],
    ['POST', '/dht/find-node', { targetId: 'abc' }],
    ['GET', '/dht/lookup/abc123'],
    ['POST', '/peers/connect-by-id', { nodeId: 'abc' }]
  ]) {
    const res = await call(method, route, body)
    assert.equal(res.status, 409, route)
    assert.equal(res.body.enabled, false, route)
  }

  assert.equal(dht.getDHTService().nodeId, null)
  assert.equal(getScheduler().get('dht-refresh'), null)
})

test('in DHT mode the status route starts the DHT and reports it enabled', async () => {
  process.env.FEDERATION_MODE = 'dht'
  dht.getDHTService().bootstrap = async () => {}
  const status = await call('GET', '/dht/status')
  assert.equal(status.body.enabled, true)
  assert.equal(status.body.mode, 'dht')
  assert.match(status.body.nodeId, /^[a-f0-9]{64}$/)
  assert.ok(getScheduler().get('dht-refresh'))

  // The announcement checks still run in DHT mode (relay-mode e2e runs can no longer reach them)
  const publicKey = 'unit-test-peer-key'
  const announcement = {
    nodeId: dht.generateNodeId(publicKey),
    endpoint: 'https://example.com',
    publicKey,
    serverId: 'void-peer',
    capabilities: ['memory'],
    timestamp: Date.now()
  }
  const unsigned = await call('POST', '/dht/announce', announcement)
  assert.equal(unsigned.status, 400)
  assert.equal(unsigned.body.error, 'Signed announcement required')
  const expired = await call('POST', '/dht/announce', { ...announcement, timestamp: Date.now() - 10 * 60 * 1000, signature: 'x' })
  assert.equal(expired.status, 400)
  assert.match(expired.body.error, /expired/)
  const unsignedPush = await call('POST', '/dht/peer-push', announcement)
  assert.equal(unsignedPush.status, 400)
  assert.equal(unsignedPush.body.error, 'Signed announcement required')
  const mismatched = await call('POST', '/dht/announce', { ...announcement, nodeId: 'f'.repeat(64) })
  assert.equal(mismatched.body.error, 'nodeId does not match publicKey')
  dht.stop()
})
