// Where this server will send a federation request, and who may say where a peer is.
//  - One validator (server/utils/endpoint-validation.js) refuses loopback, private, link-local,
//    unique-local and unspecified addresses in every form a URL can write them, local names and
//    URLs with credentials; only the owner's settings let a private address through.
//  - peerRequest runs it on every request, so an endpoint stored by an older release is refused too.
//  - A known peer keeps its address, key and place in the list unless the owner acts or the peer
//    signs with the key on record: a bootstrap node's list, an unsigned announcement, a find-node
//    answer or a caller's word change nothing, and the same goes for DHT routing table entries.
//  - /ping answers and records nothing.
// Runs on the shared services with every outbound request faked; no relay, peer or database is
// contacted, also when this file is run on its own.
const fs = require('fs')
const path = require('path')
const { tmpDir } = require('./helpers/tmp-dir')
const { listen } = require('./helpers/http-server')
process.env.NEO4J_URI = 'bolt://127.0.0.1:9'
// The relay hub, and so the built-in bootstrap node (a reserved name: it never resolves)
const HUB = 'https://hub.example'
process.env.RELAY_URL = HUB
process.env.FEDERATION_RATE_LIMIT_MAX = '1000'
process.env.FEDERATION_MODE = 'dht'
const DATA = tmpDir('endpoint-trust-')
process.env.VOID_DATA_DIR = DATA

const test = require('node:test')
const assert = require('node:assert/strict')
const express = require('express')
const { validateFederationEndpoint, isPrivateHost, sameEndpoint } = require('../../server/utils/endpoint-validation')
const federationModule = require('../../server/services/federation/federation-service')
const { getPeerService } = require('../../server/services/federation/peer-service')
const { getMemorySyncService } = require('../../server/services/federation/memory-sync-service')
const { getDHTService, generateNodeId, K } = require('../../server/services/federation/dht-service')
const { peerRequest } = require('../../server/services/federation/peer-http')
const { setNoticeStore } = require('../../server/services/core-notices')
const federationRoutes = require('../../server/routes/federation')
const { impostorOf, peerId, remoteServer } = require('./helpers/federation-peer')

setNoticeStore({ notify: async () => {} })

// The shared federation service, without its relay connection and discovery timers
const federation = federationModule.getFederationService()
federationModule.stop()
// The Neo4j copy of the peer list is not under test
Object.assign(getPeerService(), { federationService: federation, isNeo4jAvailable: async () => false })

// The shared DHT service, attached by hand so that no route starts its bootstrap timer or refresh job
const dht = Object.assign(getDHTService(), { federationService: federation, nodeId: generateNodeId(federation.identity.publicKey) })

const ENV = ['FEDERATION_ALLOW_PRIVATE_ENDPOINTS', 'FEDERATION_ENDPOINT_ALLOWLIST', 'DHT_REQUIRE_SIGNED_ANNOUNCEMENTS']
const realFetch = global.fetch

// Starts each test from an empty peer list and routing table, with logging muted, the env it changes
// restored and every request to another server answered by `answer(url, init)` (a value to send as
// JSON); the test's own calls to its loopback app go through. Returns the requests that were made.
const fresh = (t, answer = () => ({})) => {
  for (const method of ['log', 'error']) t.mock.method(console, method, () => {})
  const saved = Object.fromEntries(ENV.map(name => [name, process.env[name]]))
  for (const name of ENV) delete process.env[name]
  t.after(() => ENV.forEach(name => (saved[name] === undefined ? delete process.env[name] : (process.env[name] = saved[name]))))
  federation.peers.clear()
  federation.removedBlocks.clear()
  fs.rmSync(path.join(DATA, 'federation', 'dht-state.json'), { force: true })
  dht.loadState()
  dht.bootstrapNodes = []

  const requests = []
  t.mock.method(global, 'fetch', async (url, init) => {
    if (String(url).startsWith('http://127.0.0.1:')) return realFetch(url, init)
    requests.push(String(url))
    return new Response(JSON.stringify(await answer(String(url), init)))
  })
  return requests
}


// Adds `remote` to this server's peers at an endpoint and trust level, as the owner would.
const known = (remote, endpoint, trustLevel) => {
  const { serverId, publicKey } = remote.identity
  federation.addPeer({ serverId, publicKey, capabilities: ['memory'] }, endpoint, { byOwner: true })
  if (trustLevel) federation.setTrustLevel(serverId, trustLevel)
  return remote
}

// What a server says about a DHT node, and the announcement that node signs for an endpoint
const describe = (remote, endpoint) => {
  const { serverId, publicKey } = remote.identity
  return { nodeId: generateNodeId(publicKey), endpoint, publicKey, serverId }
}
const announcement = (remote, endpoint, signer = remote) => {
  const payload = { ...describe(remote, endpoint), capabilities: ['memory'], timestamp: Date.now() }
  return { ...payload, signature: signer.sign(payload) }
}
const nodeOf = (remote) => dht.routingTable.getNode(generateNodeId(remote.identity.publicKey))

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

// --- The validator -----------------------------------------------------------------------------------

const NOT_PUBLIC = {
  'IPv4 loopback': ['http://127.0.0.1:4420', 'http://127.255.255.254', 'https://127.0.0.1'],
  'IPv4 private': ['http://10.0.0.1', 'http://10.255.255.255', 'http://172.16.0.1', 'http://172.31.255.255', 'http://192.168.1.20:4420'],
  'IPv4 link-local (cloud metadata)': ['http://169.254.169.254/latest/meta-data', 'http://169.254.0.1'],
  'IPv4 carrier-grade NAT': ['http://100.64.0.1', 'http://100.127.255.255'],
  'IPv4 unspecified': ['http://0.0.0.0:4420', 'http://0', 'http://0.1.2.3'],
  'IPv4 multicast, reserved and broadcast': ['http://224.0.0.1', 'http://240.0.0.1', 'http://255.255.255.255'],
  'IPv4 special-purpose': ['http://192.0.0.1', 'http://198.18.0.1', 'http://198.19.255.255'],
  'IPv4 as one decimal number': ['http://2130706433', 'http://167772161', 'http://3232235777:4420'],
  'IPv4 in hex': ['http://0x7f000001', 'http://0x7f.0.0.1', 'http://0x7f.1', 'http://0xA9FEA9FE', 'http://0xc0.0xa8.0x1.0x1'],
  'IPv4 in octal': ['http://0177.0.0.1', 'http://017700000001', 'http://012.0.0.1', 'http://0300.0250.1.1'],
  'IPv4 with fewer parts': ['http://127.1', 'http://10.1', 'http://192.168.257', 'http://127.0.1'],
  'IPv4 with a trailing dot or full-width digits': ['http://127.0.0.1.', 'http://１２７.０.０.１', 'http://127。0。0。1'],
  'IPv6 loopback': ['http://[::1]', 'http://[::1]:4420', 'http://[0:0:0:0:0:0:0:1]', 'http://[0000:0000:0000:0000:0000:0000:0000:0001]'],
  'IPv6 unspecified': ['http://[::]', 'http://[0:0:0:0:0:0:0:0]:4420'],
  'IPv6 link-local': ['http://[fe80::1]', 'http://[FE80::1ff:fe23:4567:890a]', 'http://[febf::1]'],
  'IPv6 unique-local': ['http://[fc00::1]', 'http://[fd12:3456:789a::1]:4420', 'http://[fdff:ffff::]'],
  'IPv6 site-local and multicast': ['http://[fec0::1]', 'http://[ff02::1]', 'http://[ff0e::101]'],
  'IPv4-mapped IPv6': ['http://[::ffff:127.0.0.1]', 'http://[::ffff:7f00:1]', 'http://[::FFFF:10.0.0.1]', 'http://[::ffff:192.168.1.1]:4420', 'http://[0:0:0:0:0:ffff:a9fe:a9fe]', 'http://[::ffff:0.0.0.0]'],
  'IPv4 carried in other IPv6 forms': ['http://[::127.0.0.1]', 'http://[::10.0.0.1]', 'http://[64:ff9b::7f00:1]', 'http://[64:ff9b::10.0.0.1]', 'http://[2002:7f00:1::1]', 'http://[2002:c0a8:101::]', 'http://[2002:a9fe:a9fe::1]'],
  'IPv6 outside global unicast': ['http://[100::1]', 'http://[4000::1]', 'http://[::2]'],
  localhost: ['http://localhost', 'http://localhost:4420', 'http://LOCALHOST', 'http://localhost.', 'http://void.localhost', 'http://a.b.localhost:4420'],
  'a single-label name': ['http://neo4j:7474', 'http://ipfs:5001', 'http://ollama:11434', 'http://router', 'http://nas.'],
  'a local-only suffix': ['http://printer.local', 'http://db.internal', 'http://nas.lan', 'http://box.home', 'http://wiki.corp', 'http://pc.localdomain', 'http://router.home.arpa', 'http://app.intranet', 'http://svc.private', 'http://NAS.Local.']
}

const PUBLIC = [
  'https://peer.example', 'http://peer.example:4420', 'https://void.peer.example.com', 'https://8.8.8.8', 'http://1.1.1.1:4420',
  // The addresses next to each private range
  'http://9.255.255.255', 'http://11.0.0.1', 'http://172.15.255.255', 'http://172.32.0.1', 'http://192.167.255.255', 'http://192.169.0.1',
  'http://169.253.255.255', 'http://169.255.0.1', 'http://100.63.255.255', 'http://100.128.0.1', 'http://126.255.255.255', 'http://128.0.0.1', 'http://223.255.255.255',
  'http://198.17.255.255', 'http://198.20.0.1',
  'http://[2606:4700:4700::1111]', 'https://[2001:4860:4860::8888]:4420', 'http://[::ffff:8.8.8.8]', 'http://[2002:808:808::1]',
  // Names that only look local
  'https://localhost.example', 'https://local.example.com', 'https://internal-tools.example', 'https://mylocalhost.example', 'https://127.0.0.1.example'
]

test('a host that is not a public address is refused, however the URL writes it', () => {
  for (const [kind, endpoints] of Object.entries(NOT_PUBLIC)) {
    for (const endpoint of endpoints) {
      assert.deepEqual(validateFederationEndpoint(endpoint), { ok: false, reason: 'endpoint not allowed' }, `${kind}: ${endpoint}`)
      assert.equal(isPrivateHost(new URL(endpoint).hostname), true, `${kind}: ${endpoint}`)
    }
  }
})

test('a public address or name is allowed, and its origin is what is stored and requested', () => {
  for (const endpoint of PUBLIC) {
    const checked = validateFederationEndpoint(endpoint)
    assert.equal(checked.ok, true, endpoint)
    assert.equal(checked.origin, new URL(endpoint).origin, endpoint)
  }

  const origins = {
    ' https://Peer.Example:443/void/?token=1#frag ': 'https://peer.example',
    'http://peer.example:80': 'http://peer.example',
    'http://peer.example:4420///': 'http://peer.example:4420',
    'HTTPS://PEER.EXAMPLE./api/federation': 'https://peer.example.',
    'http://134744072': 'http://8.8.8.8',
    'http://[2606:4700:4700:0:0:0:0:1111]/x': 'http://[2606:4700:4700::1111]'
  }
  for (const [endpoint, origin] of Object.entries(origins)) assert.equal(validateFederationEndpoint(endpoint).origin, origin, endpoint)
})

test('credentials, other schemes and things that are not URLs are refused, also when private addresses are allowed', (t) => {
  fresh(t)
  const refused = {
    'endpoint must not contain credentials': ['https://user:pw@peer.example', 'https://user@peer.example', 'https://:pw@peer.example', 'http://127.0.0.1@peer.example', 'https://peer.example@127.0.0.1'],
    'unsupported endpoint protocol': ['ftp://peer.example', 'file:///etc/passwd', 'relay://void-12345678', 'ws://peer.example', 'gopher://127.0.0.1:6379/_x', 'javascript:alert(1)', 'data:text/plain,x'],
    'invalid endpoint URL': ['not a url', 'peer.example', '//peer.example', 'http://', 'http://1.2.3.4.5', 'http://256.256.256.256', 'http://[fe80::1%25eth0]', 'http://[::1', 'http://peer.example:99999'],
    'endpoint required': ['', null, undefined, 42, {}, ['https://peer.example']]
  }
  for (const allowPrivate of ['false', 'true']) {
    process.env.FEDERATION_ALLOW_PRIVATE_ENDPOINTS = allowPrivate
    for (const [reason, endpoints] of Object.entries(refused)) {
      for (const endpoint of endpoints) assert.deepEqual(validateFederationEndpoint(endpoint), { ok: false, reason }, `${allowPrivate}: ${String(endpoint)}`)
    }
  }
})

test('only the owner\'s settings let a private address through', (t) => {
  fresh(t)
  const lan = ['http://127.0.0.1:4420', 'http://192.168.1.20:4420', 'http://[::1]:4420', 'http://[fd00::20]', 'http://nas.lan', 'http://localhost:4420']

  process.env.FEDERATION_ALLOW_PRIVATE_ENDPOINTS = 'true'
  for (const endpoint of lan) assert.equal(validateFederationEndpoint(endpoint).ok, true, endpoint)
  // Any other value is not a yes
  for (const value of ['1', 'TRUE', 'yes', '']) {
    process.env.FEDERATION_ALLOW_PRIVATE_ENDPOINTS = value
    for (const endpoint of lan) assert.equal(validateFederationEndpoint(endpoint).ok, false, `${value}: ${endpoint}`)
  }
  delete process.env.FEDERATION_ALLOW_PRIVATE_ENDPOINTS

  // The allowlist names hosts (any port) or exact origins, and nothing that merely starts like one
  process.env.FEDERATION_ENDPOINT_ALLOWLIST = ' nas.lan , http://192.168.1.20:4420, [::1],10.0.0.5 '
  const listed = {
    'http://nas.lan': true,
    'https://NAS.LAN:9443/x': true,
    'http://192.168.1.20:4420/void': true,
    'http://[::1]:4420': true,
    'http://10.0.0.5:4420': true,
    'http://other.lan': false,
    'http://sub.nas.lan': false,
    'http://192.168.1.20': false,
    'http://192.168.1.20:44200': false,
    'https://192.168.1.20:4420': false,
    'http://192.168.1.200:4420': false,
    'http://10.0.0.50': false,
    'http://10.0.0.5.lan': false,
    'http://[::2]': false,
    'http://127.0.0.1:4420': false
  }
  for (const [endpoint, ok] of Object.entries(listed)) assert.equal(validateFederationEndpoint(endpoint).ok, ok, endpoint)
  delete process.env.FEDERATION_ENDPOINT_ALLOWLIST

  // A caller's own allowance, which only requests to this server's configured relay pass
  assert.equal(validateFederationEndpoint('http://127.0.0.1:4420', { allowPrivate: true }).ok, true)
  assert.equal(validateFederationEndpoint('http://user:pw@127.0.0.1:4420', { allowPrivate: true }).ok, false)
})

test('sameEndpoint compares the server address two endpoints name', () => {
  const same = [
    ['https://peer.example', 'https://PEER.example/'], ['https://peer.example:443/void', 'https://peer.example'],
    ['http://127.1:4420', 'http://127.0.0.1:4420/'], ['relay://void-1', ' relay://void-1 ']
  ]
  const different = [
    ['https://peer.example', 'http://peer.example'], ['https://peer.example', 'https://peer.example:4420'],
    ['relay://void-1', 'relay://void-2'], ['relay://void-1', 'https://void-1'], ['https://peer.example', undefined]
  ]
  for (const [a, b] of same) assert.equal(sameEndpoint(a, b), true, `${a} = ${b}`)
  for (const [a, b] of different) assert.equal(sameEndpoint(a, b), false, `${a} != ${b}`)
})

// --- At the point of use -----------------------------------------------------------------------------

test('an endpoint that is already stored is checked again on every request', async (t) => {
  const requests = fresh(t)
  const stored = [
    'http://127.0.0.1:4420', 'http://localhost:4420', 'http://[::1]:4420', 'http://[::ffff:127.0.0.1]:4420', 'http://192.168.1.20:4420',
    'http://169.254.169.254', 'http://2130706433:4420', 'http://0x7f.1', 'http://neo4j:7474', 'https://user:pw@peer.example', 'ftp://peer.example'
  ]
  const remote = remoteServer('void-stored01')
  const { serverId, publicKey } = remote.identity

  for (const endpoint of stored) {
    // As an older release, or a hand-edited peers.json, left it
    federation.peers.set(serverId, { serverId, publicKey, endpoint, trustLevel: 'trusted', healthScore: 1, failedChecks: 0 })

    const direct = await peerRequest(endpoint, '/api/federation/ping', { body: {} })
    assert.deepEqual([direct.ok, direct.status], [false, 0], endpoint)
    assert.match(direct.error, /^Request refused: /, endpoint)

    assert.match((await federation.verifyPeer(serverId)).error, /Request refused: /, endpoint)
    assert.match((await federation.sendSecureMessage(serverId, { type: 'capability_check' })).error, /^Request refused: /, endpoint)
    assert.match((await getMemorySyncService().deltaSync(serverId)).error, /^Request refused: /, endpoint)
    assert.equal(await getPeerService().pingPeer(endpoint), false, endpoint)
    await assert.rejects(dht.pingNode(endpoint), /Request refused: /, endpoint)
  }
  assert.deepEqual(requests, [])
})

// --- Who may say where a peer is -------------------------------------------------------------------

const HOME = 'https://victim.example'
const ELSEWHERE = 'https://elsewhere.example'

test('a known peer moves only for the owner or its own signature', async (t) => {
  fresh(t)
  // A second key for the same server ID: one whose hash begins as the first one's does, which the test stands in
  t.mock.method(federation, 'keyFits', () => true)
  const victim = remoteServer('void-victim01')
  const { serverId, publicKey } = victim.identity
  const other = impostorOf('void-victim01').identity.publicKey

  const reports = [
    // [who says the peer is at ELSEWHERE, the manifest, what addPeer is told, where the peer is afterwards]
    ['a bootstrap list entry without a key', { serverId }, {}, HOME],
    ['a list entry with the peer\'s (public) key', { serverId, publicKey }, {}, HOME],
    ['an entry that claims trust and an owner\'s say', { serverId, publicKey, trustLevel: 'trusted', byOwner: true, signedEndpoint: true }, {}, HOME],
    ['bootstrap configuration trust without the endpoint', { serverId, publicKey }, { trustLevel: 'trusted', isProtected: true, reached: true }, HOME],
    ['an announcement signed with another key', { serverId, publicKey: other }, { signedEndpoint: true }, HOME],
    ['an announcement signed with the key on record', { serverId, publicKey }, { signedEndpoint: true }, ELSEWHERE],
    ['the owner', { serverId, publicKey }, { byOwner: true }, ELSEWHERE],
    ['the owner, entering a new key too', { serverId, publicKey: other }, { byOwner: true, acceptKey: true }, ELSEWHERE]
  ]

  for (const [who, manifest, local, expected] of reports) {
    federation.peers.clear()
    known(victim, HOME, 'verified')
    federation.addPeer(manifest, `${ELSEWHERE}/path?x=1`, local)
    assert.equal(federation.getPeer(serverId).endpoint, expected, who)
    if (expected === HOME && manifest.publicKey !== other) assert.equal(federation.getPeer(serverId).publicKey, publicKey, who)
  }

  // A peer held without a key has no key on record to sign with, and whoever reports a key first
  // does not become that peer: the owner enters it
  federation.peers.clear()
  federation.addPeer({ serverId }, HOME)
  for (const local of [{}, { signedEndpoint: true }, { trustLevel: 'seen', reached: true }]) {
    federation.addPeer({ serverId, publicKey: other }, ELSEWHERE, local)
    federation.addPeer({ serverId, publicKey: other }, ELSEWHERE, local)
    assert.deepEqual([federation.getPeer(serverId).endpoint, federation.getPeer(serverId).publicKey], [HOME, undefined])
  }
  federation.addPeer({ serverId, publicKey }, HOME, { byOwner: true, acceptKey: true })
  assert.equal(federation.getPeer(serverId).publicKey, publicKey)

  // The relay never takes a direct address away, and another server's report never gives a relay-only peer one
  federation.peers.clear()
  known(victim, HOME)
  federation.addPeer({ serverId, publicKey }, `relay://${serverId}`, { trustLevel: 'seen', reached: true })
  assert.equal(federation.getPeer(serverId).endpoint, HOME)
  federation.peers.clear()
  federation.addPeer({ serverId, publicKey }, `relay://${serverId}`, { trustLevel: 'seen', reached: true })
  federation.addPeer({ serverId, publicKey }, ELSEWHERE)
  assert.equal(federation.getPeer(serverId).endpoint, `relay://${serverId}`)
  federation.addPeer({ serverId, publicKey }, ELSEWHERE, { byOwner: true })
  assert.equal(federation.getPeer(serverId).endpoint, ELSEWHERE)
})

test('an endpoint is stored as an origin or relay://<serverId>, and one that fails the check records nothing', (t) => {
  fresh(t)
  const stored = {
    ' https://New.Example:443/void/?x=1#y ': 'https://new.example',
    'http://new.example:4420/': 'http://new.example:4420',
    'relay://void-somebody-else': 'relay://void-new00001',
    'RELAY://x': 'relay://void-new00001'
  }
  for (const [endpoint, expected] of Object.entries(stored)) {
    federation.peers.clear()
    assert.equal(federation.addPeer({ serverId: 'void-new00001', publicKey: 'pk' }, endpoint).endpoint, expected, endpoint)
  }

  const refused = ['http://127.0.0.1:4420', 'http://[::1]', 'http://169.254.169.254', 'http://2130706433', 'http://localhost', 'https://user:pw@new.example', 'ftp://new.example', '', undefined, null]
  for (const local of [{}, { byOwner: true }, { signedEndpoint: true }, { trustLevel: 'trusted', isProtected: true, acceptKey: true, byOwner: true, reached: true }]) {
    federation.peers.clear()
    for (const endpoint of refused) {
      assert.equal(federation.addPeer({ serverId: 'void-new00001', publicKey: 'pk' }, endpoint, local), undefined, String(endpoint))
    }
    assert.equal(federation.peers.size, 0)

    // A known peer is left exactly as it was
    known(remoteServer('void-victim01'), HOME, 'trusted')
    const before = structuredClone(federation.getPeer(peerId('void-victim01')))
    for (const endpoint of refused) {
      assert.deepEqual(federation.addPeer({ serverId: peerId('void-victim01'), publicKey: before.publicKey, version: '9.9.9' }, endpoint, local), before, String(endpoint))
    }
    assert.deepEqual(federation.getPeer(peerId('void-victim01')), before)
  }

  // A report must name the peer
  for (const serverId of [undefined, null, '', 42, {}, ['void-x']]) assert.equal(federation.addPeer({ serverId, publicKey: 'pk' }, HOME), undefined)
  assert.equal(federation.peers.size, 1)
})

test('only the owner naming an endpoint replaces the peer recorded there', (t) => {
  fresh(t)
  const shared = 'https://shared.example'
  const cases = [
    // [who says void-newcomer is at the endpoint void-resident is recorded at, addPeer is told, is void-resident still a peer]
    ['a bootstrap list entry', {}, true],
    ['a relay join that names the endpoint', { trustLevel: 'seen', reached: true }, true],
    ['an announcement signed by the newcomer', { signedEndpoint: true }, true],
    ['a report that brings a key and trust', { trustLevel: 'trusted', isProtected: true, acceptKey: true }, true],
    ['the owner adding that endpoint', { byOwner: true }, false]
  ]
  for (const [who, local, stays] of cases) {
    for (const endpoint of [shared, 'https://SHARED.example:443/x']) {
      federation.peers.clear()
      known(remoteServer('void-resident'), shared, 'trusted')
      known(remoteServer('void-bystander'), 'https://bystander.example')
      const newcomer = remoteServer('void-newcomer').identity
      federation.addPeer({ serverId: peerId('void-newcomer'), publicKey: newcomer.publicKey }, endpoint, local)

      assert.equal(federation.getPeer(peerId('void-newcomer')).endpoint, shared, who)
      assert.equal(Boolean(federation.getPeer(peerId('void-resident'))), stays, who)
      assert.equal(federation.getPeer(peerId('void-resident'))?.trustLevel, stays ? 'trusted' : undefined, who)
      assert.ok(federation.getPeer(peerId('void-bystander')), who)
    }
  }
})

test('health and last seen change on what this server sees, not on what it is told', async (t) => {
  fresh(t)
  const call = await startApp(t)
  const victim = known(remoteServer('void-victim01'), HOME, 'verified')
  const { serverId, publicKey } = victim.identity
  federation.updatePeerHealth(serverId, false)
  federation.updatePeerHealth(serverId, false)
  federation.getPeer(serverId).lastSeen = '2026-01-01T00:00:00.000Z'
  const health = () => { const { healthScore, failedChecks, lastSeen } = federation.getPeer(serverId); return { healthScore, failedChecks, lastSeen } }
  const low = { healthScore: 0.8, failedChecks: 2, lastSeen: '2026-01-01T00:00:00.000Z' }
  assert.deepEqual(health(), low)

  // /ping answers anyone and takes nobody's word for who they are
  for (const body of [{ fromServerId: serverId }, { fromServerId: serverId, healthScore: 1 }, { serverId }, {}]) {
    for (let i = 0; i < 5; i++) {
      const pong = await call('/ping', body)
      assert.deepEqual([pong.status, pong.body.success, pong.body.serverId], [200, true, federation.identity.serverId])
    }
  }
  assert.deepEqual(health(), low)

  const told = {
    'a bootstrap list entry': [{ serverId, publicKey }, HOME, {}],
    'an entry that claims to be healthy': [{ serverId, publicKey, healthScore: 1, failedChecks: 0, lastSeen: new Date().toISOString() }, HOME, {}],
    'an announcement, signed or not': [{ serverId, publicKey }, ELSEWHERE, { signedEndpoint: true }],
    'the owner entering the peer by hand': [{ serverId, publicKey }, HOME, { byOwner: true, acceptKey: true }]
  }
  for (const [who, [manifest, endpoint, local]] of Object.entries(told)) {
    federation.addPeer(manifest, endpoint, local)
    assert.deepEqual(health(), low, who)
  }

  // Reached by this server itself, or seen on the relay it is connected to
  federation.addPeer({ serverId, publicKey }, `relay://${serverId}`, { trustLevel: 'seen', reached: true })
  assert.deepEqual([health().healthScore, health().failedChecks], [1, 0])
  assert.notEqual(health().lastSeen, low.lastSeen)
})

// --- Bootstrap discovery -----------------------------------------------------------------------------

test('a bootstrap node\'s peer list adds new peers and changes nothing about known ones', async (t) => {
  const victim = remoteServer('void-victim01')
  const keyless = peerId('void-keyless1')
  const list = [
    // Known peers, reported somewhere else: with no key, with the right key, with another key
    { serverId: victim.identity.serverId, endpoint: 'https://evil.example' },
    { serverId: victim.identity.serverId, publicKey: victim.identity.publicKey, endpoint: 'https://evil.example', trustLevel: 'trusted' },
    { serverId: victim.identity.serverId, publicKey: remoteServer('x').identity.publicKey, endpoint: 'https://evil.example' },
    { serverId: keyless, endpoint: 'https://evil.example' },
    { serverId: peerId('void-natpeer1'), publicKey: 'pk-nat', endpoint: 'https://evil.example' },
    // New peers: an address this server may contact is taken, any other makes the peer relay-only
    { serverId: 'void-public01', publicKey: 'pk-1', endpoint: 'https://Public01.example/void/' },
    { serverId: 'void-metadata', publicKey: 'pk-2', endpoint: 'http://169.254.169.254/latest/meta-data' },
    { serverId: 'void-loopback', publicKey: 'pk-3', endpoint: 'http://[::ffff:127.0.0.1]:4420' },
    { serverId: 'void-decimal1', publicKey: 'pk-4', endpoint: 'http://2130706433:4420' },
    { serverId: 'void-creds001', publicKey: 'pk-5', endpoint: 'https://user:pw@creds.example' },
    { serverId: 'void-noaddr01', publicKey: 'pk-6' },
    { serverId: 'void-relayed1', publicKey: 'pk-7', endpoint: 'relay://void-someone-else' },
    // Not peers at all
    null, 'void-string', { endpoint: 'https://nobody.example' }, { serverId: 42, endpoint: 'https://number.example' }, { serverId: federation.identity.serverId, endpoint: 'https://self.example' }
  ]
  const requests = fresh(t, (url) => (url.endsWith('/manifest')
    ? { success: true, manifest: { serverId: 'void-hub00001', publicKey: 'pk-hub' } }
    : { success: true, peers: list }))

  known(victim, HOME, 'trusted')
  federation.addPeer({ serverId: keyless }, 'https://keyless.example')
  federation.addPeer({ serverId: peerId('void-natpeer1'), publicKey: 'pk-nat' }, 'relay://void-natpeer1', { trustLevel: 'seen', reached: true })
  const before = structuredClone([victim.identity.serverId, keyless, peerId('void-natpeer1')].map(id => federation.getPeer(id)))

  await federation.bootstrapFromKnownNodes()

  assert.deepEqual(requests, [`${HUB}/api/federation/manifest`, `${HUB}/api/federation/peers`])
  const after = [victim.identity.serverId, keyless, peerId('void-natpeer1')].map(id => federation.getPeer(id))
  assert.deepEqual(after.map(p => [p.serverId, p.endpoint, p.publicKey, p.trustLevel, p.healthScore, p.lastSeen]), before.map(p => [p.serverId, p.endpoint, p.publicKey, p.trustLevel, p.healthScore, p.lastSeen]))

  const endpoints = Object.fromEntries(federation.getAllPeers().map(peer => [peer.serverId, peer.endpoint]))
  assert.deepEqual(endpoints, {
    [victim.identity.serverId]: HOME,
    [keyless]: 'https://keyless.example',
    [peerId('void-natpeer1')]: `relay://${peerId('void-natpeer1')}`,
    'void-hub00001': HUB,
    'void-public01': 'https://public01.example',
    'void-metadata': 'relay://void-metadata',
    'void-loopback': 'relay://void-loopback',
    'void-decimal1': 'relay://void-decimal1',
    'void-creds001': 'relay://void-creds001',
    'void-noaddr01': 'relay://void-noaddr01',
    'void-relayed1': 'relay://void-relayed1'
  })
  // Nothing in a list grants trust
  for (const peer of federation.getAllPeers()) {
    if (![victim.identity.serverId, 'void-hub00001', peerId('void-natpeer1')].includes(peer.serverId)) assert.equal(peer.trustLevel, 'unknown', peer.serverId)
  }
})

test('a configured bootstrap node vouches only for the server at its own endpoint', async (t) => {
  let manifest
  fresh(t, (url) => (url.endsWith('/manifest') ? { success: true, manifest } : { success: true, peers: [] }))
  const victim = known(remoteServer('void-victim01'), HOME)
  const relayOnly = remoteServer('void-natpeer1')
  federation.addPeer({ serverId: peerId('void-natpeer1'), publicKey: relayOnly.identity.publicKey }, 'relay://void-natpeer1', { trustLevel: 'seen', reached: true })

  // The node answers as a peer this server holds at another address: that peer gains nothing
  for (const impersonated of [victim, relayOnly]) {
    const before = structuredClone(federation.getPeer(impersonated.identity.serverId))
    manifest = { serverId: impersonated.identity.serverId, publicKey: impersonated.identity.publicKey }
    await federation.bootstrapFromKnownNodes()
    manifest = { serverId: impersonated.identity.serverId }
    await federation.bootstrapFromKnownNodes()
    const after = federation.getPeer(impersonated.identity.serverId)
    assert.deepEqual([after.endpoint, after.trustLevel, after.isProtected, after.lastSeen], [before.endpoint, before.trustLevel, false, before.lastSeen])
  }

  // Its own identity is recorded at the configured endpoint with the trust the configuration gives
  manifest = { serverId: 'void-hub00001', publicKey: 'pk-hub' }
  await federation.bootstrapFromKnownNodes()
  const hub = federation.getPeer('void-hub00001')
  assert.deepEqual([hub.endpoint, hub.trustLevel, hub.isProtected], [HUB, 'trusted', true])

  // Redeployed under a new identity: the configuration names the endpoint, so the old record goes
  manifest = { serverId: 'void-hub00002', publicKey: 'pk-hub2' }
  await federation.bootstrapFromKnownNodes()
  assert.equal(federation.getPeer('void-hub00001'), undefined)
  assert.deepEqual([federation.getPeer('void-hub00002').endpoint, federation.getPeer('void-hub00002').trustLevel], [HUB, 'trusted'])
  assert.ok(federation.getPeer(peerId('void-victim01')))
})

test('a discovery cycle keeps known health and saves once; a cycle that changes nothing writes nothing', async (t) => {
  const list = [
    { serverId: 'void-listed01', publicKey: 'pk-1', endpoint: 'https://listed01.example' },
    { serverId: 'void-listed02', publicKey: 'pk-2', endpoint: 'https://listed02.example' },
    { serverId: 'void-listed03', publicKey: 'pk-3' }
  ]
  let hubManifest = { serverId: 'void-hub00001', publicKey: 'pk-hub' }
  fresh(t, (url) => (url.endsWith('/manifest') ? { success: true, manifest: hubManifest } : { success: true, peers: list }))
  const saves = t.mock.method(federation, 'savePeers')
  const copies = t.mock.method(federation, 'mirrorPeer', async () => true)
  const updates = []
  const { setIO } = require('../../server/utils/broadcast')
  const emit = (event, data) => { if (event === 'federation:peer-update') updates.push([data.type, data.peer.serverId]) }
  setIO({ to: () => ({ emit }) })
  t.after(() => setIO(null))

  const first = await federation.bootstrapFromKnownNodes()
  assert.equal(first.discovered, 4)
  assert.equal(saves.mock.callCount(), 1)
  assert.equal(copies.mock.callCount(), 4)
  assert.deepEqual(updates.map(([type]) => type), ['added', 'added', 'added', 'added'])

  // This server's own checks lowered a listed peer's health; the next cycle lists it again
  federation.updatePeerHealth('void-listed01', false)
  const lowered = structuredClone(federation.getPeer('void-listed01'))
  federation.getPeer('void-hub00001').lastSeen = '2026-01-01T00:00:00.000Z'
  saves.mock.resetCalls()
  copies.mock.resetCalls()
  updates.length = 0

  const second = await federation.bootstrapFromKnownNodes()
  assert.equal(second.discovered, 0)
  assert.deepEqual(federation.getPeer('void-listed01'), lowered)
  // Only the hub, which this server just reached, changed (its last seen): one save, one copy
  assert.equal(saves.mock.callCount(), 1)
  assert.deepEqual(copies.mock.calls.map(c => c.arguments[0]), ['void-hub00001'])
  assert.deepEqual(updates, [['updated', 'void-hub00001']])

  // A list that brings nothing new, from a node whose manifest names nobody: no write at all
  hubManifest = {}
  saves.mock.resetCalls()
  copies.mock.resetCalls()
  await federation.bootstrapFromKnownNodes()
  assert.equal(saves.mock.callCount(), 0)
  assert.equal(copies.mock.callCount(), 0)
})

test('the owner adding a peer by URL stores its origin, moves a known peer and refuses a private address', async (t) => {
  const victim = remoteServer('void-victim01')
  const requests = fresh(t, () => ({ success: true, manifest: { serverId: victim.identity.serverId, publicKey: victim.identity.publicKey } }))
  const call = await startApp(t)
  known(victim, HOME, 'trusted')
  known(remoteServer('void-resident'), 'https://moved.example')

  const added = await call('/peers', { endpoint: ' https://Moved.Example/void/?x=1 ' })
  assert.equal(added.status, 200)
  assert.equal(added.body.peer.endpoint, 'https://moved.example')
  assert.deepEqual(requests, ['https://moved.example/api/federation/manifest'])
  assert.deepEqual([federation.getPeer(peerId('void-victim01')).endpoint, federation.getPeer(peerId('void-victim01')).trustLevel], ['https://moved.example', 'trusted'])
  assert.equal(federation.getPeer(peerId('void-resident')), undefined)

  const entered = await call('/peers/neo4j', { serverId: 'void-manual01', publicKey: 'pk-manual', endpoint: 'https://Manual.example:443/x' })
  assert.deepEqual([entered.status, entered.body.peer.endpoint], [200, 'https://manual.example'])

  const refused = {
    'http://127.0.0.1:4420': 'endpoint not allowed',
    'http://[::1]:4420': 'endpoint not allowed',
    'http://0x7f.1:4420': 'endpoint not allowed',
    'http://nas.lan': 'endpoint not allowed',
    'https://user:pw@peer.example': 'endpoint must not contain credentials',
    'ftp://peer.example': 'unsupported endpoint protocol'
  }
  for (const [endpoint, error] of Object.entries(refused)) {
    for (const [route, body] of [['/peers', { endpoint }], ['/peers/neo4j', { serverId: 'void-refused1', publicKey: 'pk', endpoint }], ['/dht/bootstrap-nodes', { endpoint }]]) {
      const answer = await call(route, body)
      assert.deepEqual([answer.status, answer.body.error], [400, error], `${route} ${endpoint}`)
    }
  }
  assert.equal(federation.getPeer('void-refused1'), undefined)
  assert.equal(requests.length, 1)

  // An owner who set FEDERATION_ALLOW_PRIVATE_ENDPOINTS adds a LAN peer
  process.env.FEDERATION_ALLOW_PRIVATE_ENDPOINTS = 'true'
  const lan = await call('/peers/neo4j', { serverId: 'void-lanpeer1', publicKey: 'pk-lan', endpoint: 'http://192.168.1.20:4420/' })
  assert.deepEqual([lan.status, lan.body.peer.endpoint], [200, 'http://192.168.1.20:4420'])
})

// --- The DHT routing table -----------------------------------------------------------------------

test('a find-node answer adds nodes that pass the checks and never changes or removes a known node', async (t) => {
  // More known nodes than one lookup round asks, so some are first heard of again in an answer
  const residents = Array.from({ length: 5 }, (_, i) => remoteServer(`void-resident${i}`))
  const home = (i) => `https://resident${i}.example`
  const fine = remoteServer('void-fine0001')
  const sharing = remoteServer('void-sharing1')
  const others = Object.fromEntries(['lan', 'mapped', 'local', 'creds', 'scheme', 'wrongid', 'nokey', 'shortid'].map(name => [name, remoteServer(`void-${name}`)]))
  const answers = [
    // Every known node at another endpoint, and a node that claims a known node's endpoint
    ...residents.map(resident => describe(resident, 'https://evil.example')),
    describe(sharing, home(0)),
    describe(fine, 'https://Fine.example/void/'),
    describe(others.lan, 'http://192.168.1.20:4420'),
    describe(others.mapped, 'http://[::ffff:127.0.0.1]:4420'),
    describe(others.local, 'http://localhost:4420'),
    describe(others.creds, 'https://user:pw@creds.example'),
    describe(others.scheme, 'ftp://scheme.example'),
    { ...describe(others.wrongid, 'https://wrongid.example'), nodeId: generateNodeId('some other key') },
    { ...describe(others.nokey, 'https://nokey.example'), publicKey: undefined },
    { ...describe(others.shortid, 'https://shortid.example'), nodeId: 'abc123' },
    { nodeId: dht.nodeId, endpoint: 'https://self.example', publicKey: federation.identity.publicKey },
    null, 'node', {}, { nodeId: { $gt: '' }, endpoint: ['https://x.example'], publicKey: {} }
  ]
  assert.ok(answers.length <= K)
  const requests = fresh(t, (url) => ({ success: true, nodes: url.startsWith('https://resident') ? answers : [] }))
  residents.forEach((resident, i) => assert.ok(dht.learnNode(announcement(resident, home(i)), { signed: true })))

  await dht.findNode(dht.nodeId)

  assert.deepEqual(Object.fromEntries(dht.getNodes().map(node => [node.serverId, node.endpoint])), {
    ...Object.fromEntries(residents.map((resident, i) => [resident.identity.serverId, home(i)])),
    [peerId('void-sharing1')]: home(0),
    [peerId('void-fine0001')]: 'https://fine.example'
  })
  // A node is asked where this server has it: nothing went to a reported or private address
  const mayBeAsked = [...residents.map((_, i) => home(i)), 'https://fine.example'].map(origin => `${origin}/api/federation/dht/find-node`)
  assert.deepEqual(requests.filter(url => !mayBeAsked.includes(url)), [])
  assert.ok(requests.length > 3, 'the lookup went on to nodes it heard of in an answer')
  assert.equal(federation.peers.size, 0)
})

test('one answer adds at most a bucket of nodes', async (t) => {
  const flood = Array.from({ length: K * 3 }, (_, i) => describe(remoteServer(`void-flood${i}`), `https://flood${i}.example`))
  fresh(t, (url) => ({ success: true, nodes: url.startsWith('https://resident.example/') ? flood : [] }))
  dht.learnNode(describe(remoteServer('void-resident'), 'https://resident.example'))

  await dht.findNode(dht.nodeId)
  assert.ok(dht.getNodes().length <= K + 1, `${dht.getNodes().length} nodes`)
})

test('a requester and an unsigned announcement add themselves once and change no known node', async (t) => {
  fresh(t, () => ({ success: true }))
  const call = await startApp(t)
  const resident = remoteServer('void-resident')
  known(resident, 'https://resident.example', 'trusted')
  assert.ok(dht.learnNode(announcement(resident, 'https://resident.example'), { signed: true }))
  const residentIs = (endpoint, message) => {
    assert.equal(nodeOf(resident).endpoint, endpoint, message)
    assert.equal(federation.getPeer(peerId('void-resident')).endpoint, endpoint, message)
    assert.equal(federation.getPeer(peerId('void-resident')).trustLevel, 'trusted', message)
  }
  const targetId = dht.nodeId

  // find-node: the requester names itself, unsigned
  const asRequester = ({ nodeId, endpoint, publicKey, serverId }) => ({ targetId, fromNodeId: nodeId, fromEndpoint: endpoint, fromPublicKey: publicKey, fromServerId: serverId })
  const newcomer = remoteServer('void-newcomer')
  const squatter = remoteServer('void-squatter')
  assert.equal((await call('/dht/find-node', asRequester(describe(resident, 'https://evil.example')))).status, 200)
  residentIs('https://resident.example', 'a requester naming the known node')
  assert.equal((await call('/dht/find-node', asRequester(describe(squatter, 'https://resident.example')))).status, 200)
  residentIs('https://resident.example', 'a requester claiming the known node\'s endpoint')
  assert.equal(nodeOf(squatter).endpoint, 'https://resident.example')
  assert.equal((await call('/dht/find-node', asRequester(describe(newcomer, 'https://newcomer.example/x')))).status, 200)
  assert.equal(nodeOf(newcomer).endpoint, 'https://newcomer.example')
  assert.equal((await call('/dht/find-node', asRequester(describe(newcomer, 'https://moved.example')))).status, 200)
  assert.equal(nodeOf(newcomer).endpoint, 'https://newcomer.example', 'an unsigned requester does not move itself either')
  // Without the key its ID is the hash of, a requester is not added
  const keyless = remoteServer('void-keyless1')
  assert.equal((await call('/dht/find-node', { ...asRequester(describe(keyless, 'https://keyless.example')), fromPublicKey: undefined })).status, 200)
  assert.equal(nodeOf(keyless), undefined)
  for (const endpoint of ['http://127.0.0.1:4420', 'http://[fd00::1]', 'http://017700000001', 'https://user:pw@x.example']) {
    assert.equal((await call('/dht/find-node', asRequester(describe(remoteServer('void-lanhost01'), endpoint)))).status, 400, endpoint)
  }
  // A find-node request adds routing entries, never peers
  assert.deepEqual(federation.getAllPeers().map(peer => peer.serverId), [peerId('void-resident')])

  // Announcements must be signed unless the owner switched that off; unsigned ones then add, and only add
  const unsigned = ({ signature, ...rest }) => rest
  for (const route of ['/dht/announce', '/dht/peer-push']) {
    assert.equal((await call(route, unsigned(announcement(resident, 'https://evil.example')))).status, 400, route)
  }
  process.env.DHT_REQUIRE_SIGNED_ANNOUNCEMENTS = 'false'
  for (const route of ['/dht/announce', '/dht/peer-push']) {
    assert.deepEqual((await call(route, unsigned(announcement(resident, 'https://evil.example')))).body.added, false, route)
    residentIs('https://resident.example', `an unsigned ${route}`)

    const legacy = remoteServer(`void-legacy${route.length}`)
    assert.equal((await call(route, unsigned(announcement(legacy, 'https://legacy.example')))).body.added, true, route)
    assert.equal((await call(route, unsigned(announcement(legacy, 'https://evil.example')))).body.added, false, route)
    assert.equal(nodeOf(legacy).endpoint, 'https://legacy.example', route)
    assert.equal(federation.getPeer(legacy.identity.serverId).endpoint, 'https://legacy.example', route)
    // An unsigned claim to the known peer's server ID, under another key
    const impostor = impostorOf('void-resident')
    await call(route, unsigned(announcement(impostor, 'https://evil.example')))
    residentIs('https://resident.example', `an unsigned ${route} under the peer's server ID`)
  }
})

test('a signed announcement moves the node and the peer whose key signed it, and nobody else', async (t) => {
  fresh(t, () => ({ success: true }))
  const call = await startApp(t)
  const resident = remoteServer('void-resident')
  const bystander = remoteServer('void-bystander')
  known(resident, 'https://resident.example', 'trusted')
  known(bystander, 'https://bystander.example', 'verified')
  for (const [name, remote] of Object.entries({ resident, bystander })) dht.learnNode(announcement(remote, `https://${name}.example`), { signed: true })

  for (const route of ['/dht/announce', '/dht/peer-push']) {
    const home = `https://${route.length}.resident.example`
    const moved = await call(route, announcement(resident, `${home}/void/`))
    assert.deepEqual([moved.status, moved.body.added], [200, true], route)
    assert.equal(nodeOf(resident).endpoint, home, route)
    assert.deepEqual([federation.getPeer(peerId('void-resident')).endpoint, federation.getPeer(peerId('void-resident')).trustLevel], [home, 'trusted'], route)

    // Signed by someone else: over the resident's description, or over its own key under the resident's server ID
    const impostor = impostorOf('void-resident')
    const forged = await call(route, announcement(resident, 'https://evil.example', impostor))
    assert.deepEqual([forged.status, forged.body.error], [400, 'Invalid signature'], route)
    const renamed = await call(route, announcement(impostor, 'https://evil.example'))
    assert.equal(renamed.status, 200, route)
    assert.equal(nodeOf(resident).endpoint, home, route)
    assert.deepEqual([federation.getPeer(peerId('void-resident')).endpoint, federation.getPeer(peerId('void-resident')).publicKey], [home, resident.identity.publicKey], route)

    // A signed endpoint that was changed on the way, or that is private
    const tampered = await call(route, { ...announcement(resident, 'https://resident.example'), endpoint: 'https://evil.example' })
    assert.deepEqual([tampered.status, tampered.body.error], [400, 'Invalid signature'], route)
    for (const endpoint of ['http://127.0.0.1:4420', 'http://[::1]:4420', 'http://10.0.0.1', 'http://2130706433', 'http://localhost:4420']) {
      const refused = await call(route, announcement(resident, endpoint))
      assert.deepEqual([refused.status, refused.body.error], [400, 'endpoint not allowed'], `${route} ${endpoint}`)
    }
    assert.equal(nodeOf(resident).endpoint, home, route)

    // A node that signs for an endpoint another peer is recorded at takes nobody's place
    const sharing = remoteServer(`void-sharing${route.length}`)
    assert.equal((await call(route, announcement(sharing, 'https://bystander.example'))).body.added, true, route)
    assert.equal(nodeOf(bystander).endpoint, 'https://bystander.example', route)
    assert.deepEqual([federation.getPeer(peerId('void-bystander')).endpoint, federation.getPeer(peerId('void-bystander')).trustLevel], ['https://bystander.example', 'verified'], route)
    assert.equal(federation.getPeer(sharing.identity.serverId).endpoint, 'https://bystander.example', route)
  }
})

test('connecting by node ID and DHT bootstrap leave a known peer where it is', async (t) => {
  const resident = remoteServer('void-resident')
  let pong = { success: true, serverId: peerId('void-resident') }
  fresh(t, (url) => (url.endsWith('/ping') ? pong : { success: true, nodes: [] }))
  known(resident, 'https://resident.example', 'trusted')
  // The routing table has the node at an endpoint nobody signed for
  dht.learnNode(describe(resident, 'https://unsigned.example'))

  const connected = await dht.connectByNodeId(generateNodeId(resident.identity.publicKey))
  assert.deepEqual([connected.success, connected.peer.serverId, connected.peer.endpoint], [true, peerId('void-resident'), 'https://resident.example'])
  assert.equal(federation.getPeer(peerId('void-resident')).endpoint, 'https://resident.example')

  // A new peer found the same way takes the DHT's address for it
  const found = remoteServer('void-found001')
  dht.learnNode(describe(found, 'https://found.example'))
  pong = { success: true, serverId: peerId('void-found001') }
  assert.equal((await dht.connectByNodeId(generateNodeId(found.identity.publicKey))).peer.endpoint, 'https://found.example')
  assert.equal(federation.getPeer(peerId('void-found001')).publicKey, found.identity.publicKey)

  // A configured bootstrap node that answers with the resident's key and server ID
  dht.bootstrapNodes = [{ endpoint: 'https://boot.example', name: 'Boot', trusted: true, protected: true }]
  pong = { success: true, serverId: peerId('void-resident'), publicKey: resident.identity.publicKey }
  assert.deepEqual(await dht.bootstrap(), { success: true, contacted: 1, added: 0 })
  assert.equal(nodeOf(resident).endpoint, 'https://unsigned.example')
  assert.deepEqual([federation.getPeer(peerId('void-resident')).endpoint, federation.getPeer(peerId('void-resident')).isProtected], ['https://resident.example', false])

  // One that answers without a key is contacted and not added; one with its own identity is
  pong = { success: true, serverId: peerId('void-boot0001') }
  assert.deepEqual(await dht.bootstrap(), { success: true, contacted: 1, added: 0 })
  const boot = remoteServer('void-boot0001')
  pong = { success: true, serverId: peerId('void-boot0001'), publicKey: boot.identity.publicKey }
  assert.deepEqual(await dht.bootstrap(), { success: true, contacted: 1, added: 1 })
  assert.equal(nodeOf(boot).endpoint, 'https://boot.example')
  const peer = federation.getPeer(peerId('void-boot0001'))
  assert.deepEqual([peer.endpoint, peer.trustLevel, peer.isProtected], ['https://boot.example', 'trusted', true])
})
