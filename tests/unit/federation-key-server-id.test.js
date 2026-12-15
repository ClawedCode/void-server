// Imports are named after the server ID (fed_<id without void->_<memory id>), so an ID a server chose for itself could
// name another peer's imports. An ID of the derived form (void- and the first 8 hex digits of the key's SHA-256, as every
// void-server makes its own) must be the one its key gives; any other ID must start with void- and is bound to the
// first key it is recorded with (the relay hub names itself). A report that breaks this is never recorded, and a stored
// peer like that is left out on load, unless it is a protected bootstrap node: that is kept, and the owner is told.
const fs = require('fs')
const path = require('path')
const { tmpDir } = require('./helpers/tmp-dir')
process.env.NEO4J_URI = 'bolt://127.0.0.1:9'
process.env.RELAY_URL = 'http://127.0.0.1:9'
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
  // A self-named ID (the relay hub's form) with an unrelated key; without void- an ID could share another's import prefix
  assert.equal(keyFitsServerId('void-mud-481bf3f0', publicKey), true)
  for (const id of ['mud-481bf3f0', serverId.slice(5), '', 'VOID-1234abcd']) assert.equal(keyFitsServerId(id, publicKey), false, id)
  assert.equal(keyFitsServerId(serverId.slice(5), undefined), false, 'nor without a key')
})

test('an ID is void- and 1 to 64 lowercase letters, digits and -: no two share an import prefix', (t) => {
  // void-a_b with mem_c and void-a with mem_b_c would both be fed_a_b_c here
  for (const id of ['void-a_b', 'void-mud_481bf3f0', 'void-Mud-1', 'void-', `void-${'a'.repeat(65)}`, 'void-a.b', 'void-a b', 'void-ä']) {
    assert.equal(keyFitsServerId(id, undefined), false, id)
  }
  for (const id of ['void-a', 'void-mud-481bf3f0', `void-${'a'.repeat(64)}`, 'void-e2etest-contrib']) assert.equal(keyFitsServerId(id, undefined), true, id)
  const federation = fresh(t)
  assert.equal(federation.addPeer({ serverId: 'void-a_b' }, 'https://ab.example'), undefined)
  assert.equal(federation.getPeer('void-a_b'), undefined)
})

test('fresh install: a relay user registered under the hub\'s ID before bootstrap does not keep the real hub out', async (t) => {
  const federation = fresh(t)
  const HUB = 'https://hub.example'
  const hubId = 'void-mud-481bf3f0'
  process.env.RELAY_URL = HUB
  t.after(() => { process.env.RELAY_URL = 'http://127.0.0.1:9' })
  const hub = remoteServer('void-mud-hub')
  const squatter = impostorOf('void-mud-hub')
  // The relay lists peers about a second after start, bootstrap runs later: the squatter is recorded first, as the
  // relay client records a peer that joins (relay-client-service.js)
  const joined = (publicKey, extra = {}) => federation.addPeer({ serverId: hubId, publicKey, ...extra }, relayOnlyEndpoint(hubId), { trustLevel: 'seen', reached: true })
  assert.equal(joined(squatter.identity.publicKey).publicKey, squatter.identity.publicKey)

  t.mock.method(global, 'fetch', async (url) => new Response(JSON.stringify(String(url).endsWith('/manifest')
    ? { success: true, manifest: { serverId: hubId, publicKey: hub.identity.publicKey } }
    : { success: true, peers: [{ serverId: hubId, publicKey: squatter.identity.publicKey }] })))
  await federation.bootstrapFromKnownNodes()
  const held = federation.getPeer(hubId)
  assert.deepEqual([held.publicKey, held.endpoint, held.trustLevel, held.isProtected], [hub.identity.publicKey, HUB, 'trusted', true])

  // From then on the hub's record comes from its endpoint only: the relay, a peer list or the DHT change nothing, with
  // the squatter's key or the hub's own
  const before = structuredClone(federation.getPeer(hubId))
  joined(squatter.identity.publicKey)
  joined(hub.identity.publicKey, { customName: 'Totally the hub', capabilities: ['memory'] })
  federation.addPeer({ serverId: hubId, publicKey: hub.identity.publicKey }, 'https://elsewhere.example', { signedEndpoint: true })
  assert.deepEqual(federation.getPeer(hubId), before)
  await federation.bootstrapFromKnownNodes()
  assert.equal(federation.getPeer(hubId).publicKey, hub.identity.publicKey)

  // And an export the squatter signs in the hub's name does not verify
  const sync = new MemorySyncService({ federation, memories: {}, inbox: {}, review: {} })
  const forged = signedExport('memory', Object.assign(impostorOf('void-mud-hub'), { identity: { ...squatter.identity, serverId: hubId } }), [])
  assert.match((await sync.importMemories(forged)).error, /Invalid signature/)
})

test('a self-named peer (the relay hub) is recorded with its key, stays, and no other key can claim its ID', async (t) => {
  const federation = fresh(t)
  const hub = remoteServer('void-mud-hub')
  const hubId = 'void-mud-481bf3f0'
  const manifest = { serverId: hubId, publicKey: hub.identity.publicKey }
  assert.notEqual(serverIdFromPublicKey(hub.identity.publicKey), hubId)
  const recorded = federation.addPeer(manifest, 'https://hub.example', { trustLevel: 'trusted', isProtected: true, reached: true })
  assert.deepEqual([recorded.serverId, recorded.publicKey, recorded.isProtected], [hubId, hub.identity.publicKey, true])
  // Reported again at every bootstrap: it stays as it is
  federation.addPeer(manifest, 'https://hub.example', { trustLevel: 'trusted', isProtected: true, reached: true })
  assert.equal(federation.getPeer(hubId).publicKey, hub.identity.publicKey)

  // Another key claiming the ID, from the relay, a peer list or the DHT, is refused, and the owner is told
  const other = impostorOf('void-mud-hub')
  federation.addPeer({ serverId: hubId, publicKey: other.identity.publicKey }, 'https://elsewhere.example', { trustLevel: 'trusted' })
  federation.addPeer({ serverId: hubId, publicKey: other.identity.publicKey }, relayOnlyEndpoint(hubId), { signedEndpoint: true })
  assert.deepEqual([federation.getPeer(hubId).publicKey, federation.getPeer(hubId).endpoint], [hub.identity.publicKey, 'https://hub.example'])
  await settle()
  assert.deepEqual([...new Set(notices.map(n => n.dedupKey))], [`peer-key-change:${hubId}`])
  assert.match(notices[0].body, /ignored/)
  // So an export signed with that key in the hub's name does not verify
  const sync = new MemorySyncService({ federation, memories: {}, inbox: {}, review: {} })
  const forged = signedExport('memory', Object.assign(impostorOf('void-mud-hub'), { identity: { ...other.identity, serverId: hubId } }), [])
  assert.match((await sync.importMemories(forged)).error, /Invalid signature/)
})

test('a protected bootstrap node is never dropped by the ID check: it is kept and the owner is told', async (t) => {
  const federation = fresh(t)
  const node = impostorOf('void-bootnode') // a derived-form ID its key does not give
  const manifest = { serverId: node.identity.serverId, publicKey: node.identity.publicKey }
  assert.equal(federation.addPeer(manifest, 'https://boot.example', { trustLevel: 'trusted', isProtected: true }).serverId, manifest.serverId)
  assert.equal(federation.addPeer(manifest, 'https://boot2.example', {}), federation.getPeer(manifest.serverId), 'held and protected: kept')
  await settle()
  assert.ok(notices.length > 0 && notices.every(n => n.dedupKey === `peer-id-mismatch:${manifest.serverId}` && /protected bootstrap node/.test(n.body)))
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

test('a stored peer whose ID does not fit its key is left out on load and dropped at the next save; the others stay', async (t) => {
  fresh(t)
  const honest = remoteServer('void-honest01')
  const nat = remoteServer('void-natpeer1')
  const attacker = impostorOf('void-honest01')
  const protectedNode = impostorOf('void-protect1') // a derived-form ID its key does not give
  const stored = [
    { serverId: honest.identity.serverId, publicKey: honest.identity.publicKey, endpoint: 'https://honest.example', trustLevel: 'trusted' },
    { serverId: nat.identity.serverId, publicKey: nat.identity.publicKey, endpoint: relayOnlyEndpoint(nat.identity.serverId), trustLevel: 'seen' },
    { serverId: 'void-keyless1', endpoint: 'https://keyless.example', trustLevel: 'unknown' },
    { serverId: 'void-fixture1', publicKey: 'pk-fixture', endpoint: 'https://fixture.example', trustLevel: 'unknown' },
    { serverId: 'void-mud-481bf3f0', publicKey: remoteServer('void-mud-hub').identity.publicKey, endpoint: 'https://hub.example', trustLevel: 'trusted', isProtected: true },
    { serverId: protectedNode.identity.serverId, publicKey: protectedNode.identity.publicKey, endpoint: 'https://protected.example', trustLevel: 'trusted', isProtected: true },
    { serverId: '1234abcd', publicKey: attacker.identity.publicKey, endpoint: 'https://attacker.example', trustLevel: 'verified' },
    { serverId: peerId('void-other001'), publicKey: attacker.identity.publicKey, endpoint: 'https://attacker.example', trustLevel: 'verified' }
  ]
  fs.mkdirSync(path.dirname(PEERS), { recursive: true })
  fs.writeFileSync(PEERS, JSON.stringify(stored))

  const federation = new FederationService()
  federation.mirrorPeer = () => {}
  federation.loadPeers()
  assert.deepEqual(federation.getAllPeers().map(p => p.serverId).sort(), stored.slice(0, 6).map(p => p.serverId).sort())
  await settle()
  assert.deepEqual(notices.map(n => n.dedupKey).sort(), [`peer-id-mismatch:${protectedNode.identity.serverId}`, 'peer-id-mismatch:1234abcd', `peer-id-mismatch:${peerId('void-other001')}`].sort())
  assert.match(notices.find(n => n.dedupKey === 'peer-id-mismatch:1234abcd').body, /no longer a peer/)
  assert.match(notices.find(n => n.dedupKey === `peer-id-mismatch:${protectedNode.identity.serverId}`).body, /protected bootstrap node.*kept/)

  // The binding of the self-named one holds from the store: another key is refused
  federation.addPeer({ serverId: 'void-mud-481bf3f0', publicKey: attacker.identity.publicKey }, 'https://hub.example')
  assert.equal(federation.getPeer('void-mud-481bf3f0').publicKey, stored[4].publicKey)

  federation.savePeers()
  assert.equal(JSON.parse(fs.readFileSync(PEERS, 'utf8')).length, 6)
})

test('the Neo4j copy cannot bring such a peer back', (t) => {
  const federation = fresh(t)
  const attacker = impostorOf('void-honest01')
  federation.peersFileMissing = true
  federation.absorbMirror([{ serverId: peerId('void-honest01'), publicKey: attacker.identity.publicKey, trustLevel: 'trusted', mirrored: true }])
  assert.equal(federation.getPeer(peerId('void-honest01')), undefined)
})
