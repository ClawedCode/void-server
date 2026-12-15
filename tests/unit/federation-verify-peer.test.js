// Peer verification. Trust reaches 'verified' in one way: the owner asks (/verify-peer), this server
// sends the peer a fresh challenge and the peer returns a signature, over that challenge and both
// server IDs, that matches the public key already held for it. Covered here: a peer that proves its
// key, every way an answer can fail to (no signature, another key, a replayed or redirected proof,
// an older release's answer), and that no route lets a remote caller raise anyone's trust.
// Runs on the shared services against fake peers on loopback ports; no relay, real peer or database
// is contacted, also when this file is run on its own.
const { tmpDir } = require('./helpers/tmp-dir')
const { listen } = require('./helpers/http-server')
process.env.NEO4J_URI = 'bolt://127.0.0.1:9'
process.env.RELAY_URL = 'http://127.0.0.1:9'
// The fake peers listen on loopback, which only the owner's setting lets a peer endpoint name
process.env.FEDERATION_ALLOW_PRIVATE_ENDPOINTS = 'true'
process.env.FEDERATION_RATE_LIMIT_MAX = '1000'
process.env.VOID_DATA_DIR = tmpDir('verify-peer-')

const test = require('node:test')
const assert = require('node:assert/strict')
const express = require('express')
const bs58Pkg = require('bs58')
const bs58 = bs58Pkg.default || bs58Pkg
const { startFakeServer, sendJson } = require('./helpers/fake-http')
const federationModule = require('../../server/services/federation/federation-service')
const { FederationService, VERIFY_PROTOCOL, verificationProof } = federationModule
const { getPeerService } = require('../../server/services/federation/peer-service')
const federationRoutes = require('../../server/routes/federation')
const { peerId, remoteServer, impostorOf } = require('./helpers/federation-peer')

require('../../server/services/core-notices').setNoticeStore({ notify: async () => {} })

// The shared federation service, without its relay connection and discovery timers
const federation = federationModule.getFederationService()
federationModule.stop()
// The Neo4j copy of the peer list is not under test
Object.assign(getPeerService(), { federationService: federation, isNeo4jAvailable: async () => false })

const ME = federation.identity.serverId
const PEER_LABEL = 'void-remote1'
const PEER = peerId(PEER_LABEL)
// What a same-host proxy adds for a client elsewhere on the network: the TCP peer is still 127.0.0.1.
const REMOTE = { 'x-real-ip': '203.0.113.9' }

const fresh = (t) => {
  for (const method of ['log', 'error']) t.mock.method(console, method, () => {})
  delete process.env.FEDERATION_AUTH_MODE
  federation.peers.clear()
  federation.removedBlocks.clear()
}


// What an up-to-date server's /verify/respond returns for a request body
const honestAnswer = (remote, { challenge, serverId }) => ({
  success: true,
  protocol: VERIFY_PROTOCOL,
  response: remote.answerChallenge(challenge, serverId),
  serverId: remote.identity.serverId,
  publicKey: remote.identity.publicKey
})

// `remote` listening on a loopback port and known to this server at that address. `answer(body)` is
// what its /verify/respond returns (default: an honest answer).
const peerAt = async (t, remote, answer = (body) => honestAnswer(remote, body), trustLevel) => {
  const server = await startFakeServer(t, (request, res) => sendJson(res, 200, answer(request.body)))
  const { serverId, publicKey } = remote.identity
  federation.addPeer({ serverId, publicKey }, server.base)
  if (trustLevel) federation.setTrustLevel(serverId, trustLevel)
  return server
}

const notVerified = async (error, serverId = PEER, trustLevel = 'unknown') => {
  assert.deepEqual(await federation.verifyPeer(serverId), { success: false, verified: false, error })
  assert.equal(federation.getPeer(serverId).trustLevel, trustLevel)
  assert.equal(federation.getPeer(serverId).verifiedAt, undefined)
}

const NO_PROOF = 'The peer did not prove it holds the key on record: the signature on its answer does not match'
const OLD_RELEASE = 'The peer runs an older release whose answer cannot be checked. Verify it again once it is updated'
const OTHER_SERVER = 'A different server answered at this peer\'s address: its server ID or public key is not the one on record'

// This server's routes on a loopback port, with the JSON 404 the app gives an unknown API path
const startApp = async (t) => {
  const app = express()
  app.use(express.json())
  app.use('/api/federation', federationRoutes)
  app.use((req, res) => res.status(404).json({ error: 'Not found' }))
  const { url } = await listen(app, t)
  const call = async (route, body, headers = {}) => {
    const res = await fetch(`${url}/api/federation${route}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body || {}) })
    return { status: res.status, body: await res.json() }
  }
  return { url, call }
}

test('a peer that signs the challenge with the key on record is verified', async (t) => {
  fresh(t)
  const remote = remoteServer(PEER_LABEL)
  const peer = await peerAt(t, remote)

  assert.deepEqual(await federation.verifyPeer(PEER), { success: true, verified: true, serverId: PEER, trustLevel: 'verified' })
  assert.equal(federation.getPeer(PEER).trustLevel, 'verified')
  assert.ok(federation.getPeer(PEER).verifiedAt)

  // One request: the challenge and who is asking. Each verification brings a new 32-byte challenge.
  await federation.verifyPeer(PEER)
  assert.deepEqual(peer.requests.map(r => [r.method, r.url]), Array(2).fill(['POST', '/api/federation/verify/respond']))
  const [first, second] = peer.requests.map(r => r.body)
  assert.deepEqual(Object.keys(first), ['challenge', 'serverId'])
  assert.equal(first.serverId, ME)
  assert.equal(bs58.decode(first.challenge).length, 32)
  assert.notEqual(first.challenge, second.challenge)
})

test('verifying never lowers a trusted peer', async (t) => {
  fresh(t)
  await peerAt(t, remoteServer(PEER_LABEL), undefined, 'trusted')
  assert.equal((await federation.verifyPeer(PEER)).trustLevel, 'trusted')
  assert.equal(federation.getPeer(PEER).trustLevel, 'trusted')
})

test('a peer that answers without a valid signature is not verified', async (t) => {
  fresh(t)
  const remote = remoteServer(PEER_LABEL)
  const answers = {
    'no signature at all': (body) => ({ ...honestAnswer(remote, body), response: undefined }),
    'a signature that is not base58': (body) => ({ ...honestAnswer(remote, body), response: 'not-a-signature!' }),
    'a signature of the wrong size': (body) => ({ ...honestAnswer(remote, body), response: remote.identity.publicKey }),
    'a signature that is not a string': (body) => ({ ...honestAnswer(remote, body), response: { length: 88 } }),
    'a signature over another challenge': (body) => honestAnswer(remote, { ...body, challenge: 'another-challenge' }),
    'a proof made for another verifier': (body) => honestAnswer(remote, { ...body, serverId: 'void-elsewhere' }),
    'an identity signature in place of the proof': (body) => ({ ...honestAnswer(remote, body), response: remote.sign({ serverId: PEER, timestamp: Date.now() }) })
  }
  for (const [name, answer] of Object.entries(answers)) {
    federation.peers.clear()
    await peerAt(t, remote, answer)
    await assert.doesNotReject(notVerified(NO_PROOF), name)
  }
})

test('a proof cannot be replayed: an earlier valid answer fails the next challenge', async (t) => {
  fresh(t)
  const remote = remoteServer(PEER_LABEL)
  let recorded = null
  await peerAt(t, remote, (body) => (recorded ||= honestAnswer(remote, body)))

  assert.equal((await federation.verifyPeer(PEER)).success, true)
  federation.setTrustLevel(PEER, 'unknown')
  assert.deepEqual(await federation.verifyPeer(PEER), { success: false, verified: false, error: NO_PROOF })
  assert.equal(federation.getPeer(PEER).trustLevel, 'unknown')
})

test('a server without the peer\'s key is not verified, whatever it claims', async (t) => {
  fresh(t)
  const remote = remoteServer(PEER_LABEL)
  const impostor = impostorOf(PEER_LABEL)
  // Signs with its own key and claims the peer's
  await peerAt(t, remote, (body) => ({ ...honestAnswer(impostor, body), publicKey: remote.identity.publicKey }))
  await notVerified(NO_PROOF)

  // Hands on a proof it obtained from a third server that does hold a key this server trusts for another name
  federation.peers.clear()
  const other = remoteServer('void-other001')
  await peerAt(t, remote, (body) => ({ ...honestAnswer(other, body), serverId: PEER, publicKey: remote.identity.publicKey }))
  await notVerified(NO_PROOF)

  // Answers as itself, with its own key
  for (const answer of [(body) => honestAnswer(impostor, body), (body) => honestAnswer(other, body)]) {
    federation.peers.clear()
    await peerAt(t, remote, answer)
    await notVerified(OTHER_SERVER)
  }
})

test('a proof names the peer: one key under two server IDs verifies only the ID it signed for', async (t) => {
  fresh(t)
  const remote = remoteServer(PEER_LABEL)
  const alias = Object.assign(new FederationService(), { identity: { ...remote.identity, serverId: 'void-alias001' } })
  // The server at the alias's address relays the challenge to the real holder of the key. A peer store from
  // before server IDs were checked against keys could hold it (one written now never does).
  const server = await peerAt(t, alias, (body) => ({ ...honestAnswer(remote, body), serverId: 'void-alias001' }))
  assert.equal(federation.getPeer('void-alias001'), undefined)
  federation.peers.set('void-alias001', { serverId: 'void-alias001', publicKey: remote.identity.publicKey, endpoint: server.base, trustLevel: 'unknown' })
  await notVerified(NO_PROOF, 'void-alias001')
})

test('an older release\'s answer, signed over a timestamp it keeps to itself, is not verified', async (t) => {
  fresh(t)
  const remote = remoteServer(PEER_LABEL)
  const { serverId, publicKey } = remote.identity
  await peerAt(t, remote, ({ challenge }) => ({ success: true, response: remote.sign({ challenge, timestamp: Date.now() }), serverId, publicKey }))
  await notVerified(OLD_RELEASE)

  // Claiming the current protocol does not make that signature a proof
  federation.peers.clear()
  await peerAt(t, remote, ({ challenge }) => ({ success: true, protocol: VERIFY_PROTOCOL, response: remote.sign({ challenge, timestamp: Date.now() }), serverId, publicKey }))
  await notVerified(NO_PROOF)
})

test('a peer that cannot be reached, or answers with an error or a page, is not verified', async (t) => {
  fresh(t)
  const remote = remoteServer(PEER_LABEL)
  const { serverId, publicKey } = remote.identity
  const before = (endpoint) => { federation.peers.clear(); federation.addPeer({ serverId, publicKey }, endpoint) }

  before('http://127.0.0.1:9')
  const offline = await federation.verifyPeer(PEER)
  assert.match(offline.error, /^The peer did not answer the verification challenge: /)
  assert.deepEqual([offline.success, offline.verified, federation.getPeer(PEER).trustLevel], [false, false, 'unknown'])
  assert.equal(federation.getPeer(PEER).failedChecks, 1)

  const refusing = await startFakeServer(t, (request, res) => sendJson(res, 404, { error: 'Not found' }))
  before(refusing.base)
  await notVerified('The peer did not answer the verification challenge: HTTP 404 Not Found')

  // Any 2xx used to count as verified
  const page = await startFakeServer(t, (request, res) => { res.writeHead(200); res.end('<html>ok</html>') })
  before(page.base)
  await notVerified('The peer did not answer the verification challenge: Answer is not JSON')

  const empty = await startFakeServer(t, (request, res) => sendJson(res, 200, null))
  before(empty.base)
  await notVerified(OTHER_SERVER)
})

test('a peer blocked, removed or given another key while it answers is not verified', async (t) => {
  fresh(t)
  const remote = remoteServer(PEER_LABEL)
  const meanwhile = {
    blocked: () => federation.blockPeer(PEER),
    removed: () => federation.removePeer(PEER),
    // Only a key that gives the same server ID could be taken; the record is changed directly to stand for that
    'given another key': () => federation.peers.set(PEER, { ...federation.getPeer(PEER), publicKey: impostorOf(PEER_LABEL).identity.publicKey })
  }
  for (const [name, change] of Object.entries(meanwhile)) {
    federation.peers.clear()
    federation.removedBlocks.clear()
    await peerAt(t, remote, (body) => { change(); return honestAnswer(remote, body) })
    assert.deepEqual(await federation.verifyPeer(PEER), { success: false, verified: false, error: 'The peer changed while it was being verified: try again' }, name)
    assert.ok(!['verified', 'trusted'].includes(federation.getPeer(PEER)?.trustLevel), name)
  }
})

test('a peer that is unknown, blocked or has no key on record is refused before anything is sent', async (t) => {
  fresh(t)
  t.mock.method(global, 'fetch', async (url) => assert.fail(`unexpected outbound request to ${url}`))
  assert.deepEqual(await federation.verifyPeer('void-nobody01'), { success: false, error: 'Peer not found' })

  federation.addPeer({ serverId: 'void-nokey001' }, 'https://void-nokey001.example')
  assert.match((await federation.verifyPeer('void-nokey001')).error, /^No public key is held for this peer/)

  federation.addPeer({ serverId: PEER, publicKey: remoteServer(PEER_LABEL).identity.publicKey }, 'https://void-remote1.example')
  federation.blockPeer(PEER)
  assert.deepEqual(await federation.verifyPeer(PEER), { success: false, error: 'Peer is blocked: unblock it first' })
  assert.equal(federation.getPeer(PEER).trustLevel, 'blocked')
})

test('a malformed signature or key never verifies and never throws', () => {
  const { publicKey } = federation.identity
  const message = { hello: 'world' }
  const signature = federation.sign(message)
  assert.equal(federation.verify(message, signature, publicKey), true)
  assert.equal(federation.verify({ hello: 'there' }, signature, publicKey), false)
  const malformed = [undefined, null, '', 42, {}, [signature], 'O0Il', 'z'.repeat(5000)]
  for (const bad of [...malformed, publicKey]) assert.equal(federation.verify(message, bad, publicKey), false, `signature ${String(bad).slice(0, 20)}`)
  for (const bad of [...malformed, signature]) assert.equal(federation.verify(message, signature, bad), false, `key ${String(bad).slice(0, 20)}`)
})

test('/verify/respond signs the challenge for the server that asked, as this server, and changes no trust', async (t) => {
  fresh(t)
  const { call } = await startApp(t)
  const remote = remoteServer(PEER_LABEL)
  federation.addPeer({ serverId: PEER, publicKey: remote.identity.publicKey }, 'https://void-remote1.example')

  const { status, body } = await call('/verify/respond', { challenge: 'c-123', serverId: PEER }, REMOTE)
  assert.equal(status, 200)
  assert.deepEqual(Object.keys(body), ['success', 'protocol', 'response', 'serverId', 'publicKey'])
  assert.deepEqual([body.protocol, body.serverId, body.publicKey], [VERIFY_PROTOCOL, ME, federation.identity.publicKey])
  const { publicKey } = federation.identity
  assert.deepEqual(verificationProof('c-123', PEER, ME), { purpose: 'void-federation-peer-verification', challenge: 'c-123', verifier: PEER, responder: ME })
  assert.equal(federation.verify(verificationProof('c-123', PEER, ME), body.response, publicKey), true)
  // Good for that challenge, verifier and responder only
  assert.equal(federation.verify(verificationProof('c-124', PEER, ME), body.response, publicKey), false)
  assert.equal(federation.verify(verificationProof('c-123', 'void-elsewhere', ME), body.response, publicKey), false)
  assert.equal(federation.verify(verificationProof('c-123', PEER, PEER), body.response, publicKey), false)
  assert.equal(federation.verify({ challenge: 'c-123', timestamp: Date.now() }, body.response, publicKey), false)
  assert.equal(federation.getPeer(PEER).trustLevel, 'unknown')

  const long = 'c'.repeat(129)
  for (const bad of [{}, { challenge: 'c-123' }, { serverId: PEER }, { challenge: '', serverId: PEER }, { challenge: long, serverId: PEER },
    { challenge: 'c-123', serverId: long }, { challenge: { toString: 'x' }, serverId: PEER }, { challenge: 'c-123', serverId: 7 }]) {
    const refused = await call('/verify/respond', bad, REMOTE)
    assert.equal(refused.status, 400, JSON.stringify(bad).slice(0, 60))
    assert.match(refused.body.error, /challenge and serverId/)
  }
})

test('no route lets a caller verify itself or anyone else', async (t) => {
  fresh(t)
  const { call } = await startApp(t)
  const remote = remoteServer(PEER_LABEL)
  const peer = await peerAt(t, remote)

  // The self-service routes of earlier releases are gone, for a peer and for the owner alike
  for (const headers of [REMOTE, {}]) {
    assert.equal((await call('/verify/challenge', { serverId: PEER }, headers)).status, 404)
    const proof = { serverId: PEER, challenge: 'c-123', response: remote.sign({ challenge: 'c-123', timestamp: Date.now() }) }
    assert.equal((await call('/verify/complete', proof, headers)).status, 404)
  }
  // Starting a verification is the owner's action
  const refused = await call('/verify-peer', { serverId: PEER }, REMOTE)
  assert.deepEqual([refused.status, refused.body.error], [403, 'Admin role required'])
  assert.equal(peer.requests.length, 0)
  assert.equal(federation.getPeer(PEER).trustLevel, 'unknown')
})

test('the owner\'s /verify-peer verifies a peer, and says why when it does not', async (t) => {
  fresh(t)
  const { call } = await startApp(t)
  const remote = remoteServer(PEER_LABEL)
  let honest = true
  await peerAt(t, remote, (body) => (honest ? honestAnswer(remote, body) : { ...honestAnswer(remote, body), response: undefined }))

  const verified = await call('/verify-peer', { serverId: PEER })
  assert.equal(verified.status, 200)
  assert.deepEqual(verified.body, { success: true, verified: true, serverId: PEER, trustLevel: 'verified' })

  federation.setTrustLevel(PEER, 'seen')
  honest = false
  const failed = await call('/verify-peer', { serverId: PEER })
  assert.equal(failed.status, 400)
  assert.deepEqual(failed.body, { success: false, verified: false, error: NO_PROOF })
  assert.equal(federation.getPeer(PEER).trustLevel, 'seen')

  assert.equal((await call('/verify-peer', {})).status, 400)
})

test('two servers running these routes verify each other over HTTP', async (t) => {
  fresh(t)
  // This server's own routes stand in for the peer: it is known to itself at its loopback address
  const { url } = await startApp(t)
  federation.addPeer({ serverId: ME, publicKey: federation.identity.publicKey }, url)
  assert.deepEqual(await federation.verifyPeer(ME), { success: true, verified: true, serverId: ME, trustLevel: 'verified' })
})
