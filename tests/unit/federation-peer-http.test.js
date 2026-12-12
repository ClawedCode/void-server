// Every outbound request to a peer, a bootstrap node or the relay hub's REST API goes through
// peerRequest (server/services/federation/peer-http.js). Covered here: the helper itself (the origin
// it requests, signed identity headers, timeout, status and JSON check, answer size cap, redirects)
// and what each caller puts on the wire, against a fake peer on a loopback port. No relay, real peer
// or database is contacted, also when this file is run on its own. Which endpoints are refused is
// covered in federation-endpoint-trust.test.js.
const fs = require('fs')
const { tmpDir } = require('./helpers/tmp-dir')
process.env.NEO4J_URI = 'bolt://127.0.0.1:9'
process.env.RELAY_URL = 'http://127.0.0.1:9'
process.env.VOID_DATA_DIR = tmpDir('peer-http-')
// The fake peers listen on loopback, which only the owner's setting lets a peer endpoint name
process.env.FEDERATION_ALLOW_PRIVATE_ENDPOINTS = 'true'

const test = require('node:test')
const assert = require('node:assert/strict')
const { startFakeServer, sendJson } = require('./helpers/fake-http')
const { peerRequest, relayRequest, signedIdentityHeaders, parseJson } = require('../../server/services/federation/peer-http')
const federationModule = require('../../server/services/federation/federation-service')
const { VERIFY_PROTOCOL, verificationProof } = federationModule
const { getPeerService } = require('../../server/services/federation/peer-service')
const { getMemorySyncService } = require('../../server/services/federation/memory-sync-service')
const audioSyncService = require('../../server/services/federation/audio-sync-service')
const { DHTService } = require('../../server/services/federation/dht-service')
const { BOOTSTRAP_PATH } = require('../../server/services/federation/bootstrap-nodes')

require('../../server/services/core-notices').setNoticeStore({ notify: async () => {} })

// The shared federation service, without its relay connection and discovery timers
const federation = federationModule.getFederationService()
federationModule.stop()
// The Neo4j copy of the peer list is not under test
Object.assign(getPeerService(), { federationService: federation, isNeo4jAvailable: async () => false })

const quiet = (t) => {
  for (const method of ['log', 'error']) t.mock.method(console, method, () => {})
  federation.peers.clear()
}

const ME = federation.identity.serverId
// What the receiving peer checks: {serverId, timestamp} signed with the sender's key
const signedByMe = (headers) => headers['x-federation-server-id'] === ME && federation.verify(
  { serverId: ME, timestamp: Number(headers['x-federation-timestamp']) }, headers['x-federation-signature'], federation.identity.publicKey)
const JSON_TYPE = 'application/json'

// A fake peer answering every request with `answer` (a function of the request, or a value)
const fakePeer = async (t, answer = { success: true }) => {
  const peer = await startFakeServer(t, (request, res) => sendJson(res, 200, typeof answer === 'function' ? answer(request) : answer))
  federation.addPeer({ serverId: 'void-fakepeer', publicKey: federation.identity.publicKey }, `${peer.base}/`)
  return peer
}

test('a request goes to the endpoint\'s origin, whatever else the endpoint carries', async (t) => {
  const peer = await startFakeServer(t, (request, res) => sendJson(res, 200, {}))
  for (const endpoint of [` ${peer.base}// `, `${peer.base}/void?x=1#y`, peer.base.replace('127.0.0.1', '127.1')]) {
    assert.equal((await peerRequest(endpoint, '/api/federation/manifest')).ok, true, endpoint)
  }
  assert.deepEqual(peer.requests.map(r => [r.url, r.headers.host]), new Array(3).fill(['/api/federation/manifest', new URL(peer.base).host]))
})

test('a redirect is not followed', async (t) => {
  const elsewhere = await startFakeServer(t, (request, res) => sendJson(res, 200, { secret: true }))
  const peer = await startFakeServer(t, (request, res) => {
    res.writeHead(request.path === '/moved' ? 301 : 307, { location: `${elsewhere.base}/api/secrets` })
    res.end()
  })

  assert.deepEqual(await peerRequest(peer.base, '/moved'), { ok: false, status: 301, error: 'HTTP 301: redirects are not followed' })
  assert.deepEqual(await peerRequest(peer.base, '/api/federation/ping', { body: {}, json: false }), { ok: false, status: 307, error: 'HTTP 307: redirects are not followed' })
  assert.equal(elsewhere.requests.length, 0)
})

test('the relay hub is requested at RELAY_URL, this server\'s own setting, also when that is a private address', async (t) => {
  const hub = await startFakeServer(t, (request, res) => sendJson(res, 200, { available: true }))
  const { RELAY_URL, FEDERATION_ALLOW_PRIVATE_ENDPOINTS } = process.env
  t.after(() => Object.assign(process.env, { RELAY_URL, FEDERATION_ALLOW_PRIVATE_ENDPOINTS }))
  process.env.RELAY_URL = `${hub.base}/`
  process.env.FEDERATION_ALLOW_PRIVATE_ENDPOINTS = 'false'

  assert.deepEqual(await relayRequest('/api/federation/memories/bootstrap/status'), { ok: true, status: 200, data: { available: true } })
  assert.deepEqual(await getMemorySyncService().checkBootstrapStatus(), { available: true })
  // The same address named by a peer is refused
  assert.deepEqual(await peerRequest(hub.base, '/api/federation/ping'), { ok: false, status: 0, error: 'Request refused: endpoint not allowed' })
  assert.equal(hub.requests.length, 2)
})

test('a request with a body is a JSON POST, one without is a bare GET', async (t) => {
  const peer = await startFakeServer(t, (request, res) => sendJson(res, 200, { echoed: request.body }))

  const posted = await peerRequest(`${peer.base}//`, '/api/federation/ping', { body: { fromServerId: 'void-me' } })
  assert.deepEqual(posted, { ok: true, status: 200, data: { echoed: { fromServerId: 'void-me' } } })
  const got = await peerRequest(peer.base, '/api/federation/manifest', { headers: { Accept: JSON_TYPE } })
  assert.equal(got.ok, true)

  const [post, get] = peer.requests
  assert.deepEqual([post.method, post.url, post.headers['content-type']], ['POST', '/api/federation/ping', JSON_TYPE])
  assert.deepEqual([get.method, get.url, get.headers['content-type'], get.headers.accept, get.body], ['GET', '/api/federation/manifest', undefined, JSON_TYPE, null])
  for (const request of peer.requests) assert.equal(request.headers['x-federation-signature'], undefined)
})

test('signed identity headers prove who is asking', async (t) => {
  const peer = await startFakeServer(t, (request, res) => sendJson(res, 200, {}))
  await peerRequest(peer.base, '/api/federation/memories/export', { body: {}, signedBy: federation })

  const { headers } = peer.requests[0]
  assert.equal(signedByMe(headers), true)
  assert.ok(Math.abs(Date.now() - Number(headers['x-federation-timestamp'])) < 60000)
  assert.deepEqual(Object.keys(signedIdentityHeaders(federation)), ['x-federation-server-id', 'x-federation-signature', 'x-federation-timestamp'])
})

test('an HTTP error, an answer that is not JSON and an unreachable peer all resolve ok: false', async (t) => {
  const peer = await startFakeServer(t, (request, res) => {
    if (request.path === '/refused') return sendJson(res, 403, { error: 'Peer is blocked' })
    res.writeHead(200, { 'content-type': 'text/html' })
    res.end('<html>a proxy login page</html>')
  })

  const refused = await peerRequest(peer.base, '/refused')
  assert.deepEqual(refused, { ok: false, status: 403, error: 'HTTP 403 Forbidden', text: '{"error":"Peer is blocked"}' })
  assert.deepEqual(await peerRequest(peer.base, '/page'), { ok: false, status: 200, error: 'Answer is not JSON' })
  // Only reachability asked for: any 2xx will do and the body is not read
  assert.deepEqual(await peerRequest(peer.base, '/page', { json: false }), { ok: true, status: 200 })
  assert.equal((await peerRequest(peer.base, '/refused', { json: false })).ok, false)

  const unreachable = await peerRequest('http://127.0.0.1:9', '/api/federation/ping', { body: {} })
  assert.equal(unreachable.ok, false)
  assert.equal(unreachable.status, 0)
  assert.equal(typeof unreachable.error, 'string')
})

test('an answer over the size cap is not read to the end', async (t) => {
  const big = JSON.stringify({ memories: 'x'.repeat(4096) })
  let streamed = 0
  const peer = await startFakeServer(t, (request, res) => {
    if (request.path === '/declared') return sendJson(res, 200, JSON.parse(big))
    // No content-length: the size is only known as the chunks arrive
    res.writeHead(200, { 'content-type': JSON_TYPE })
    const more = () => {
      if (res.destroyed || streamed > 1024 * 1024) return res.end()
      streamed += 1024
      res.write('x'.repeat(1024), () => setImmediate(more))
    }
    more()
  })

  const error = 'Answer is larger than 1024 bytes'
  assert.deepEqual(await peerRequest(peer.base, '/declared', { maxBytes: 1024 }), { ok: false, status: 200, error })
  assert.deepEqual(await peerRequest(peer.base, '/streamed', { maxBytes: 1024 }), { ok: false, status: 200, error })
  assert.ok(streamed < 1024 * 1024, `the peer was cut off after ${streamed} bytes`)
  assert.equal((await peerRequest(peer.base, '/declared', { maxBytes: big.length })).ok, true)
})

test('a peer that does not answer in time resolves ok: false', async (t) => {
  const peer = await startFakeServer(t, () => {})
  const started = Date.now()
  const result = await peerRequest(peer.base, '/api/federation/ping', { body: {}, timeout: 50 })
  assert.equal(result.ok, false)
  assert.equal(result.status, 0)
  assert.ok(Date.now() - started < 5000)
})

test('parseJson guards text from another server', () => {
  assert.deepEqual(parseJson('{"a":1}'), { value: { a: 1 } })
  assert.deepEqual(parseJson('null'), { value: null })
  assert.equal(parseJson('{"a":'), null)
})

test('memory and audio sync ask for an export with a signed JSON POST', async (t) => {
  quiet(t)
  const peer = await fakePeer(t, { success: false, error: 'Insufficient trust level' })
  const refused = { success: false, error: 'Insufficient trust level' }

  assert.deepEqual(await getMemorySyncService().deltaSync('void-fakepeer'), refused)
  assert.deepEqual(await getMemorySyncService().previewImport('void-fakepeer', { category: 'void', tags: ['a'] }), refused)
  assert.deepEqual(await audioSyncService.deltaSync('void-fakepeer'), refused)

  assert.deepEqual(peer.requests.map(r => [r.method, r.url, r.body]), [
    ['POST', '/api/federation/memories/export', { since: null, requesterId: ME }],
    ['POST', '/api/federation/memories/export', { category: 'void', tags: ['a'], requesterId: ME }],
    ['POST', '/api/federation/audio/export', { since: null, requesterId: ME }]
  ])
  for (const { headers } of peer.requests) {
    assert.equal(headers['content-type'], JSON_TYPE)
    assert.equal(signedByMe(headers), true)
  }
})

test('sync reports a peer that cannot be reached or answers with something else', async (t) => {
  quiet(t)
  const peer = await startFakeServer(t, (request, res) => { res.writeHead(200); res.end('not json') })
  federation.addPeer({ serverId: 'void-fakepeer', publicKey: federation.identity.publicKey }, peer.base)
  federation.addPeer({ serverId: 'void-offline1', publicKey: federation.identity.publicKey }, 'http://127.0.0.1:9')

  assert.deepEqual(await getMemorySyncService().deltaSync('void-fakepeer'), { success: false, error: 'Answer is not JSON' })
  assert.deepEqual(await audioSyncService.deltaSync('void-fakepeer'), { success: false, error: 'Answer is not JSON' })
  const offline = await getMemorySyncService().deltaSync('void-offline1')
  assert.equal(offline.success, false)
  assert.ok(offline.error)
})

test('secure messages, verification and pings keep their requests', async (t) => {
  quiet(t)
  // The fake peer holds this server's key, so it can sign the proof a verification asks for
  const identity = { success: true, serverId: 'void-fakepeer', publicKey: federation.identity.publicKey }
  const peer = await fakePeer(t, ({ path, body }) => (path.endsWith('/verify/respond')
    ? { ...identity, protocol: VERIFY_PROTOCOL, response: federation.sign(verificationProof(body.challenge, body.serverId, 'void-fakepeer')) }
    : identity))

  assert.deepEqual(await federation.sendSecureMessage('void-fakepeer', { type: 'capability_check' }), identity)
  assert.deepEqual(await federation.verifyPeer('void-fakepeer'), { success: true, verified: true, serverId: 'void-fakepeer', trustLevel: 'verified' })
  assert.equal(await getPeerService().pingPeer(peer.base), true)
  const dht = Object.assign(new DHTService(), { federationService: federation, routingTable: { getNode: () => null } })
  assert.equal((await dht.pingNode(peer.base)).serverId, 'void-fakepeer')

  const [message, respond, ping, dhtPing] = peer.requests
  assert.deepEqual(peer.requests.map(r => [r.method, r.url, r.headers['content-type']]), [
    ['POST', '/api/federation/message', JSON_TYPE],
    ['POST', '/api/federation/verify/respond', JSON_TYPE],
    ['POST', '/api/federation/ping', JSON_TYPE],
    ['POST', '/api/federation/ping', JSON_TYPE]
  ])
  assert.deepEqual(Object.keys(message.body), ['fromServerId', 'encrypted', 'signature'])
  assert.equal(federation.verify(message.body.encrypted, message.body.signature, federation.identity.publicKey), true)
  assert.deepEqual(Object.keys(respond.body), ['challenge', 'serverId'])
  assert.equal(respond.body.serverId, ME)
  assert.deepEqual([ping.body, dhtPing.body], [{ fromServerId: ME }, { fromServerId: ME }])

  await assert.rejects(dht.pingNode('http://127.0.0.1:9'), /^Error: Ping failed: /)
  assert.equal(await getPeerService().pingPeer('http://127.0.0.1:9'), false)
})

test('bootstrap discovery reads a node\'s manifest and peer list, and skips a node that answers with a page', async (t) => {
  quiet(t)
  const node = await startFakeServer(t, (request, res) => (request.path.endsWith('/manifest')
    ? sendJson(res, 200, { success: true, manifest: { serverId: 'void-bootnode', publicKey: 'pk-boot' } })
    : sendJson(res, 200, { success: true, peers: [{ serverId: 'void-listed01', publicKey: 'pk-listed' }, null, { serverId: ME }] })))
  const page = await startFakeServer(t, (request, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<html></html>') })
  fs.writeFileSync(BOOTSTRAP_PATH, JSON.stringify([{ endpoint: `${page.base}/`, name: 'Page' }, { endpoint: `${node.base}/`, name: 'Node' }]))
  t.after(() => fs.rmSync(BOOTSTRAP_PATH, { force: true }))
  // The built-in bootstrap node is always in the list: it is out of reach here, the fake nodes are not
  const realFetch = global.fetch
  t.mock.method(global, 'fetch', (url, init) => (String(url).startsWith('http://127.0.0.1:') ? realFetch(url, init) : Promise.reject(new Error('offline'))))

  assert.deepEqual(await federation.bootstrapFromKnownNodes(), { discovered: 2, total: 3 })
  assert.deepEqual(node.requests.map(r => [r.method, r.url, r.headers.accept, r.headers['content-type']]), [
    ['GET', '/api/federation/manifest', JSON_TYPE, undefined],
    ['GET', '/api/federation/peers', JSON_TYPE, undefined]
  ])
  assert.equal(page.requests.length, 1)
  assert.equal(federation.getPeer('void-bootnode').endpoint, node.base)
  assert.equal(federation.getPeer('void-listed01').endpoint, 'relay://void-listed01')
})
