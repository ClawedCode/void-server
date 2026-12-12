// DHT bootstrap between void-servers. Each node is a separate copy of the server's federation modules
// (its own identity, data dir, peer list and routing table) behind the real federation routes on a
// loopback port, so a node bootstraps from another exactly as it would across the network. Nothing
// else is contacted: Neo4j is stubbed out, the relay is never started and lookups that need a
// misbehaving node get a loopback fake.
const test = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('crypto')
const path = require('path')
const express = require('express')
const { tmpDir } = require('./helpers/tmp-dir')
const { listen } = require('./helpers/http-server')

Object.assign(process.env, {
  NEO4J_URI: 'bolt://127.0.0.1:9',
  RELAY_URL: 'http://127.0.0.1:9',
  FEDERATION_MODE: 'dht',
  // Every node here is on loopback, which only the owner's own setting lets through
  FEDERATION_ALLOW_PRIVATE_ENDPOINTS: 'true',
  FEDERATION_RATE_LIMIT_MAX: '1000'
})

const SERVER_DIR = path.join(__dirname, '../../server') + path.sep
const nodes = []

// A fresh copy of the server modules with its own data dir, serving the federation routes
const startNode = async (name) => {
  for (const key of Object.keys(require.cache)) if (key.startsWith(SERVER_DIR)) delete require.cache[key]
  process.env.VOID_DATA_DIR = tmpDir(`dht-network-${name}-`)

  const federationModule = require('../../server/services/federation/federation-service')
  const { getPeerService } = require('../../server/services/federation/peer-service')
  const dhtModule = require('../../server/services/federation/dht-service')
  const { getScheduler } = require('../../server/services/scheduler')
  require('../../server/services/core-notices').setNoticeStore({ notify: async () => {} })
  const routes = require('../../server/routes/federation')

  // Identity and peers without the relay connection and discovery timers; no Neo4j copy
  const federation = federationModule.getFederationService()
  federationModule.stop()
  getPeerService().isNeo4jAvailable = async () => false
  await federation.mirrorPeer('void-none') // loads this copy's peer service before the next copy replaces the cache

  const app = express()
  app.use(express.json())
  app.use('/api/federation', routes)
  const { url, close } = await listen(app)

  const dht = dhtModule.getDHTService()
  dht.getLocalEndpoint = () => url
  // The routes and the federation service both start the DHT; only the first call counts
  dht.initialize(federation)
  const table = dht.routingTable
  dht.initialize(federation)
  assert.equal(dht.routingTable, table)
  assert.ok(getScheduler().get('dht-refresh'))
  dht.stopRefreshLoop() // no initial bootstrap from the configured nodes: each test says whom to ask

  const node = { name, url, federation, dht, dhtModule, close, nodeId: dht.nodeId, serverId: federation.identity.serverId }
  nodes.push(node)
  return node
}

test.after(async () => {
  for (const node of nodes) {
    node.dht.stopRefreshLoop()
    await node.close()
  }
})
test.beforeEach((t) => t.mock.method(console, 'log', () => {}))

const until = async (check, ms = 5000) => {
  for (const deadline = Date.now() + ms; !check(); await new Promise(resolve => setTimeout(resolve, 20))) {
    if (Date.now() > deadline) assert.fail('timed out')
  }
}

test('/ping names the server and its public key', async () => {
  const node = await startNode('ping')
  const pong = await (await fetch(`${node.url}/api/federation/ping`, { method: 'POST' })).json()
  assert.equal(pong.serverId, node.serverId)
  assert.equal(pong.publicKey, node.federation.identity.publicKey)
  assert.equal(node.dhtModule.generateNodeId(pong.publicKey), node.nodeId)
})

test('a void-server bootstraps the DHT from another, and a third finds the first through it', async () => {
  const a = await startNode('a')
  const b = await startNode('b')
  const c = await startNode('c')

  a.dht.bootstrapNodes = [{ endpoint: b.url, name: 'b' }]
  const result = await a.dht.bootstrap()
  assert.deepEqual(result, { success: true, contacted: 1, added: 1 })
  assert.equal(a.dht.isBootstrapped, true)

  // A holds B in its routing table and peer list, under the key B answered with
  assert.equal(a.dht.routingTable.getNode(b.nodeId)?.endpoint, b.url)
  assert.deepEqual([a.federation.getPeer(b.serverId)?.endpoint, a.federation.getPeer(b.serverId)?.publicKey], [b.url, b.federation.identity.publicKey])
  // A's signed announcement put A into B's routing table and peer list
  assert.equal(b.dht.routingTable.getNode(a.nodeId)?.endpoint, a.url)
  assert.equal(b.federation.getPeer(a.serverId)?.endpoint, a.url)

  // C bootstraps from B and learns A from B's find-node answer; its announcement reaches A as well
  c.dht.bootstrapNodes = [{ endpoint: b.url, name: 'b' }]
  assert.deepEqual(await c.dht.bootstrap(), { success: true, contacted: 1, added: 1 })
  assert.equal(c.dht.routingTable.getNode(a.nodeId)?.endpoint, a.url)
  assert.equal(a.dht.routingTable.getNode(c.nodeId)?.endpoint, c.url)
  assert.equal(a.federation.getPeer(c.serverId)?.endpoint, c.url)
  assert.equal(b.dht.routingTable.getNode(c.nodeId)?.endpoint, c.url)
  // B pushes its own announcement to the newcomer as well (in the background)
  await until(() => Boolean(c.federation.getPeer(b.serverId)))

  const found = await c.dht.lookupNode(a.nodeId)
  assert.deepEqual([found.found, found.node.endpoint], [true, a.url])
})

test('a lookup stops after a bounded number of rounds, however many new nodes the answers name', async (t) => {
  const node = await startNode('lookup')
  const { generateNodeId, K, ALPHA, MAX_LOOKUP_ROUNDS } = node.dhtModule
  const madeUp = (endpoint) => {
    const publicKey = crypto.randomBytes(16).toString('hex')
    return { nodeId: generateNodeId(publicKey), endpoint, publicKey, serverId: 'void-madeup01' }
  }

  // Every answer names a bucketful of nodes nobody has seen, all at this same server
  let queries = 0
  const fake = express()
  fake.use(express.json())
  const server = await listen(fake, t)
  fake.post('/api/federation/dht/find-node', (req, res) => {
    queries++
    res.json({ success: true, nodes: Array.from({ length: K }, () => madeUp(server.url)) })
  })

  assert.ok(node.dht.learnNode(madeUp(server.url)))
  const closest = await node.dht.findNode(crypto.randomBytes(32).toString('hex'))
  assert.ok(queries > ALPHA, 'the lookup went past its first round')
  assert.ok(queries <= ALPHA * MAX_LOOKUP_ROUNDS, `${queries} queries`)
  assert.equal(closest.length, K)
})
