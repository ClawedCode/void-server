// "Blocked means blocked". Once the owner blocks a peer, every place that checks trust refuses it
// (the trust gate on export/import, encrypted messages, relayed messages, memory and audio sync), no
// automatic path raises it again (bootstrap, relay join, verification), and the owner's routes act on
// the one store those checks read. The trust gate also wants proof of who is asking, in every auth mode.
// Runs on the shared services with a fake in place of Neo4j; no relay, peer or database is contacted,
// also when this file is run on its own.
const fs = require('fs')
const os = require('os')
const path = require('path')
process.env.NEO4J_URI = 'bolt://127.0.0.1:9'
process.env.FEDERATION_RATE_LIMIT_MAX = '1000'
// Its own data dir, whatever the runner set: these tests write peers.json and bootstrap-nodes.json
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'blocked-peer-'))
process.env.VOID_DATA_DIR = DATA

const test = require('node:test')
const assert = require('node:assert/strict')
const http = require('http')
const { EventEmitter } = require('events')
const express = require('express')
const nacl = require('tweetnacl')
const bs58Pkg = require('bs58')
const bs58 = bs58Pkg.default || bs58Pkg
const federationModule = require('../../server/services/federation-service')
const { FederationService, getFederationService, respondToChallenge } = federationModule
const { getPeerService } = require('../../server/services/peer-service')
const { RelayClientService } = require('../../server/services/relay-client-service')
const { getMemorySyncService } = require('../../server/services/memory-sync-service')
const audioSyncService = require('../../server/services/audio-sync-service')
const { requirePeerTrustLevel, peerHasTrust } = require('../../server/middleware/federation-auth')
const federationRoutes = require('../../server/routes/federation')

// New peers raise an owner notification; nothing is stored here
require('../../server/services/core-notices').setNoticeStore({ notify: async () => {} })

// The shared federation service, without its relay connection and discovery timers
const federation = getFederationService()
federationModule.stop()

// The shared peer service with a fake in place of the FederationPeer nodes, already attached to the
// federation service so no route starts its health-check job
const nodes = new Map()
const peerService = Object.assign(getPeerService(), {
  federationService: federation,
  isNeo4jAvailable: async () => true,
  readNodes: async () => [...nodes.values()].map(node => ({ ...node })),
  writeNode: async (peer) => { nodes.set(peer.serverId, { ...structuredClone(peer), mirrored: true }) },
  deleteNode: async (serverId) => { nodes.delete(serverId) }
})

test.after(() => fs.rmSync(DATA, { recursive: true, force: true }))

// Another server: its own keypair, signing and encrypting as a real peer does.
const remoteServer = (serverId) => {
  const keys = nacl.sign.keyPair()
  const remote = new FederationService()
  remote.identity = { serverId, publicKey: bs58.encode(keys.publicKey), secretKey: bs58.encode(keys.secretKey) }
  return remote
}

// Starts each test from an empty peer list, with logging muted and the env it changes restored.
const ENV = ['FEDERATION_AUTH_MODE', 'FEDERATION_TRUST_GATING', 'FEDERATION_ALLOW_UNSIGNED_PEERS']
const fresh = (t) => {
  for (const method of ['log', 'error']) t.mock.method(console, method, () => {})
  const saved = Object.fromEntries(ENV.map(name => [name, process.env[name]]))
  for (const name of ENV) delete process.env[name]
  t.after(() => ENV.forEach(name => (saved[name] === undefined ? delete process.env[name] : (process.env[name] = saved[name]))))
  federation.peers.clear()
  federation.removedBlocks.clear()
  nodes.clear()
}

// Adds `remote` to this server's peers at a trust level.
const known = (remote, trustLevel) => {
  const { serverId, publicKey } = remote.identity
  federation.addPeer({ serverId, publicKey, capabilities: ['memory'] }, `https://${serverId}.example`)
  if (trustLevel) federation.setTrustLevel(serverId, trustLevel)
  return remote
}

// The identity headers a peer's sync services send with every export request.
const signedHeaders = (remote, serverId = remote.identity.serverId) => {
  const timestamp = Date.now()
  return {
    'x-federation-server-id': serverId,
    'x-federation-signature': remote.sign({ serverId, timestamp }),
    'x-federation-timestamp': String(timestamp)
  }
}

// The trust gate of /memories/export, /memories/import and /audio/export for a caller from elsewhere.
const gate = ({ headers = {}, body = {} }) => {
  const req = { headers, body, federationAuth: { mode: process.env.FEDERATION_AUTH_MODE || 'off', role: 'peer', isLocal: false } }
  const res = { statusCode: 200 }
  res.status = (code) => { res.statusCode = code; return res }
  res.json = (payload) => { res.body = payload; return res }
  let passed = false
  requirePeerTrustLevel(['verified', 'trusted'])(req, res, () => { passed = true })
  return { passed, status: res.statusCode, error: res.body?.error, peer: req.federationPeer }
}

const asPeer = (remote) => gate({ headers: signedHeaders(remote), body: { requesterId: remote.identity.serverId } })

const startApp = async (t) => {
  const app = express()
  app.use(express.json())
  app.use('/api/federation', federationRoutes)
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  t.after(() => new Promise(resolve => server.close(resolve)))
  const { port } = server.address()
  return (method, route, body, headers = {}) => new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body)
    const req = http.request({
      host: '127.0.0.1',
      port,
      method,
      path: `/api/federation${route}`,
      headers: { ...(payload ? { 'content-type': 'application/json' } : {}), ...headers }
    }, res => {
      let data = ''
      res.on('data', chunk => { data += chunk })
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(data) }))
    })
    req.on('error', reject)
    req.end(payload)
  })
}

// What a same-host proxy adds for a client elsewhere on the network: such a caller is a peer, not the owner.
const REMOTE = { 'x-real-ip': '203.0.113.9' }

const trustInBothStores = (serverId) => [federation.getPeer(serverId)?.trustLevel, nodes.get(serverId)?.trustLevel]

test('the trust gate lets a verified peer through and refuses it once blocked, until the owner unblocks', (t) => {
  fresh(t)
  const remote = known(remoteServer('void-remote1'), 'verified')

  const allowed = asPeer(remote)
  assert.equal(allowed.passed, true)
  assert.equal(allowed.peer.serverId, 'void-remote1')

  federation.blockPeer('void-remote1', 'spam')
  for (const mode of [undefined, 'token']) {
    if (mode) process.env.FEDERATION_AUTH_MODE = mode
    const refused = asPeer(remote)
    assert.equal(refused.passed, false, `auth mode ${mode || 'off'}`)
    assert.equal(refused.status, 403)
    assert.match(refused.error, /Current: blocked/)
  }
  delete process.env.FEDERATION_AUTH_MODE

  // Seen again by bootstrap and the relay, and verified again: still refused
  const { serverId, publicKey } = remote.identity
  federation.addPeer({ serverId, publicKey }, 'https://void-remote1.example', { trustLevel: 'trusted', isProtected: true })
  federation.addPeer({ serverId, publicKey }, `relay://${serverId}`, { trustLevel: 'seen' })
  federation.raiseTrust(serverId, 'verified')
  assert.equal(asPeer(remote).passed, false)

  federation.unblockPeer(serverId)
  assert.match(asPeer(remote).error, /Current: unknown/)
  federation.setTrustLevel(serverId, 'verified')
  assert.equal(asPeer(remote).passed, true)
})

test('the trust gate wants a signature from the peer it names, with federation auth off too', (t) => {
  fresh(t)
  const trusted = known(remoteServer('void-trusted1'), 'trusted')
  const blocked = known(remoteServer('void-blocked1'), 'verified')
  federation.blockPeer('void-blocked1')

  // A blocked peer (or anyone) naming a trusted peer, without a signature
  const unsigned = gate({ body: { requesterId: 'void-trusted1' } })
  assert.equal(unsigned.passed, false)
  assert.equal(unsigned.status, 401)
  assert.match(unsigned.error, /signature required/)
  assert.equal(gate({ headers: { 'x-federation-server-id': 'void-trusted1' } }).status, 401)

  // ...or signing the trusted peer's id with its own key
  const forged = gate({ headers: signedHeaders(blocked, 'void-trusted1'), body: { requesterId: 'void-trusted1' } })
  assert.equal(forged.passed, false)
  assert.equal(forged.status, 403)
  assert.match(forged.error, /Invalid peer identity signature/)

  // A signature that is too old is no proof either
  const stale = signedHeaders(trusted)
  const old = Date.now() - 10 * 60 * 1000
  const replayed = gate({ headers: { ...stale, 'x-federation-signature': trusted.sign({ serverId: 'void-trusted1', timestamp: old }), 'x-federation-timestamp': String(old) } })
  assert.equal(replayed.status, 403)

  // The signature can travel in the body, as documented
  const timestamp = Date.now()
  const inBody = gate({ body: { requesterId: 'void-trusted1', requesterSignature: trusted.sign({ serverId: 'void-trusted1', timestamp }), requesterTimestamp: timestamp } })
  assert.equal(inBody.passed, true)
  assert.equal(asPeer(trusted).passed, true)

  // A peer without a key on record cannot prove anything
  federation.addPeer({ serverId: 'void-nokey001' }, 'https://void-nokey001.example')
  federation.setTrustLevel('void-nokey001', 'trusted')
  assert.match(gate({ body: { requesterId: 'void-nokey001' } }).error, /no public key on record/)
})

test('FEDERATION_ALLOW_UNSIGNED_PEERS admits older peers without a signature, never a blocked one, and only with auth off', (t) => {
  fresh(t)
  const verified = known(remoteServer('void-older001'), 'verified')
  const blocked = known(remoteServer('void-blocked1'), 'verified')
  federation.blockPeer('void-blocked1')
  process.env.FEDERATION_ALLOW_UNSIGNED_PEERS = 'true'

  assert.equal(gate({ body: { requesterId: 'void-older001' } }).passed, true)
  assert.equal(gate({ body: { requesterId: 'void-blocked1' } }).status, 403)
  assert.equal(asPeer(blocked).status, 403)
  // A signature that is sent is still checked
  assert.equal(gate({ headers: signedHeaders(blocked, 'void-older001'), body: { requesterId: 'void-older001' } }).status, 403)
  assert.equal(asPeer(verified).passed, true)

  process.env.FEDERATION_AUTH_MODE = 'token'
  assert.equal(gate({ body: { requesterId: 'void-older001' } }).status, 401)
})

test('with trust gating off a request in a blocked peer\'s name is still refused', (t) => {
  fresh(t)
  const blocked = known(remoteServer('void-blocked1'), 'trusted')
  known(remoteServer('void-unknown1'))
  federation.blockPeer('void-blocked1')
  process.env.FEDERATION_TRUST_GATING = 'false'

  assert.equal(gate({ body: { requesterId: 'void-unknown1' } }).passed, true)
  assert.equal(gate({}).passed, true)
  for (const refused of [asPeer(blocked), gate({ body: { requesterId: 'void-blocked1' } }), gate({ headers: { 'x-federation-server-id': 'void-blocked1' } })]) {
    assert.equal(refused.passed, false)
    assert.equal(refused.status, 403)
    assert.match(refused.error, /is blocked/)
  }
  assert.equal(peerHasTrust({ trustLevel: 'blocked' }, ['verified', 'trusted']), false)
  assert.equal(peerHasTrust({ trustLevel: 'unknown' }, ['verified', 'trusted']), true)
})

test('the owner\'s peer routes change the store the trust gate reads, and Neo4j with it', async (t) => {
  fresh(t)
  const call = await startApp(t)
  const remote = remoteServer('void-remote1')
  const { serverId, publicKey } = remote.identity

  const added = await call('POST', '/peers/neo4j', { serverId, publicKey, endpoint: 'https://void-remote1.example', capabilities: ['memory'], trustLevel: 'verified' })
  assert.equal(added.status, 200)
  assert.equal(added.body.peer.trustLevel, 'verified')
  assert.deepEqual(trustInBothStores(serverId), ['verified', 'verified'])
  assert.equal(asPeer(remote).passed, true)
  assert.equal((await call('POST', '/peers/neo4j', { serverId, publicKey, endpoint: 'https://void-remote1.example', trustLevel: 'owner' })).status, 400)

  const blocked = await call('POST', `/peers/neo4j/${serverId}/block`, { reason: 'spam' })
  assert.equal(blocked.status, 200)
  assert.equal(blocked.body.peer.trustLevel, 'blocked')
  assert.deepEqual(trustInBothStores(serverId), ['blocked', 'blocked'])
  assert.equal(asPeer(remote).passed, false)

  // Listed only on request, and not as trusted or healthy
  assert.deepEqual((await call('GET', '/peers/neo4j')).body.peers, [])
  assert.deepEqual((await call('GET', '/peers/neo4j/healthy')).body.peers, [])
  assert.deepEqual((await call('GET', '/peers/neo4j?includeBlocked=true')).body.peers.map(peer => [peer.serverId, peer.trustLevel, peer.blockReason]), [[serverId, 'blocked', 'spam']])
  assert.equal((await call('GET', `/peers/neo4j/${serverId}`)).body.peer.trustLevel, 'blocked')

  // Trust cannot be set over a block, and adding the peer again does not lift it
  const overBlock = await call('PUT', `/peers/neo4j/${serverId}/trust`, { trustLevel: 'trusted' })
  assert.equal(overBlock.status, 409)
  assert.match(overBlock.body.error, /unblock it first/)
  const readded = await call('POST', '/peers/neo4j', { serverId, publicKey, endpoint: 'https://void-remote1.example', trustLevel: 'trusted' })
  assert.equal(readded.body.peer.trustLevel, 'blocked')
  assert.deepEqual(trustInBothStores(serverId), ['blocked', 'blocked'])

  const unblocked = await call('POST', `/peers/neo4j/${serverId}/unblock`)
  assert.equal(unblocked.body.peer.trustLevel, 'unknown')
  assert.deepEqual(trustInBothStores(serverId), ['unknown', 'unknown'])

  const trusted = await call('PUT', `/peers/neo4j/${serverId}/trust`, { trustLevel: 'trusted' })
  assert.equal(trusted.body.peer.trustLevel, 'trusted')
  assert.deepEqual(trustInBothStores(serverId), ['trusted', 'trusted'])
  assert.equal(asPeer(remote).passed, true)
  assert.deepEqual((await call('GET', '/peers/neo4j/trusted')).body.peers.map(peer => peer.serverId), [serverId])

  // Blocking through the trust route is a block like any other
  assert.equal((await call('PUT', `/peers/neo4j/${serverId}/trust`, { trustLevel: 'blocked' })).body.peer.trustLevel, 'blocked')
  assert.equal((await call('PUT', `/peers/neo4j/${serverId}/trust`, { trustLevel: 'verified' })).status, 409)

  // Either delete route removes the peer from both stores
  assert.equal((await call('DELETE', `/peers/neo4j/${serverId}`)).status, 200)
  assert.deepEqual(trustInBothStores(serverId), [undefined, undefined])
  assert.equal((await call('DELETE', `/peers/neo4j/${serverId}`)).status, 404)
  assert.equal((await call('POST', `/peers/neo4j/${serverId}/block`, {})).status, 404)
  assert.equal((await call('PUT', `/peers/neo4j/${serverId}/trust`, { trustLevel: 'trusted' })).status, 404)

  known(remoteServer('void-other001'), 'verified')
  await peerService.flush(federation)
  assert.equal((await call('DELETE', '/peers/void-other001')).status, 200)
  assert.deepEqual(trustInBothStores('void-other001'), [undefined, undefined])

  // A caller from elsewhere is not the owner
  assert.equal((await call('POST', `/peers/neo4j/${serverId}/unblock`, undefined, REMOTE)).status, 403)
})

test('/verify/complete verifies a peer that proves its key, but never a blocked one', async (t) => {
  fresh(t)
  const call = await startApp(t)
  const remote = known(remoteServer('void-remote1'))
  const { serverId, secretKey } = remote.identity
  // The proof is checked against whole seconds before now, so the clock stands still for the exchange
  const now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const prove = async () => {
    const { body } = await call('POST', '/verify/challenge', { serverId }, REMOTE)
    return call('POST', '/verify/complete', { serverId, challenge: body.challenge, response: respondToChallenge(body.challenge, secretKey) }, REMOTE)
  }

  const verified = await prove()
  assert.deepEqual(verified.body, { success: true, verified: true, trustLevel: 'verified' })
  await peerService.flush(federation)
  assert.deepEqual(trustInBothStores(serverId), ['verified', 'verified'])

  // Verifying again does not lower a peer the owner trusts
  federation.setTrustLevel(serverId, 'trusted')
  assert.equal((await prove()).body.trustLevel, 'trusted')

  federation.blockPeer(serverId)
  const refused = await prove()
  assert.equal(refused.status, 403)
  assert.deepEqual(refused.body, { success: false, verified: false, trustLevel: 'blocked', error: 'Peer is blocked' })
  await peerService.flush(federation)
  assert.deepEqual(trustInBothStores(serverId), ['blocked', 'blocked'])

  federation.unblockPeer(serverId)
  assert.equal((await prove()).body.trustLevel, 'verified')
})

test('an encrypted message from a blocked peer is refused, whatever its type', async (t) => {
  fresh(t)
  const call = await startApp(t)
  const remote = known(remoteServer('void-remote1'), 'trusted')
  const send = (message) => {
    const encrypted = remote.encrypt({ ...message, from: 'void-remote1', timestamp: Date.now() }, federation.identity.publicKey)
    return call('POST', '/message', { fromServerId: 'void-remote1', encrypted, signature: remote.sign(encrypted) }, REMOTE)
  }

  const answered = await send({ type: 'capability_check' })
  assert.equal(answered.status, 200)
  assert.equal(answered.body.response.type, 'capability_response')

  federation.blockPeer('void-remote1')
  for (const type of ['capability_check', 'memory_query', 'memory_share', 'audio_query', 'audio_share']) {
    const refused = await send({ type })
    assert.equal(refused.status, 403, type)
    assert.equal(refused.body.error, 'Peer is blocked', type)
  }
})

test('a blocked peer joining the relay stays blocked, and its relayed messages are refused', async (t) => {
  fresh(t)
  known(remoteServer('void-blocked1'), 'verified')
  federation.blockPeer('void-blocked1')

  const relay = new RelayClientService()
  relay.federationService = federation
  relay.socket = new EventEmitter()
  relay.setupEventHandlers()
  let handled = 0
  relay.onMessage('audio_query', () => { handled++; return { success: true } })
  relay.onMessage('broadcast:announce', () => { handled++ })

  relay.socket.emit('relay:peer-joined', { serverId: 'void-blocked1', manifest: { publicKey: 'pk', capabilities: ['memory'] } })
  relay.socket.emit('relay:peer-joined', { serverId: 'void-joined01', manifest: { publicKey: 'pk2', capabilities: ['memory'] } })
  await peerService.flush(federation)
  assert.deepEqual(trustInBothStores('void-blocked1'), ['blocked', 'blocked'])
  assert.deepEqual(trustInBothStores('void-joined01'), ['seen', 'seen'])

  const ack = (from) => new Promise(resolve => relay.socket.emit('relay:message', { from, type: 'audio_query', payload: {} }, resolve))
  assert.deepEqual(await ack('void-blocked1'), { success: false, error: 'Peer is blocked' })
  relay.socket.emit('relay:broadcast', { from: 'void-blocked1', type: 'announce' })
  assert.equal(handled, 0)
  assert.deepEqual(await ack('void-joined01'), { success: true })
  assert.equal(handled, 1)

  // Leaving the relay lowers health in both stores, not trust
  relay.socket.emit('relay:peer-left', { serverId: 'void-joined01' })
  await peerService.flush(federation)
  assert.equal(federation.getPeer('void-joined01').healthScore, 0.9)
  assert.equal(nodes.get('void-joined01').healthScore, 0.9)
  assert.deepEqual(trustInBothStores('void-joined01'), ['seen', 'seen'])
})

test('bootstrap discovery does not raise a blocked peer, even one its own configuration calls trusted', async (t) => {
  fresh(t)
  known(remoteServer('void-bootnode'), 'trusted')
  known(remoteServer('void-listed01'), 'verified')
  federation.blockPeer('void-bootnode')
  federation.blockPeer('void-listed01')
  fs.writeFileSync(path.join(DATA, 'federation', 'bootstrap-nodes.json'), JSON.stringify([{ endpoint: 'https://boot.example', name: 'Boot', trusted: true, protected: true }]))
  t.after(() => fs.rmSync(path.join(DATA, 'federation', 'bootstrap-nodes.json'), { force: true }))

  const json = (payload) => new Response(JSON.stringify(payload), { headers: { 'content-type': 'application/json' } })
  t.mock.method(global, 'fetch', async (url) => (String(url).endsWith('/manifest')
    ? json({ success: true, manifest: { serverId: 'void-bootnode', publicKey: 'pk', trustLevel: 'trusted' } })
    : json({ success: true, peers: [{ serverId: 'void-listed01', publicKey: 'pk2', endpoint: 'https://void-listed01.example', trustLevel: 'trusted' }] })))

  await federation.bootstrapFromKnownNodes()
  await peerService.flush(federation)
  assert.deepEqual(trustInBothStores('void-bootnode'), ['blocked', 'blocked'])
  assert.deepEqual(trustInBothStores('void-listed01'), ['blocked', 'blocked'])
})

test('memory and audio sync neither pull from a blocked peer nor import what it signed', async (t) => {
  fresh(t)
  const remote = known(remoteServer('void-remote1'), 'trusted')
  federation.blockPeer('void-remote1')
  t.mock.method(global, 'fetch', async () => assert.fail('a blocked peer is not contacted'))

  const memorySync = getMemorySyncService()
  assert.deepEqual(await memorySync.deltaSync('void-remote1'), { success: false, error: 'Peer is blocked' })
  assert.deepEqual(await memorySync.previewImport('void-remote1'), { success: false, error: 'Peer is blocked' })
  assert.deepEqual(await audioSyncService.deltaSync('void-remote1'), { success: false, error: 'Peer is blocked' })

  // A correctly signed export from the blocked peer, however it arrives
  const exportManifest = { sourceServerId: 'void-remote1', exportedAt: new Date().toISOString(), count: 0 }
  const signature = remote.sign(exportManifest)
  assert.deepEqual(await memorySync.importMemories({ manifest: exportManifest, signature, memories: [] }), { success: false, error: 'Peer void-remote1 is blocked' })
  assert.deepEqual(await audioSyncService.importTracks({ manifest: exportManifest, signature, tracks: [] }), { success: false, error: 'Peer void-remote1 is blocked' })
})
