// A peer's server ID is the one its public key gives (void- and the first 8 hex digits of its SHA-256), as every
// void-server derives its own. Imports are named after the server ID (fed_<id without void->_<memory id>), so an ID a
// server chose for itself could name another peer's imports: a report whose key gives another ID is never recorded, and
// a stored peer like that is left out on load.
const fs = require('fs')
const path = require('path')
const { tmpDir } = require('./helpers/tmp-dir')
process.env.NEO4J_URI = 'bolt://127.0.0.1:9'
const DATA = tmpDir('key-server-id-')
process.env.VOID_DATA_DIR = DATA

const test = require('node:test')
const assert = require('node:assert/strict')
const { serverIdFromPublicKey, relayOnlyEndpoint } = require('@clawedcode/federation-bootstrap')
const { FederationService, keyFitsServerId } = require('../../server/services/federation/federation-service')
const { setNoticeStore } = require('../../server/services/core-notices')
const { remoteServer, impostorOf, peerId, signedExport } = require('./helpers/federation-peer')
const { MemorySyncService } = require('../../server/services/federation/memory-sync-service')

const notices = []
setNoticeStore({ notify: async (notice) => { notices.push(notice) } })

const PEERS = path.join(DATA, 'federation', 'peers.json')

const fresh = (t) => {
  for (const method of ['log', 'error']) t.mock.method(console, method, () => {})
  fs.rmSync(path.join(DATA, 'federation'), { recursive: true, force: true })
  notices.length = 0
  const federation = new FederationService()
  federation.identity = { serverId: 'void-local01', publicKey: 'local' }
  federation.mirrorPeer = () => {}
  return federation
}
const settle = () => new Promise(resolve => setImmediate(resolve))

test('a key gives one server ID; something that is not a key cannot speak for anyone', () => {
  const { publicKey, serverId } = remoteServer('void-honest01').identity
  assert.equal(serverId, serverIdFromPublicKey(publicKey))
  assert.equal(keyFitsServerId(serverId, publicKey), true)
  assert.equal(keyFitsServerId(serverId.slice(5), publicKey), false, 'the same digits without void-')
  assert.equal(keyFitsServerId(peerId('void-other001'), publicKey), false)
  // No key, or one no signature can verify against (test fixtures, older peer lists): nothing to check, nothing it can sign
  for (const key of [undefined, null, '', 'pk-peer', 'TestPubKey-void-x', 42]) assert.equal(keyFitsServerId('void-anything', key), true, String(key))
})

test('collision probe: a server cannot take an ID its key does not give, on any way in', async (t) => {
  const federation = fresh(t)
  const honest = remoteServer('void-honest01')
  const attacker = impostorOf('void-honest01') // its own key, the honest peer's ID
  const victimId = honest.identity.serverId

  // Calling itself by the honest peer's digits without void-: its imports would be fed_<digits>_..., the honest peer's
  const probes = [
    { serverId: victimId.slice(5), publicKey: attacker.identity.publicKey },
    { serverId: victimId, publicKey: attacker.identity.publicKey },
    { serverId: 'void-1234abcd', publicKey: attacker.identity.publicKey }
  ]
  for (const manifest of probes) {
    for (const endpoint of ['https://attacker.example', relayOnlyEndpoint(manifest.serverId)]) {
      for (const local of [{}, { byOwner: true, acceptKey: true, trustLevel: 'trusted' }]) {
        assert.equal(federation.addPeer(manifest, endpoint, local), undefined, `${manifest.serverId} ${endpoint}`)
        assert.equal(federation.getPeer(manifest.serverId), undefined)
      }
    }
  }
  await settle()
  assert.ok(notices.length > 0 && notices.every(n => n.dedupKey.startsWith('peer-id-mismatch:')))
  assert.match(notices[0].body, /ignored/)

  // The honest peer joins under its own ID; the attacker still cannot report itself as it
  assert.equal(federation.addPeer(honest.identity, 'https://honest.example').serverId, victimId)
  federation.addPeer({ serverId: victimId, publicKey: attacker.identity.publicKey }, 'https://attacker.example', { acceptKey: true, byOwner: true })
  assert.equal(federation.getPeer(victimId).publicKey, honest.identity.publicKey)
  assert.equal(federation.getPeer(victimId).endpoint, 'https://honest.example')

  // So an export the attacker signs in the honest peer's name is checked against the honest peer's key
  const sync = new MemorySyncService({ federation, memories: {}, inbox: {}, review: {} })
  const forged = signedExport('memory', attacker, [])
  assert.match((await sync.importMemories(forged)).error, /Invalid signature/)
})

test('a relay-only peer and a peer reported without a key are recorded as before', (t) => {
  const federation = fresh(t)
  const nat = remoteServer('void-natpeer1')
  assert.equal(federation.addPeer(nat.identity, relayOnlyEndpoint(nat.identity.serverId)).endpoint, relayOnlyEndpoint(nat.identity.serverId))
  assert.equal(federation.addPeer({ serverId: 'void-listed01' }, 'https://listed.example').publicKey, undefined)
})

test('a stored peer whose key gives another ID is left out on load and dropped at the next save; the others stay', async (t) => {
  fresh(t)
  const honest = remoteServer('void-honest01')
  const nat = remoteServer('void-natpeer1')
  const attacker = impostorOf('void-honest01')
  const stored = [
    { serverId: honest.identity.serverId, publicKey: honest.identity.publicKey, endpoint: 'https://honest.example', trustLevel: 'trusted' },
    { serverId: nat.identity.serverId, publicKey: nat.identity.publicKey, endpoint: relayOnlyEndpoint(nat.identity.serverId), trustLevel: 'seen' },
    { serverId: 'void-keyless1', endpoint: 'https://keyless.example', trustLevel: 'unknown' },
    { serverId: 'void-fixture1', publicKey: 'pk-fixture', endpoint: 'https://fixture.example', trustLevel: 'unknown' },
    { serverId: '1234abcd', publicKey: attacker.identity.publicKey, endpoint: 'https://attacker.example', trustLevel: 'verified' }
  ]
  fs.mkdirSync(path.dirname(PEERS), { recursive: true })
  fs.writeFileSync(PEERS, JSON.stringify(stored))

  const federation = new FederationService()
  federation.mirrorPeer = () => {}
  federation.loadPeers()
  assert.deepEqual(federation.getAllPeers().map(p => p.serverId).sort(), stored.slice(0, 4).map(p => p.serverId).sort())
  await settle()
  assert.deepEqual(notices.map(n => n.dedupKey), ['peer-id-mismatch:1234abcd'])
  assert.match(notices[0].body, /no longer a peer/)

  federation.savePeers()
  assert.equal(JSON.parse(fs.readFileSync(PEERS, 'utf8')).length, 4)
})

test('the Neo4j copy cannot bring such a peer back', (t) => {
  const federation = fresh(t)
  const attacker = impostorOf('void-honest01')
  federation.peersFileMissing = true
  federation.absorbMirror([{ serverId: peerId('void-honest01'), publicKey: attacker.identity.publicKey, trustLevel: 'trusted', mirrored: true }])
  assert.equal(federation.getPeer(peerId('void-honest01')), undefined)
})
