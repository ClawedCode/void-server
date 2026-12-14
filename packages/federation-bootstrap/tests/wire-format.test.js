// The wire format is fixed: these vectors were made with void-server 0.19.0's own federation code
// before it moved into this package. A change here breaks every server already on the network.
'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('crypto')
const fs = require('fs')
const os = require('os')
const path = require('path')
const nacl = require('tweetnacl')
const fb = require('..')

const seed = crypto.createHash('sha256').update('void federation bootstrap test vector').digest()
const keypair = nacl.sign.keyPair.fromSeed(seed)
const identity = {
  publicKey: fb.bs58.encode(keypair.publicKey),
  secretKey: fb.bs58.encode(keypair.secretKey),
  serverId: 'void-2f7b6559'
}

const VECTORS = {
  publicKey: 'J9emzNTaTXyohNHxr8pYy8r4tMGL2oKfNdF5PJ9GbjFa',
  nodeId: '2f7b6559f5054e2e35006e325652a4bbd056975864a734734693553da6c688c2',
  announcement: {
    nodeId: '2f7b6559f5054e2e35006e325652a4bbd056975864a734734693553da6c688c2',
    endpoint: 'https://node.example',
    publicKey: 'J9emzNTaTXyohNHxr8pYy8r4tMGL2oKfNdF5PJ9GbjFa',
    serverId: 'void-2f7b6559',
    capabilities: ['memory', 'dht-bootstrap'],
    timestamp: 1767225600000,
    signature: '4YmKLovPERbSNFt1uYP87Yj7ZibkhLoBBBp1KWisSUMzGc8Cdi1ivhr9NhfYsGehRb1Z77w9tbZNpm6scLEjF4Lc'
  },
  verificationSignature: '54LZgtP96vz31eB2pddGEfNU7hafbpuzFCmb5Z4Fc6pEW5hvF4SA6jXQ5iccMGTQGKDSz8QVEu5ZDUZD1a6BXXhC'
}

test('server ID and node ID are derived from the public key text', () => {
  assert.equal(identity.publicKey, VECTORS.publicKey)
  assert.equal(fb.serverIdFromPublicKey(identity.publicKey), identity.serverId)
  assert.equal(fb.generateNodeId(identity.publicKey), VECTORS.nodeId)
})

test('a signed announcement is byte-for-byte what void-server signs', (t) => {
  t.mock.method(Date, 'now', () => VECTORS.announcement.timestamp)
  const dht = new fb.Dht({ identity, capabilities: ['memory', 'dht-bootstrap'], endpoint: 'https://node.example' })
  dht.nodeId = fb.generateNodeId(identity.publicKey)
  const announcement = dht.createSignedAnnouncement()
  assert.deepEqual(announcement, VECTORS.announcement)
  assert.deepEqual(Object.keys(announcement), Object.keys(VECTORS.announcement))
  assert.deepEqual(fb.verifyAnnouncement(announcement, { now: VECTORS.announcement.timestamp }), { valid: true })
})

test('a verification answer signs the challenge and both server IDs', () => {
  assert.equal(fb.answerChallenge(identity, 'challenge-123', 'void-verifier'), VECTORS.verificationSignature)
  assert.deepEqual(Object.keys(fb.verificationProof('c', 'v', 'r')), ['purpose', 'challenge', 'verifier', 'responder'])
  assert.equal(fb.VERIFY_PROTOCOL, 2)
  const answer = { serverId: identity.serverId, publicKey: identity.publicKey, protocol: 2, response: VECTORS.verificationSignature }
  assert.equal(fb.verificationAnswerError(answer, { challenge: 'challenge-123', verifierId: 'void-verifier', expected: identity }), null)
  assert.match(fb.verificationAnswerError(answer, { challenge: 'another', verifierId: 'void-verifier', expected: identity }), /did not prove/)
  assert.match(fb.verificationAnswerError({ ...answer, protocol: 1 }, { challenge: 'challenge-123', verifierId: 'void-verifier', expected: identity }), /older release/)
  assert.match(fb.verificationAnswerError({ ...answer, serverId: 'void-other' }, { challenge: 'challenge-123', verifierId: 'void-verifier', expected: identity }), /different server/)
})

test('the relay sign-in message and relay addresses', () => {
  assert.equal(fb.relayAuthMessage('void-2f7b6559', 1767225600000), '{"action":"federation:auth","timestamp":1767225600000,"serverId":"void-2f7b6559"}')
  assert.equal(fb.relaySocketUrl('https://hub.example'), 'wss://hub.example/relay')
  assert.equal(fb.relaySocketUrl('http://127.0.0.1:4421'), 'ws://127.0.0.1:4421/relay')
  assert.equal(fb.relayOnlyEndpoint('void-abc'), 'relay://void-abc')
  assert.equal(fb.isRelayOnly(' RELAY://void-abc'), true)
  assert.equal(fb.isRelayOnly('https://hub.example'), false)
})

test('signatures: any change to the message or a malformed key or signature fails, never throws', () => {
  const signature = fb.signMessage({ a: 1, b: 'two' }, identity.secretKey)
  assert.equal(fb.verifySignature({ a: 1, b: 'two' }, signature, identity.publicKey), true)
  assert.equal(fb.verifySignature({ b: 'two', a: 1 }, signature, identity.publicKey), false, 'key order is part of the message')
  assert.equal(fb.verifySignature({ a: 1, b: 'two' }, signature, fb.generateIdentity().publicKey), false)
  for (const bad of [undefined, null, 42, '', '0OIl', 'x'.repeat(500), signature.slice(1)]) {
    assert.equal(fb.verifySignature({ a: 1 }, bad, identity.publicKey), false)
    assert.equal(fb.verifySignature({ a: 1 }, signature, bad), false)
  }
})

test('the identity file is created once, owner-only, and read back as it is', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-identity-'))
  const file = path.join(dir, 'nested', 'identity.json')
  const first = fb.loadOrCreateIdentity(file)
  assert.equal(first.created, true)
  assert.deepEqual(Object.keys(first.identity), ['publicKey', 'secretKey', 'createdAt', 'serverId'])
  assert.equal(first.identity.serverId, fb.serverIdFromPublicKey(first.identity.publicKey))
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600)

  const second = fb.loadOrCreateIdentity(file)
  assert.deepEqual(second, { identity: first.identity, created: false })
  fs.rmSync(dir, { recursive: true, force: true })
})
