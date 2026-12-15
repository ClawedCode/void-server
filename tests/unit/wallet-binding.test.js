// Wallet bindings (ADR 0023): a server's identity and its wallets sign for each other; verified against the peer's key
const test = require('node:test')
const assert = require('node:assert/strict')
const nacl = require('tweetnacl')
const bs58Pkg = require('bs58')
const bs58 = bs58Pkg.default || bs58Pkg
const { signMessage, serverIdFromPublicKey } = require('@clawedcode/federation-bootstrap')
const { buildBinding, verifyBinding, digestOf, serverMessage, walletMessage } = require('../../server/services/federation/wallet-binding')

const walletOf = (seed) => {
  const { publicKey, secretKey } = nacl.sign.keyPair.fromSeed(Buffer.alloc(32, seed))
  return { key: bs58.encode(publicKey), sign: (m) => bs58.encode(nacl.sign.detached(Buffer.from(m, 'utf-8'), secretKey)) }
}
const serverOf = (seed) => {
  const { publicKey, secretKey } = nacl.sign.keyPair.fromSeed(Buffer.alloc(32, seed))
  const serverKey = bs58.encode(publicKey)
  return { serverId: serverIdFromPublicKey(serverKey), publicKey: serverKey, sign: (m) => signMessage(m, bs58.encode(secretKey)) }
}
const alice = walletOf(1)
const bob = walletOf(2)
const mallory = walletOf(3)
const server = serverOf(10)
const other = serverOf(11)
const wallets = { [alice.key]: alice, [bob.key]: bob, [mallory.key]: mallory }

const bind = (srv, keys, signWallet = (w, m) => wallets[w]?.sign(m)) => buildBinding({
  serverId: srv.serverId,
  serverKey: srv.publicKey,
  wallets: keys,
  createdAt: '2026-12-15T00:00:00.000Z',
  signServer: srv.sign,
  signWallet
})
const peerOf = (srv) => ({ serverId: srv.serverId, publicKey: srv.publicKey })

test('format v1 fixture: the digest both sides sign', () => {
  const core = { type: 'void-wallet-binding', v: 1, serverId: server.serverId, serverKey: server.publicKey, wallets: [alice.key, bob.key].sort(), createdAt: '2026-12-15T00:00:00.000Z' }
  // A change that makes this fail is a format break, not a test to update
  assert.equal(digestOf(core), '63be2472bed2d64d66140f61bb27964e50c63d25f978d332ac20c6908ac06993')
})

test('a binding both sides signed binds its wallets to the peer whose key signed it', () => {
  const binding = bind(server, [bob.key, alice.key, alice.key])
  assert.deepEqual(binding.wallets, [alice.key, bob.key].sort())
  assert.deepEqual(verifyBinding(binding, peerOf(server)), { ok: true, wallets: binding.wallets, createdAt: binding.createdAt })
})

test('neither side can claim the other alone', () => {
  // The server lists a wallet that did not sign: that wallet is not bound, the others are
  const listed = bind(server, [alice.key, mallory.key], (w, m) => (w === mallory.key ? null : wallets[w].sign(m)))
  assert.deepEqual(listed.wallets, [alice.key])
  const forged = { ...bind(server, [alice.key, bob.key]) }
  forged.walletSigs = { ...forged.walletSigs, [bob.key]: forged.walletSigs[alice.key] }
  assert.deepEqual(verifyBinding(forged, peerOf(server)).wallets, [alice.key])
  // A wallet's signature for one server does not bind it to another: the digest names the server
  const theirs = bind(other, [alice.key])
  const moved = { ...bind(server, [alice.key]), walletSigs: theirs.walletSigs }
  assert.deepEqual(verifyBinding(moved, peerOf(server)).wallets, [])
  // A wallet cannot attach itself to a server that did not sign the list
  const unsigned = { ...bind(server, [alice.key]), serverSig: alice.sign(serverMessage(digestOf(bind(server, [alice.key])))) }
  assert.match(verifyBinding(unsigned, peerOf(server)).error, /server signature/)
})

test('a binding is checked against the peer it came from', () => {
  const binding = bind(other, [alice.key])
  assert.match(verifyBinding(binding, peerOf(server)).error, /not signed by this peer/)
  assert.match(verifyBinding({ ...binding, serverId: server.serverId }, peerOf(server)).error, /serverId must be the id/)
  assert.match(verifyBinding({ ...binding, extra: 1 }, peerOf(other)).error, /exactly the fields/)
  assert.match(verifyBinding({ ...binding, wallets: [] }, peerOf(other)).error, /1 to 8/)
  assert.match(verifyBinding(null, peerOf(other)).error, /Invalid binding/)
})

test('the server and wallet messages differ, so one signature never stands for the other', () => {
  const digest = 'ab'.repeat(32)
  assert.notEqual(serverMessage(digest), walletMessage(digest))
  assert.match(serverMessage(digest), /^void-wallet-binding:v1:server:/)
  assert.match(walletMessage(digest), /^void-wallet-binding:v1:wallet:/)
  assert.equal(bind(server, [alice.key], () => null), null)
})
