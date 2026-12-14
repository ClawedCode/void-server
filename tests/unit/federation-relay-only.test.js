// Peers known only through the relay hub (endpoint relay://<serverId>), and what the hub can make
// this server do:
//  - sync, verification and secure messages to a relay-only peer fail at once with a clear error, and
//    nothing is requested;
//  - a relayed message that moves data passes the same gate as the HTTP export routes (known peer,
//    its signature over this very message, trust level), and a malformed one is refused instead of throwing;
//  - a different public key reported for a known peer never replaces the key on record by itself.
// Runs on the shared services with a fake relay socket; no relay, peer or database is contacted, also
// when this file is run on its own.
const { tmpDir } = require('./helpers/tmp-dir')
const { listen } = require('./helpers/http-server')
process.env.NEO4J_URI = 'bolt://127.0.0.1:9'
process.env.RELAY_URL = 'http://127.0.0.1:9'
process.env.FEDERATION_RATE_LIMIT_MAX = '1000'
process.env.VOID_DATA_DIR = tmpDir('relay-only-')

const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('events')
const express = require('express')
const federationModule = require('../../server/services/federation/federation-service')
const { getPeerService } = require('../../server/services/federation/peer-service')
const { RelayClientService } = require('../../server/services/federation/relay-client-service')
const { getMemorySyncService } = require('../../server/services/federation/memory-sync-service')
const audioSyncService = require('../../server/services/federation/audio-sync-service')
const { peerRequest, isRelayOnly } = require('../../server/services/federation/peer-http')
const { setNoticeStore } = require('../../server/services/core-notices')
const { FEDERATION_MAX_BODY_SIZE } = require('../../server/middleware/body-parser')
const federationRoutes = require('../../server/routes/federation')
const { impostorOf, peerId, remoteServer, relayProof, signedExport } = require('./helpers/federation-peer')

// The shared federation service, without its relay connection and discovery timers
const federation = federationModule.getFederationService()
federationModule.stop()
// The Neo4j copy of the peer list is not under test
Object.assign(getPeerService(), { federationService: federation, isNeo4jAvailable: async () => false })

const RELAY_ONLY = /^This peer is reachable only through the relay; .+ needs a reachable address$/
const ENV = ['FEDERATION_AUTH_MODE', 'FEDERATION_TRUST_GATING', 'FEDERATION_ALLOW_UNSIGNED_PEERS', 'FEDERATION_ALLOW_LEGACY_PEERS']

// Starts each test from an empty peer list, with logging muted, the env it changes restored and the
// key-change notices it raises for the owner collected.
const fresh = (t) => {
  for (const method of ['log', 'error']) t.mock.method(console, method, () => {})
  const saved = Object.fromEntries(ENV.map(name => [name, process.env[name]]))
  for (const name of ENV) delete process.env[name]
  t.after(() => ENV.forEach(name => (saved[name] === undefined ? delete process.env[name] : (process.env[name] = saved[name]))))
  federation.peers.clear()
  federation.removedBlocks.clear()
  const notices = []
  const previous = setNoticeStore({ notify: async (notice) => { if (notice.dedupKey.startsWith('peer-key-change')) notices.push(notice) } })
  t.after(() => setNoticeStore(previous))
  return notices
}


// Adds `remote` to this server's peers at an endpoint and trust level.
const known = (remote, endpoint, trustLevel) => {
  const { serverId, publicKey } = remote.identity
  federation.addPeer({ serverId, publicKey, capabilities: ['memory'] }, endpoint)
  if (trustLevel) federation.setTrustLevel(serverId, trustLevel)
  return remote
}

// The identity proof a peer puts in a relayed data message: its signature over this server as audience
// and the message type
const signed = (remote, type = 'audio_query', audience = federation.identity.serverId) => relayProof(remote, audience, type)

// What releases up to 0.17.5 sent instead: a signature that names neither this server nor the message
const legacySigned = (remote) => {
  const requesterTimestamp = Date.now()
  return { requesterSignature: remote.sign({ serverId: remote.identity.serverId, timestamp: requesterTimestamp }), requesterTimestamp }
}

// A relay client on a fake socket: what the hub would deliver is emitted on it
const fakeRelay = () => {
  const relay = new RelayClientService()
  relay.federationService = federation
  relay.socket = new EventEmitter()
  relay.setupEventHandlers()
  const deliver = (envelope) => new Promise(resolve => relay.socket.emit('relay:message', envelope, resolve))
  return { relay, deliver }
}

const startApp = async (t) => {
  const app = express()
  app.use(express.json())
  app.use('/api/federation', federationRoutes)
  const { url } = await listen(app, t)
  return async (route, body) => {
    const res = await realFetch(`${url}/api/federation${route}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) })
    return { status: res.status, body: await res.json() }
  }
}
const realFetch = global.fetch
// Nothing may be requested from a peer; the test's own calls to its loopback app go through
const noPeerRequests = (t) => t.mock.method(global, 'fetch', async (url) => assert.fail(`unexpected outbound request to ${url}`))

test('sync, verification and secure messages to a relay-only peer fail at once, without a request', async (t) => {
  fresh(t)
  noPeerRequests(t)
  known(remoteServer('void-natpeer1'), 'relay://void-natpeer1', 'trusted')
  const before = { ...federation.getPeer(peerId('void-natpeer1')) }

  assert.equal(isRelayOnly('relay://void-natpeer1'), true)
  assert.equal(isRelayOnly('https://peer.example'), false)
  const direct = await peerRequest('relay://void-natpeer1', '/api/federation/ping', { body: {} })
  assert.equal(direct.ok, false)
  assert.match(direct.error, RELAY_ONLY)

  const sync = { success: false, error: 'This peer is reachable only through the relay; direct sync needs a reachable address' }
  assert.deepEqual(await getMemorySyncService().deltaSync(peerId('void-natpeer1')), sync)
  assert.deepEqual(await getMemorySyncService().previewImport(peerId('void-natpeer1')), sync)
  assert.deepEqual(await audioSyncService.deltaSync(peerId('void-natpeer1')), sync)
  assert.match((await federation.verifyPeer(peerId('void-natpeer1'))).error, RELAY_ONLY)
  assert.match((await federation.sendSecureMessage(peerId('void-natpeer1'), { type: 'capability_check' })).error, RELAY_ONLY)
  assert.equal(await getPeerService().pingPeer('relay://void-natpeer1'), false)

  // Not being reachable directly says nothing about the peer's health or trust
  assert.deepEqual(federation.getPeer(peerId('void-natpeer1')), before)
})

test('the sync routes answer the owner with the relay-only error', async (t) => {
  fresh(t)
  noPeerRequests(t)
  known(remoteServer('void-natpeer1'), 'relay://void-natpeer1', 'trusted')
  const call = await startApp(t)

  const id = peerId('void-natpeer1')
  for (const route of [`/memories/sync/${id}`, `/memories/sync/${id}/preview`, `/audio/sync/${id}`]) {
    const { status, body } = await call(route)
    assert.equal(status, 200, route)
    assert.equal(body.success, false, route)
    assert.match(body.error, RELAY_ONLY, route)
  }
  const verify = await call('/verify-peer', { serverId: peerId('void-natpeer1') })
  assert.equal(verify.status, 400)
  assert.match(verify.body.error, RELAY_ONLY)
})

test('a relayed audio message needs a verified or trusted peer that signed it', async (t) => {
  fresh(t)
  const { deliver } = fakeRelay()
  const seen = remoteServer('void-seen0001')
  federation.addPeer({ serverId: peerId('void-seen0001'), publicKey: seen.identity.publicKey }, 'relay://void-seen0001', { trustLevel: 'seen' })
  const verified = known(remoteServer('void-verify01'), 'relay://void-verify01', 'verified')
  const stranger = remoteServer('void-stranger')
  const query = (from, payload) => deliver({ from, type: 'audio_query', payload })
  const refusal = async (from, payload) => {
    const ack = await query(from, payload)
    assert.deepEqual([ack.type, ack.success], ['audio_query_response', false])
    return ack.error
  }

  assert.match(await refusal(peerId('void-seen0001'), signed(seen)), /Insufficient trust level.*Current: seen/)
  assert.match(await refusal(peerId('void-stranger'), signed(stranger)), /Unknown peer/)
  // The hub names the sender; without the peer's signature that is only the hub's word
  assert.match(await refusal(peerId('void-verify01'), {}), /proof required/)
  assert.match(await refusal(peerId('void-verify01'), undefined), /proof required/)
  // Another key signing in the peer's name
  assert.match(await refusal(peerId('void-verify01'), signed(impostorOf('void-verify01'))), /Invalid peer identity proof/)
  // The peer's own proof, made for another server or for another message
  assert.match(await refusal(peerId('void-verify01'), signed(verified, 'audio_query', 'void-elsewhere')), /Invalid peer identity proof/)
  assert.match(await refusal(peerId('void-verify01'), signed(verified, 'audio_share')), /Invalid peer identity proof/)
  const share = await deliver({ from: peerId('void-seen0001'), type: 'audio_share', payload: { ...signed(seen, 'audio_share'), exportData: {} } })
  assert.deepEqual([share.type, share.success], ['audio_share_response', false])

  const proof = signed(verified)
  const answered = await query(peerId('void-verify01'), proof)
  assert.deepEqual([answered.type, answered.success], ['audio_query_response', true])
  assert.equal(answered.data.manifest.sourceServerId, federation.identity.serverId)
  // The hub (or anyone who saw the message) cannot deliver it a second time
  assert.match(await refusal(peerId('void-verify01'), proof), /already received/)

  // The signature of older releases is taken only on the owner's say-so, and then once
  const legacy = legacySigned(verified)
  assert.match(await refusal(peerId('void-verify01'), legacy), /proof required.*FEDERATION_ALLOW_LEGACY_PEERS=true/)
  process.env.FEDERATION_ALLOW_LEGACY_PEERS = 'true'
  assert.equal((await query(peerId('void-verify01'), legacy)).success, true)
  assert.match(await refusal(peerId('void-verify01'), legacy), /already received/)
  assert.match(await refusal(peerId('void-verify01'), legacySigned(impostorOf('void-verify01'))), /Invalid peer identity signature/)
  delete process.env.FEDERATION_ALLOW_LEGACY_PEERS

  // The owner's switches act here as on the HTTP routes
  process.env.FEDERATION_ALLOW_UNSIGNED_PEERS = 'true'
  assert.equal((await query(peerId('void-verify01'), {})).success, true)
  delete process.env.FEDERATION_ALLOW_UNSIGNED_PEERS
  process.env.FEDERATION_TRUST_GATING = 'false'
  assert.equal((await query(peerId('void-seen0001'), {})).success, true)
  federation.blockPeer(peerId('void-seen0001'))
  assert.deepEqual(await query(peerId('void-seen0001'), signed(seen)), { success: false, error: 'Peer is blocked' })
})

test('a malformed relayed message is refused instead of throwing', async (t) => {
  fresh(t)
  const { relay, deliver } = fakeRelay()
  const received = []
  relay.onMessage('status_query', (from, payload) => { received.push(payload); return { success: true } })
  relay.onMessage('explode', () => { throw new Error('handler failed') })
  let escaped = null
  const onRejection = (reason) => { escaped = reason }
  process.on('unhandledRejection', onRejection)
  t.after(() => process.off('unhandledRejection', onRejection))

  const chunked = (payload) => deliver({ from: 'void-anypeer1', type: 'status_query', chunked: true, payload })
  assert.deepEqual(await chunked('{"filters":'), { success: false, error: 'Invalid chunked payload' })
  assert.deepEqual(await chunked(JSON.stringify({ pad: 'x'.repeat(FEDERATION_MAX_BODY_SIZE) })), { success: false, error: 'Invalid chunked payload' })
  assert.deepEqual(await chunked('{"filters":{"mood":"calm"}}'), { success: true })
  assert.deepEqual(await deliver({ from: 'void-anypeer1', type: 'status_query' }), { success: true })
  assert.deepEqual(received, [{ filters: { mood: 'calm' } }, {}])

  assert.deepEqual(await deliver({ from: 'void-anypeer1', type: 'explode', payload: {} }), { success: false, error: 'handler failed' })
  assert.deepEqual(await deliver({ from: 'void-anypeer1', type: 'nobody_home' }), { received: true, unhandled: true })
  // Nothing to answer to, nothing to read: no throw out of the socket listener
  relay.socket.emit('relay:message', undefined)
  relay.socket.emit('relay:message', { from: 'void-anypeer1', type: 'audio_query', chunked: true, payload: 'not json' })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(escaped, null)

  // The senders went with the sync path they were written for (docs/FEDERATION.md, Relay-only peers); sendToPeer
  // is back for sealed plugin messages only (FederationService.relaySealed, tests/unit/plugin-federation.test.js)
  for (const method of ['sendChunkedToPeer', 'broadcastToAll']) assert.equal(relay[method], undefined, method)
})

test('a different public key reported for a known peer is ignored and the owner is told', async (t) => {
  const notices = fresh(t)
  // A second key for the same server ID: one whose hash begins as the first one's does, which the test stands in
  t.mock.method(federation, 'keyFits', () => true)
  const { relay } = fakeRelay()
  const remote = known(remoteServer('void-victim01'), 'https://void-victim01.example', 'trusted')
  const impostor = impostorOf('void-victim01')
  const before = { ...federation.getPeer(peerId('void-victim01')) }
  const unchanged = () => assert.deepEqual(federation.getPeer(peerId('void-victim01')), before)

  // The relay hub, a bootstrap node's peer list and the DHT all pass on what others told them
  relay.socket.emit('relay:peer-joined', { serverId: peerId('void-victim01'), manifest: { publicKey: impostor.identity.publicKey } })
  unchanged()
  federation.addPeer({ serverId: peerId('void-victim01'), publicKey: impostor.identity.publicKey }, 'https://elsewhere.example', { trustLevel: 'trusted', isProtected: true })
  unchanged()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(notices.length, 2)
  assert.equal(notices[0].dedupKey, `peer-key-change:${peerId('void-victim01')}`)
  assert.match(notices[0].body, /ignored/)

  // So an export the impostor signs is still checked against the real peer's key
  const { manifest, signature } = signedExport('audio', remote, [])
  const forged = await audioSyncService.importTracks({ manifest, signature: impostor.sign(manifest), tracks: [] })
  assert.match(forged.error, /Invalid signature/)
  assert.equal((await audioSyncService.importTracks({ manifest, signature, tracks: [] })).success, true)

  // The same key again, or a report without a key, is the peer it always was. Seeing it on the relay
  // does not make it relay-only: the address it was added with stays.
  relay.socket.emit('relay:peer-joined', { serverId: peerId('void-victim01'), manifest: { capabilities: ['memory'] } })
  relay.socket.emit('relay:peer-joined', { serverId: peerId('void-victim01'), manifest: { publicKey: remote.identity.publicKey } })
  const { publicKey, trustLevel, endpoint } = federation.getPeer(peerId('void-victim01'))
  assert.deepEqual([publicKey, trustLevel, endpoint], [remote.identity.publicKey, 'trusted', 'https://void-victim01.example'])
})

test('only the owner or a configured bootstrap node at its own endpoint replaces a key, and trust starts again', async (t) => {
  const notices = fresh(t)
  // A second key for the same server ID: one whose hash begins as the first one's does, which the test stands in
  t.mock.method(federation, 'keyFits', () => true)
  const call = await startApp(t)
  const newKey = (serverId) => impostorOf(serverId).identity.publicKey

  // Adding by endpoint: the endpoint answers as a known peer with another key
  known(remoteServer('void-rotated1'), 'https://void-rotated1.example', 'verified')
  const oldKey = federation.getPeer(peerId('void-rotated1')).publicKey
  t.mock.method(global, 'fetch', async (url, init) => (String(url).startsWith('http://127.0.0.1:')
    ? realFetch(url, init)
    : new Response(JSON.stringify({ success: true, manifest: { serverId: peerId('void-rotated1'), publicKey: newKey(peerId('void-rotated1')) } }))))
  const refused = await call('/peers', { endpoint: 'https://void-rotated1.example' })
  assert.equal(refused.status, 409)
  assert.match(refused.body.error, /already known with a different public key/)
  assert.equal(federation.getPeer(peerId('void-rotated1')).publicKey, oldKey)

  // The owner enters the new key: it is taken, and what the old key had earned is gone
  const entered = newKey(peerId('void-rotated1'))
  const replaced = await call('/peers/neo4j', { serverId: peerId('void-rotated1'), publicKey: entered, endpoint: 'https://void-rotated1.example' })
  assert.equal(replaced.status, 200)
  assert.deepEqual([replaced.body.peer.publicKey, replaced.body.peer.trustLevel, replaced.body.peer.verifiedAt], [entered, 'unknown', undefined])

  // A block is about the peer, not the key
  known(remoteServer('void-blocked1'), 'https://void-blocked1.example', 'trusted')
  federation.blockPeer(peerId('void-blocked1'), 'spam')
  federation.addPeer({ serverId: peerId('void-blocked1'), publicKey: newKey(peerId('void-blocked1')) }, 'https://void-blocked1.example', { trustLevel: 'trusted', acceptKey: true })
  assert.deepEqual([federation.getPeer(peerId('void-blocked1')).trustLevel, federation.getPeer(peerId('void-blocked1')).blockReason], ['blocked', 'spam'])

  // A bootstrap node of this server's configuration: the key of whoever answers at its endpoint
  // counts, with the trust the configuration gives; the same answer from another endpoint does not
  // (the built-in one, at the relay hub's address; fetch answers for it)
  const hub = 'https://hub.example'
  process.env.RELAY_URL = hub
  t.after(() => { process.env.RELAY_URL = 'http://127.0.0.1:9' })
  const node = known(remoteServer('void-bootnode'), hub, 'verified')
  const redeployed = newKey(peerId('void-bootnode'))
  t.mock.method(global, 'fetch', async (url) => new Response(JSON.stringify(String(url).endsWith('/manifest')
    ? { success: true, manifest: { serverId: peerId('void-bootnode'), publicKey: redeployed } }
    : { success: true, peers: [] })))
  await federation.bootstrapFromKnownNodes()
  assert.deepEqual([federation.getPeer(peerId('void-bootnode')).publicKey, federation.getPeer(peerId('void-bootnode')).trustLevel], [redeployed, 'trusted'])

  federation.peers.get(peerId('void-bootnode')).endpoint = `relay://${peerId('void-bootnode')}`
  federation.peers.get(peerId('void-bootnode')).publicKey = node.identity.publicKey
  await federation.bootstrapFromKnownNodes()
  assert.equal(federation.getPeer(peerId('void-bootnode')).publicKey, node.identity.publicKey)

  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(notices.map(n => [n.dedupKey, /ignored/.test(n.body)]), [
    [`peer-key-change:${peerId('void-rotated1')}`, false],
    [`peer-key-change:${peerId('void-blocked1')}`, false],
    [`peer-key-change:${peerId('void-bootnode')}`, false],
    [`peer-key-change:${peerId('void-bootnode')}`, true]
  ])
})
