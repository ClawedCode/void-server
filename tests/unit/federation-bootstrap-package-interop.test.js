// A standalone @clawedcode/federation-bootstrap node (what a third-party server runs) and full
// void-server nodes on one network. Each void-server is a separate copy of the server's federation
// modules (its own identity, data dir, peer list and routing table) behind the real federation routes
// on a loopback port; the package node is createFederationBootstrap behind a plain http server. They
// bootstrap from each other, look each other up, verify each other and discover through each other
// exactly as across the network. Neo4j is stubbed out and the relay hub is never contacted.
const test = require('node:test')
const assert = require('node:assert/strict')
const http = require('http')
const path = require('path')
const express = require('express')
const fb = require('@clawedcode/federation-bootstrap')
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
const closers = []

// A fresh copy of the server modules with its own data dir, serving the federation routes
const startVoidServer = async (name) => {
  for (const key of Object.keys(require.cache)) if (key.startsWith(SERVER_DIR)) delete require.cache[key]
  process.env.VOID_DATA_DIR = tmpDir(`package-interop-${name}-`)

  const federationModule = require('../../server/services/federation/federation-service')
  const { getPeerService } = require('../../server/services/federation/peer-service')
  const dhtModule = require('../../server/services/federation/dht-service')
  require('../../server/services/core-notices').setNoticeStore({ notify: async () => {} })
  const routes = require('../../server/routes/federation')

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
  dht.initialize(federation)
  dht.stopRefreshLoop() // no initial bootstrap from the configured nodes: each test says whom to ask

  closers.push(async () => { dht.stopRefreshLoop(); await close() })
  return { url, federation, dht, nodeId: dht.nodeId, serverId: federation.identity.serverId }
}

// A node made only with the package, as a third-party server would run it
const startPackageNode = async (options = {}) => {
  const server = http.createServer()
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${server.address().port}`
  const node = fb.createFederationBootstrap({
    dataDir: tmpDir('package-interop-node-'),
    publicUrl: url,
    relayUrl: null,
    allowPrivateEndpoints: true,
    capabilities: ['dht-bootstrap'],
    ...options
  })
  server.on('request', node.listener)
  closers.push(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve) }))
  return { url, node, nodeId: node.identity.nodeId, serverId: node.identity.serverId }
}

test.after(async () => {
  for (const close of closers) await close()
})
test.beforeEach((t) => t.mock.method(console, 'log', () => {}))

const until = async (check, ms = 5000) => {
  for (const deadline = Date.now() + ms; !check(); await new Promise(resolve => setTimeout(resolve, 20))) {
    if (Date.now() > deadline) assert.fail('timed out')
  }
}

test('a void-server bootstraps from a package node, and a second void-server finds the first through it', async () => {
  const hub = await startPackageNode()
  const a = await startVoidServer('a')
  const b = await startVoidServer('b')

  a.dht.bootstrapNodes = [{ endpoint: hub.url, name: 'package node' }]
  assert.deepEqual(await a.dht.bootstrap(), { success: true, contacted: 1, added: 1 })

  // A holds the package node in its routing table and peer list, under the key it answered with
  assert.equal(a.dht.routingTable.getNode(hub.nodeId)?.endpoint, hub.url)
  assert.deepEqual([a.federation.getPeer(hub.serverId)?.endpoint, a.federation.getPeer(hub.serverId)?.publicKey], [hub.url, hub.node.identity.publicKey])
  // A's signed announcement, checked by the package, put A into the package node's table
  assert.equal(hub.node.dht.routingTable.getNode(a.nodeId)?.endpoint, a.url)

  // B bootstraps from the package node, learns A from its find-node answer, and its announcement
  // reaches A through the package node's push
  b.dht.bootstrapNodes = [{ endpoint: hub.url, name: 'package node' }]
  assert.deepEqual(await b.dht.bootstrap(), { success: true, contacted: 1, added: 1 })
  assert.equal(b.dht.routingTable.getNode(a.nodeId)?.endpoint, a.url)
  await until(() => a.federation.getPeer(b.serverId)?.endpoint === b.url)
  assert.equal(a.dht.routingTable.getNode(b.nodeId)?.endpoint, b.url)

  const found = await b.dht.lookupNode(a.nodeId)
  assert.deepEqual([found.found, found.node.endpoint], [true, a.url])
})

test('a package node bootstraps from a void-server and looks up a node the void-server knows', async () => {
  const a = await startVoidServer('c')
  const other = await startPackageNode()
  const joining = await startPackageNode({ bootstrapNodes: [{ endpoint: a.url, name: 'void-server' }] })

  // The void-server learns the other package node from that node's own signed announcement
  other.node.addBootstrapNode(a.url, 'void-server')
  assert.deepEqual(await other.node.bootstrap(), { success: true, contacted: 1, added: 1 })
  assert.equal(a.dht.routingTable.getNode(other.nodeId)?.endpoint, other.url)
  assert.equal(a.federation.getPeer(other.serverId)?.endpoint, other.url)

  const peers = []
  joining.node.on('peer', peer => peers.push(peer))
  assert.deepEqual(await joining.node.bootstrap(), { success: true, contacted: 1, added: 1 })
  assert.deepEqual(peers[0], { serverId: a.serverId, publicKey: a.federation.identity.publicKey, capabilities: a.federation.capabilities, endpoint: a.url, source: 'bootstrap' })
  // The void-server answered find-node with the other package node, and pushed itself back
  assert.equal(joining.node.dht.routingTable.getNode(other.nodeId)?.endpoint, other.url)
  const found = await joining.node.lookup(other.nodeId)
  assert.deepEqual([found.found, found.node.serverId], [true, other.serverId])
})

test('each side verifies the other with the challenge-response protocol', async () => {
  const a = await startVoidServer('d')
  const pkg = await startPackageNode()

  // The void-server's owner adds the package node by its URL and verifies it
  const manifest = await (await fetch(`${pkg.url}/api/federation/manifest`)).json()
  a.federation.addPeer(manifest.manifest, pkg.url, { byOwner: true, reached: true })
  assert.deepEqual(await a.federation.verifyPeer(pkg.serverId), { success: true, verified: true, serverId: pkg.serverId, trustLevel: 'verified' })

  // The package node checks a void-server's answer the same way
  const challenge = fb.generateChallenge()
  const answer = await (await fetch(`${a.url}/api/federation/verify/respond`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ challenge, serverId: pkg.serverId })
  })).json()
  const expected = { serverId: a.serverId, publicKey: a.federation.identity.publicKey }
  assert.equal(fb.verificationAnswerError(answer, { challenge, verifierId: pkg.serverId, expected }), null)
})

test('relay-mode discovery reads a package node\'s manifest and peer list', async (t) => {
  const pkg = await startPackageNode()
  const listed = await startVoidServer('listed')
  const a = await startVoidServer('e')

  // The package node knows a void-server
  pkg.node.addBootstrapNode(listed.url)
  await pkg.node.bootstrap()
  assert.ok(pkg.node.dht.routingTable.getNode(listed.nodeId))

  // A's relay hub (and so its built-in bootstrap node) is the package node
  t.after(() => { process.env.RELAY_URL = 'http://127.0.0.1:9' })
  process.env.RELAY_URL = pkg.url
  const result = await a.federation.bootstrapFromKnownNodes()
  assert.deepEqual(result, { discovered: 2, total: 1 })
  assert.deepEqual([a.federation.getPeer(pkg.serverId)?.endpoint, a.federation.getPeer(pkg.serverId)?.trustLevel], [pkg.url, 'trusted'])
  assert.equal(a.federation.getPeer(listed.serverId)?.endpoint, listed.url)
})
