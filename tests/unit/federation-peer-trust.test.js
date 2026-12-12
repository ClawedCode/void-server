// Trust and protection of a federation peer are local decisions. A peer's manifest (or a bootstrap node's
// list of peers) is remote data, so it must never set them: otherwise a remote node could mark itself or
// others 'trusted', or mark peers 'blocked' or protected. (customName is the peer's own advertised name.)
const test = require('node:test')
const assert = require('node:assert/strict')
const { FederationService } = require('../../server/services/federation/federation-service')

const service = () => {
  const s = new FederationService()
  s.identity = { serverId: 'void-local' }
  s.savePeers = () => {}
  return s
}

const remoteManifest = (extra = {}) => ({
  serverId: 'void-remote',
  publicKey: 'pk',
  version: '0.18.0',
  capabilities: ['memory'],
  ...extra
})

test('a remote manifest cannot set its own trust level or protection', () => {
  const s = service()
  const peer = s.addPeer(remoteManifest({ trustLevel: 'trusted', isProtected: true, customName: 'Official node' }), 'https://remote.example')
  assert.equal(peer.trustLevel, 'unknown')
  assert.equal(peer.isProtected, false)
})

test('a later manifest cannot change the trust the owner set locally', () => {
  const s = service()
  s.addPeer(remoteManifest(), 'https://remote.example')
  s.setTrustLevel('void-remote', 'verified')

  const peer = s.addPeer(remoteManifest({ trustLevel: 'blocked', isProtected: true }), 'https://remote.example')
  assert.equal(peer.trustLevel, 'verified')
  assert.equal(peer.isProtected, false)
})

test('local bootstrap configuration can still mark a peer trusted and protected', () => {
  const s = service()
  const peer = s.addPeer(remoteManifest(), 'https://bootstrap.example', { trustLevel: 'trusted', isProtected: true })
  assert.equal(peer.trustLevel, 'trusted')
  assert.equal(peer.isProtected, true)
})

test('a bootstrap node cannot mark the other peers it lists as trusted', async () => {
  const s = service()
  const listed = { serverId: 'void-listed', publicKey: 'pk2', endpoint: 'https://listed.example', trustLevel: 'trusted', isProtected: true }
  const peer = s.addPeer(listed, listed.endpoint)
  assert.equal(peer.trustLevel, 'unknown')
  assert.equal(peer.isProtected, false)
})
