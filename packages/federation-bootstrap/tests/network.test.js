// Bootstrap nodes made with createFederationBootstrap, each behind a plain http server on a loopback
// port, finding each other exactly as they would across the network. Nothing else is contacted: the
// built-in relay hub is switched off (relayUrl: null).
'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('crypto')
const fs = require('fs')
const http = require('http')
const os = require('os')
const path = require('path')
const fb = require('..')

const dirs = []
const servers = []

const tmpDir = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-network-'))
  dirs.push(dir)
  return dir
}

// A node on a free loopback port, announcing that address
async function startNode(options = {}) {
  const server = http.createServer()
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${server.address().port}`
  const federation = fb.createFederationBootstrap({
    dataDir: options.dataDir || tmpDir(),
    publicUrl: url,
    relayUrl: null,
    allowPrivateEndpoints: true,
    ...options
  })
  server.on('request', federation.listener)
  servers.push(server)
  return { url, federation, nodeId: federation.identity.nodeId, serverId: federation.identity.serverId }
}

test.after(async () => {
  for (const server of servers) {
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
  }
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true })
})

const call = async (url, method, route, body, headers = {}) => {
  const res = await fetch(`${url}/api/federation${route}`, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body)
  })
  return { status: res.status, body: await res.json() }
}

const until = async (check, ms = 5000) => {
  for (const deadline = Date.now() + ms; !check(); await new Promise(resolve => setTimeout(resolve, 20))) {
    if (Date.now() > deadline) assert.fail('timed out')
  }
}

test('createFederationBootstrap needs a data directory and a usable public URL', () => {
  assert.throws(() => fb.createFederationBootstrap({}), /dataDir is required/)
  assert.throws(() => fb.createFederationBootstrap({ dataDir: tmpDir(), publicUrl: 'ftp://node.example' }), /publicUrl unsupported endpoint protocol/)
})

test('the identity survives a restart, and the public identity holds no secret key', async () => {
  const dataDir = tmpDir()
  const a = fb.createFederationBootstrap({ dataDir, relayUrl: null })
  const b = fb.createFederationBootstrap({ dataDir, relayUrl: null })
  assert.deepEqual(a.identity, b.identity)
  assert.deepEqual(Object.keys(a.identity), ['serverId', 'publicKey', 'nodeId', 'createdAt'])
  assert.equal(a.identity.nodeId, fb.generateNodeId(a.identity.publicKey))
  assert.equal(a.verify({ hello: 'void' }, a.sign({ hello: 'void' }), a.identity.publicKey), true)
})

test('manifest, identity, ping and verification answer like a void-server', async () => {
  const node = await startNode({ capabilities: ['dht-bootstrap', 'example'], version: '9.9.9' })

  const manifest = await call(node.url, 'GET', '/manifest')
  assert.equal(manifest.status, 200)
  assert.deepEqual(Object.keys(manifest.body.manifest), ['serverId', 'publicKey', 'version', 'capabilities', 'plugins', 'uptime', 'timestamp'])
  assert.deepEqual([manifest.body.manifest.serverId, manifest.body.manifest.version, manifest.body.manifest.capabilities],
    [node.serverId, '9.9.9', ['dht-bootstrap', 'example']])

  const identity = await call(node.url, 'GET', '/identity')
  assert.deepEqual(Object.keys(identity.body), ['success', 'serverId', 'publicKey', 'customName', 'createdAt'])

  const pong = await call(node.url, 'POST', '/ping', { fromServerId: 'void-caller' })
  assert.deepEqual(Object.keys(pong.body), ['success', 'serverId', 'publicKey', 'capabilities', 'timestamp', 'uptime'])
  assert.equal(fb.generateNodeId(pong.body.publicKey), node.nodeId)

  const challenge = fb.generateChallenge()
  const answer = await call(node.url, 'POST', '/verify/respond', { challenge, serverId: 'void-verifier' })
  assert.equal(answer.status, 200)
  assert.equal(fb.verificationAnswerError(answer.body, { challenge, verifierId: 'void-verifier', expected: node.federation.identity }), null)
  assert.equal((await call(node.url, 'POST', '/verify/respond', { challenge })).status, 400)
})

test('three nodes: bootstrap, signed announcements, pushes and a lookup across the network', async () => {
  const a = await startNode()
  const b = await startNode()
  const c = await startNode({ bootstrapNodes: [{ endpoint: b.url, name: 'b' }] })
  const peers = []
  b.federation.on('peer', peer => peers.push(peer))

  assert.deepEqual(await a.federation.addBootstrapNode(b.url, 'b'), true)
  assert.deepEqual(await a.federation.addBootstrapNode(b.url, 'b again'), false)
  assert.deepEqual(a.federation.getBootstrapNodes(), [{ endpoint: b.url, name: 'b' }])

  const events = []
  a.federation.on('bootstrap', event => events.push(event.status))
  assert.deepEqual(await a.federation.bootstrap(), { success: true, contacted: 1, added: 1 })
  assert.deepEqual(events, ['started', 'connecting', 'connected', 'complete'])

  // A's signed announcement put A into B's routing table
  assert.equal(b.federation.dht.routingTable.getNode(a.nodeId)?.endpoint, a.url)
  assert.deepEqual(peers.map(p => [p.serverId, p.endpoint, p.source, p.signed]), [[a.serverId, a.url, 'announce', true]])

  // C learns A from B's find-node answer, and its announcement reaches A
  assert.deepEqual(await c.federation.bootstrap(), { success: true, contacted: 1, added: 1 })
  assert.equal(c.federation.dht.routingTable.getNode(a.nodeId)?.endpoint, a.url)
  assert.equal(a.federation.dht.routingTable.getNode(c.nodeId)?.endpoint, c.url)
  // B pushes its own announcement to the newcomer as well (in the background)
  await until(() => Boolean(c.federation.dht.routingTable.getNode(b.nodeId)))

  const found = await c.federation.lookup(a.nodeId)
  assert.deepEqual([found.found, found.node.endpoint, found.node.serverId], [true, a.url, a.serverId])

  // What a relay-mode void-server reads from a bootstrap node
  const listed = await call(b.url, 'GET', '/peers')
  assert.deepEqual(listed.body.peers.map(p => p.serverId).sort(), [a.serverId, c.serverId].sort())
  const status = await call(b.url, 'GET', '/dht/status')
  assert.deepEqual([status.body.enabled, status.body.nodeId, status.body.nodeCount], [true, b.nodeId, 2])

  // The routing table is kept on disk
  const state = JSON.parse(fs.readFileSync(path.join(a.federation.dht.options.stateFile), 'utf8'))
  assert.equal(state.localNodeId, a.nodeId)
})

test('a node without a public URL looks others up but never announces itself', async () => {
  const b = await startNode()
  const passive = fb.createFederationBootstrap({ dataDir: tmpDir(), relayUrl: null, allowPrivateEndpoints: true, bootstrapNodes: [{ endpoint: b.url }] })
  assert.deepEqual(await passive.bootstrap(), { success: true, contacted: 1, added: 1 })
  assert.equal(b.federation.dht.routingTable.getNode(passive.identity.nodeId), undefined)
  assert.equal(passive.dht.routingTable.getNode(b.nodeId).failedPings, 0)
})

test('announcements: unsigned, forged, stale or mismatched ones are refused', async (t) => {
  const node = await startNode()
  const other = fb.generateIdentity()
  const dht = new fb.Dht({ identity: other, endpoint: 'https://other.example' })
  dht.nodeId = fb.generateNodeId(other.publicKey)
  const signed = dht.createSignedAnnouncement()

  const refused = async (body, error, route = '/dht/announce') => {
    const res = await call(node.url, 'POST', route, body)
    assert.equal(res.status, 400, JSON.stringify(res.body))
    assert.match(res.body.error, error)
  }

  const { signature, ...unsigned } = signed
  await refused(unsigned, /Signed announcement required/)
  await refused({ ...signed, endpoint: 'https://elsewhere.example' }, /Invalid signature/)
  await refused({ ...signed, endpoint: 'http://127.0.0.1:1' }, /Invalid signature/)
  await refused({ ...signed, publicKey: fb.generateIdentity().publicKey }, /nodeId does not match publicKey/)
  await refused({ ...signed, endpoint: 'ftp://other.example' }, /unsupported endpoint protocol/)
  await refused({ ...signed, nodeId: 42 }, /nodeId does not match publicKey/)
  await refused({ endpoint: 'https://x.example' }, /nodeId required/)
  await refused({ nodeId: signed.nodeId }, /endpoint and publicKey required/)
  await refused({ ...signed, serverId: undefined }, /nodeId, endpoint, publicKey, and serverId required/, '/dht/peer-push')

  t.mock.method(Date, 'now', () => signed.timestamp + 6 * 60 * 1000)
  await refused(signed, /Announcement expired/)
  t.mock.restoreAll()

  const accepted = await call(node.url, 'POST', '/dht/announce', signed)
  assert.deepEqual(accepted.body, { success: true, added: true, nodeId: node.nodeId })
  assert.equal(node.federation.dht.routingTable.getNode(signed.nodeId).endpoint, 'https://other.example')
})

test('find-node checks what the requester says about itself and answers at most K nodes', async () => {
  const node = await startNode()
  for (let i = 0; i < fb.K + 5; i++) {
    const identity = fb.generateIdentity()
    node.federation.dht.learnNode({ nodeId: fb.generateNodeId(identity.publicKey), endpoint: `https://n${i}.example`, publicKey: identity.publicKey, serverId: identity.serverId })
  }
  const targetId = crypto.randomBytes(32).toString('hex')

  const answer = await call(node.url, 'POST', '/dht/find-node', { targetId })
  assert.equal(answer.body.nodes.length, fb.K)
  assert.deepEqual(Object.keys(answer.body.nodes[0]), ['nodeId', 'endpoint', 'publicKey', 'serverId'])

  assert.equal((await call(node.url, 'POST', '/dht/find-node', {})).body.error, 'targetId required')
  assert.match((await call(node.url, 'POST', '/dht/find-node', { targetId: 'abc' })).body.error, /64-character hex/)
  const liar = fb.generateIdentity()
  assert.match((await call(node.url, 'POST', '/dht/find-node', { targetId, fromNodeId: targetId, fromPublicKey: liar.publicKey })).body.error, /fromNodeId does not match/)
})

test('a lookup stops after a bounded number of rounds, however many new nodes the answers name', async (t) => {
  // A server whose every answer names a bucketful of nodes nobody has seen, all at itself
  let queries = 0
  const fake = http.createServer((req, res) => {
    queries++
    const url = `http://127.0.0.1:${fake.address().port}`
    const nodes = Array.from({ length: fb.K }, () => {
      const publicKey = crypto.randomBytes(16).toString('hex')
      return { nodeId: fb.generateNodeId(publicKey), endpoint: url, publicKey, serverId: 'void-madeup01' }
    })
    req.resume()
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ success: true, nodes }))
  })
  await new Promise(resolve => fake.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => { fake.closeAllConnections(); fake.close(resolve) }))

  const node = fb.createFederationBootstrap({ dataDir: tmpDir(), relayUrl: null, allowPrivateEndpoints: true })
  const publicKey = crypto.randomBytes(16).toString('hex')
  assert.ok(node.dht.learnNode({ nodeId: fb.generateNodeId(publicKey), endpoint: `http://127.0.0.1:${fake.address().port}`, publicKey }))
  const closest = await node.dht.findNode(crypto.randomBytes(32).toString('hex'))
  assert.ok(queries > fb.ALPHA)
  assert.ok(queries <= fb.ALPHA * fb.MAX_LOOKUP_ROUNDS, `${queries} queries`)
  assert.equal(closest.length, fb.K)
})

test('private addresses are refused unless the operator allows them', async () => {
  const strict = fb.createFederationBootstrap({ dataDir: tmpDir(), relayUrl: null })
  const identity = fb.generateIdentity()
  const description = { nodeId: fb.generateNodeId(identity.publicKey), publicKey: identity.publicKey }
  for (const endpoint of ['http://127.0.0.1:4420', 'http://10.0.0.5', 'http://[::1]:80', 'http://169.254.169.254', 'http://nas.local', 'http://user:pw@node.example']) {
    assert.equal(strict.dht.learnNode({ ...description, endpoint }), null, endpoint)
  }
  assert.equal((await strict.dht.request('http://127.0.0.1:9', '/api/federation/ping', {})).error, 'Request refused: endpoint not allowed')
  assert.equal(strict.addBootstrapNode('http://192.168.1.20:4420'), false)

  const listed = fb.createFederationBootstrap({ dataDir: tmpDir(), relayUrl: null, endpointAllowlist: ['192.168.1.20'] })
  assert.ok(listed.dht.learnNode({ ...description, endpoint: 'http://192.168.1.20:4420/path' }))
  assert.equal(listed.dht.routingTable.getNode(description.nodeId).endpoint, 'http://192.168.1.20:4420')
})

test('the routes: unknown paths, bodies that are not JSON objects, oversized bodies and the rate limit', async () => {
  const node = await startNode({ rateLimit: { windowMs: 60000, max: 5 } })
  assert.equal((await fetch(`${node.url}/elsewhere`)).status, 404)
  assert.equal((await call(node.url, 'GET', '/dht/announce')).status, 404)
  assert.equal((await call(node.url, 'POST', '/dht/find-node', 'not json')).status, 400)
  assert.equal((await call(node.url, 'POST', '/dht/find-node', '[1,2]')).status, 400)
  assert.equal((await call(node.url, 'POST', '/dht/find-node', { pad: 'x'.repeat(fb.MAX_BODY_BYTES) })).status, 413)
  assert.equal((await call(node.url, 'GET', '/manifest')).status, 200)
  assert.equal((await call(node.url, 'GET', '/manifest')).status, 200)
  const limited = await call(node.url, 'GET', '/manifest')
  assert.deepEqual([limited.status, limited.body.error], [429, 'Too many requests'])
})

test('the routes under a framework that already parsed the body', async () => {
  const node = fb.createFederationBootstrap({ dataDir: tmpDir(), relayUrl: null })
  const res = await new Promise(resolve => {
    const headers = {}
    const response = {
      setHeader: (k, v) => { headers[k.toLowerCase()] = v },
      end: (text) => resolve({ status: response.statusCode, headers, body: JSON.parse(text) })
    }
    node.routes({ method: 'POST', url: '/dht/find-node', headers: {}, body: { targetId: 'abc' }, socket: { remoteAddress: '127.0.0.1' } }, response, () => resolve('next'))
  })
  assert.deepEqual([res.status, res.body.success], [400, false])
  assert.equal(await new Promise(resolve => node.routes({ method: 'GET', url: '/memories', headers: {} }, {}, () => resolve('next'))), 'next')
})
