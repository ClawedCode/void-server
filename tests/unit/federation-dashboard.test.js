// The Federation Overview snapshot: peers with how they are reached, their health and their last syncs,
// the health metrics over them, the sync status and the relay wallet's token standing. Every service is a
// stub: no peer, relay, RPC node or database is contacted. The route test boots the federation router on
// a throwaway data dir and checks the snapshot is the owner's only.
const { tmpDir } = require('./helpers/tmp-dir')
process.env.NEO4J_URI = 'bolt://127.0.0.1:9'
process.env.RELAY_URL = 'http://127.0.0.1:9'
process.env.FEDERATION_RATE_LIMIT_MAX = '1000'
process.env.VOID_DATA_DIR = tmpDir('fed-dashboard-')

const test = require('node:test')
const assert = require('node:assert/strict')
const { createFederationDashboard, summarizePeers, tierStanding, healthBand } = require('../../server/services/federation/federation-dashboard')

const NOW = Date.parse('2026-12-13T12:00:00.000Z')
const hoursAgo = (h) => new Date(NOW - h * 3600_000).toISOString()
const TIERS = { INITIATE: 0, SEEKER: 100000, DISCIPLE: 500000, ACOLYTE: 1000000 }
const GATES = { 'federation:read_memories': 'DISCIPLE', 'federation:write_memories': 'ACOLYTE' }

const PEERS = [
  { serverId: 'void-trusted1', trustLevel: 'trusted', endpoint: 'https://a.example', healthScore: 1, lastSeen: hoursAgo(1), lastResponseTime: 120, customName: 'Alpha' },
  { serverId: 'void-verified', trustLevel: 'verified', endpoint: 'https://b.example', healthScore: 0.4, lastSeen: hoursAgo(30), lastResponseTime: 300 },
  { serverId: 'void-seenrel1', trustLevel: 'seen', endpoint: 'relay://void-seenrel1', healthScore: 0.1, failedChecks: 9, lastSeen: hoursAgo(2), reverify: { at: 'x' } },
  { serverId: 'void-unknown1', trustLevel: 'unknown', endpoint: 'https://d.example' },
  { serverId: 'void-blocked1', trustLevel: 'blocked', endpoint: 'https://e.example', healthScore: 1 }
]

test('health bands split at the thresholds the status routes use', () => {
  assert.equal(healthBand(1), 'healthy')
  assert.equal(healthBand(0.51), 'healthy')
  assert.equal(healthBand(0.5), 'degraded')
  assert.equal(healthBand(0.21), 'degraded')
  assert.equal(healthBand(0.2), 'failing')
  assert.equal(healthBand(0), 'failing')
  assert.equal(healthBand(undefined), 'healthy') // a new peer starts at 1.0
})

test('peers: reach, presence, health, staleness and attention; blocked peers counted, not listed', () => {
  const { peers, health } = summarizePeers(PEERS, {
    relayOnline: new Set(['void-trusted1', 'void-seenrel1', 'void-stranger']),
    memorySync: new Map([['void-trusted1', { lastSync: hoursAgo(3), imported: 4 }]]),
    mirror: new Map([['void-verified', { lastRun: hoursAgo(5), result: 'error', stored: 0, error: 'HTTP 500' }]]),
    now: NOW
  })

  assert.deepEqual(peers.map((p) => p.serverId), ['void-trusted1', 'void-verified', 'void-seenrel1', 'void-unknown1'])
  const [alpha, verified, relayOnly, unknown] = peers
  assert.equal(alpha.name, 'Alpha')
  assert.equal(alpha.reach, 'direct')
  assert.equal(alpha.online, true)
  assert.deepEqual(alpha.sync.memories, { lastSync: hoursAgo(3), imported: 4 })
  assert.equal(alpha.sync.audio, null)
  assert.deepEqual(alpha.attention, [])
  assert.equal(verified.online, false)
  assert.equal(verified.stale, true) // not seen for 30 hours
  assert.deepEqual(verified.attention, ['mirror-failed'])
  assert.equal(relayOnly.reach, 'relay')
  assert.deepEqual(relayOnly.attention, ['reverify', 'failing'])
  assert.equal(unknown.healthScore, 1)
  assert.equal(unknown.stale, true) // never seen

  assert.deepEqual(health.byTrust, { trusted: 1, verified: 1, seen: 1, unknown: 1, blocked: 1 })
  assert.deepEqual(health.bands, { healthy: 2, degraded: 1, failing: 1 })
  assert.equal(health.total, 4)
  assert.equal(health.blocked, 1)
  assert.equal(health.online, 2) // a server on the relay that is not a known peer does not count
  assert.equal(health.direct, 3)
  assert.equal(health.stale, 2)
  assert.equal(health.attention, 2)
  assert.equal(health.averageHealth, 0.63)
  assert.equal(health.medianResponseMs, 210)
  assert.equal(health.lastSeen, hoursAgo(1))
})

test('without a relay, presence is unknown rather than offline', () => {
  const { peers, health } = summarizePeers(PEERS.slice(0, 1), { relayOnline: null, now: NOW })
  assert.equal(peers[0].online, null)
  assert.equal(health.online, null)
  assert.deepEqual(summarizePeers([], { now: NOW }).health.averageHealth, null)
})

test('tier standing: the tier reached, how far the next one is and which gates are open', () => {
  assert.deepEqual(tierStanding(750000, { tiers: TIERS, gates: GATES }), {
    tier: 'DISCIPLE',
    nextTier: { name: 'ACOLYTE', threshold: 1000000, remaining: 250000 },
    gates: [
      { feature: 'federation:read_memories', tier: 'DISCIPLE', open: true },
      { feature: 'federation:write_memories', tier: 'ACOLYTE', open: false }
    ]
  })
  assert.equal(tierStanding(0, { tiers: TIERS, gates: GATES }).tier, 'INITIATE')
  const top = tierStanding(5_000_000, { tiers: TIERS, gates: GATES })
  assert.equal(top.tier, 'ACOLYTE')
  assert.equal(top.nextTier, null)
  assert.ok(top.gates.every((g) => g.open))
})

// The token gate's read over a function that answers a balance: fresh, read at NOW
const reader = (fn) => (publicKey) => Promise.resolve(fn(publicKey)).then((balance) => ({ balance, at: new Date(NOW).toISOString(), stale: false }))

// A dashboard over stubs; `over` replaces any of them
const stubs = (over = {}) => ({
  federation: {
    identity: { serverId: 'void-self0001', customName: 'Home' },
    getVersion: () => '1.2.3',
    dht: null,
    getRelayStatus: () => ({ mode: 'relay', relayEnabled: true, connected: true, authenticated: true, relayUrl: 'https://relay.example', sessionExpiresAt: 99, peers: [{ serverId: 'void-trusted1' }] }),
    listPeers: ({ includeBlocked }) => (includeBlocked ? PEERS : PEERS.filter((p) => p.trustLevel !== 'blocked'))
  },
  relayWallet: () => ({ publicKey: 'Wa11et111', label: 'Treasury' }),
  memorySync: {
    isAvailable: async () => true,
    getStats: async () => ({ totalFederated: 7, syncStates: [{ peerId: 'void-trusted1', lastSync: hoursAgo(3), memoriesImported: { low: 7, high: 0 }, updatedAt: { year: 2026 } }] })
  },
  audioSync: { getStats: async () => ({ totalFederated: 2, syncStates: { 'void-verified': { lastSync: hoursAgo(6), tracksImported: 2 } } }) },
  recordMirror: {
    status: async () => ({
      settings: { mode: 'trusted', maxBytes: 1000 },
      usage: { count: 3, bytes: 600 },
      pendingApply: 1,
      peers: [{ serverId: 'void-trusted1', lastRun: hoursAgo(4), result: 'ok', stored: 3, error: null }]
    })
  },
  mirrorJob: () => ({ enabled: true, suspended: null, lastRun: hoursAgo(4), nextRun: hoursAgo(-2) }),
  inbox: { list: async () => ({ count: 3, cap: 200, items: [{ kind: 'federation' }, { kind: 'record' }, { kind: 'model' }] }) },
  tokenGate: {
    getConfig: () => ({ token: { symbol: 'CLAWED' }, tiers: TIERS, features: GATES }),
    LAST_KNOWN_TTL_MS: 3600_000,
    readClawedBalance: reader(async () => 600000)
  },
  now: () => NOW,
  ...over
})

test('the snapshot puts every part together from the services that hold it', async () => {
  const snap = await createFederationDashboard(stubs()).snapshot()

  assert.equal(snap.generatedAt, new Date(NOW).toISOString())
  assert.deepEqual({ ...snap.self, uptimeSeconds: 0 }, { serverId: 'void-self0001', name: 'Home', version: '1.2.3', mode: 'relay', uptimeSeconds: 0 })
  assert.deepEqual(snap.relay, { enabled: true, connected: true, authenticated: true, url: 'https://relay.example', sessionExpiresAt: 99, online: 1 })
  assert.equal(snap.dht, null)
  assert.equal(snap.peers.length, 4)
  assert.deepEqual(snap.peers[0].sync, {
    memories: { lastSync: hoursAgo(3), imported: 7 },
    audio: null,
    records: { lastRun: hoursAgo(4), result: 'ok', stored: 3, error: null }
  })
  assert.deepEqual(snap.peers[1].sync.audio, { lastSync: hoursAgo(6), imported: 2 })

  assert.deepEqual(snap.sync.memories, { available: true, federated: 7, peersSynced: 1, lastSync: hoursAgo(3) })
  assert.deepEqual(snap.sync.audio, { available: true, federated: 2, peersSynced: 1, lastSync: hoursAgo(6) })
  assert.deepEqual(snap.sync.records, {
    available: true, mode: 'trusted', usedBytes: 600, mirrored: 3, maxBytes: 1000, pendingApply: 1, peers: 1,
    runs: { ok: 1, failed: 0, skipped: 0 }, lastRun: hoursAgo(4), nextRun: hoursAgo(-2), scheduled: true
  })
  assert.deepEqual(snap.sync.inbox, { available: true, fromPeers: 2, total: 3, cap: 200 })

  assert.equal(snap.token.available, true)
  assert.deepEqual(snap.token.wallet, { publicKey: 'Wa11et111', label: 'Treasury' })
  assert.equal(snap.token.balance, 600000)
  assert.equal(snap.token.tier, 'DISCIPLE')
  assert.equal(snap.token.nextTier.remaining, 400000)
})

test('a part that cannot be read is marked unavailable and the rest still answers', async () => {
  const boom = async () => { throw new Error('secret https://rpc.example/?api-key=XYZ') }
  const snap = await createFederationDashboard(stubs({
    memorySync: { isAvailable: async () => true, getStats: boom },
    audioSync: { getStats: boom },
    recordMirror: { status: boom },
    inbox: { list: boom },
    tokenGate: { ...stubs().tokenGate, readClawedBalance: boom }
  })).snapshot()

  assert.deepEqual(snap.sync.memories, { available: false, reason: 'read-failed' })
  assert.deepEqual(snap.sync.audio, { available: false, reason: 'read-failed' })
  assert.deepEqual(snap.sync.records, { available: false, reason: 'read-failed' })
  assert.deepEqual(snap.sync.inbox, { available: false, reason: 'read-failed' })
  assert.equal(snap.token.available, false)
  assert.equal(snap.token.reason, 'lookup-failed')
  assert.equal(snap.token.balance, null)
  assert.equal(snap.peers.length, 4)
  assert.doesNotMatch(JSON.stringify(snap), /secret|api-key|XYZ/)

  const neo4jDown = await createFederationDashboard(stubs({ memorySync: { isAvailable: async () => false, getStats: async () => ({}) } })).snapshot()
  assert.deepEqual(neo4jDown.sync.memories, { available: false, reason: 'neo4j-unavailable' })
})

test('a balance lookup that hangs gives up instead of holding the snapshot', async () => {
  const snap = await createFederationDashboard(stubs({
    tokenGate: { ...stubs().tokenGate, readClawedBalance: reader(() => new Promise(() => {})) },
    timeoutMs: 20
  })).snapshot()
  assert.equal(snap.token.reason, 'lookup-failed')
  assert.equal(snap.token.available, false)
  // Unknown, not the lowest tier: nothing says the gates are closed
  assert.equal(snap.token.tier, null)
  assert.equal(snap.token.nextTier, null)
  assert.ok(snap.token.gates.length > 0 && snap.token.gates.every((gate) => gate.open === null))
})

test('a slow balance serves the last one read, marked stale, and never a lower tier', async () => {
  let answer = async () => 600000
  const dashboard = createFederationDashboard(stubs({
    tokenGate: { ...stubs().tokenGate, readClawedBalance: reader((...args) => answer(...args)) },
    timeoutMs: 20
  }))
  const first = await dashboard.snapshot()
  assert.equal(first.token.stale, false)
  assert.equal(first.token.checkedAt, new Date(NOW).toISOString())

  answer = () => new Promise(() => {}) // the RPC stalls
  const slow = await dashboard.snapshot()
  assert.equal(slow.token.available, true)
  assert.equal(slow.token.stale, true)
  assert.equal(slow.token.balance, 600000)
  assert.equal(slow.token.tier, 'DISCIPLE')
  assert.equal(slow.token.reason, null)

  answer = async () => { throw new Error('rpc down') }
  assert.equal((await dashboard.snapshot()).token.tier, 'DISCIPLE')
})

test('a stale balance from the token gate (the RPC failed) is shown as stale, with when it was read', async () => {
  const snap = await createFederationDashboard(stubs({
    tokenGate: { ...stubs().tokenGate, readClawedBalance: async () => ({ balance: 600000, at: hoursAgo(2), stale: true }) }
  })).snapshot()
  assert.equal(snap.token.available, true)
  assert.equal(snap.token.stale, true)
  assert.equal(snap.token.checkedAt, hoursAgo(2))
  assert.equal(snap.token.tier, 'DISCIPLE')
})

test('the dashboard\'s own last balance stands in for an hour at most', async () => {
  let clock = NOW
  let answer = async () => 600000
  const dashboard = createFederationDashboard(stubs({
    tokenGate: { ...stubs().tokenGate, readClawedBalance: (pk) => Promise.resolve(answer(pk)).then((balance) => ({ balance, at: new Date(clock).toISOString(), stale: false })) },
    now: () => clock,
    timeoutMs: 20
  }))
  await dashboard.snapshot()
  answer = () => new Promise(() => {})
  clock += 59 * 60_000
  assert.equal((await dashboard.snapshot()).token.stale, true)
  clock += 2 * 60_000
  const expired = await dashboard.snapshot()
  assert.equal(expired.token.available, false)
  assert.equal(expired.token.reason, 'lookup-failed')
  assert.equal(expired.token.tier, null)
})

test('a lookup that answers after the snapshot stopped waiting fills the cache for the next one', async () => {
  let release
  const late = new Promise((resolve) => { release = resolve })
  let calls = 0
  const dashboard = createFederationDashboard(stubs({
    tokenGate: { ...stubs().tokenGate, readClawedBalance: reader(() => (++calls === 1 ? late : new Promise(() => {}))) },
    timeoutMs: 20
  }))
  assert.equal((await dashboard.snapshot()).token.available, false)
  release(2_000_000)
  await late
  const next = await dashboard.snapshot()
  assert.equal(next.token.stale, true)
  assert.equal(next.token.balance, 2_000_000)
})

test('every section has its own time limit: one that stalls is unavailable, the snapshot still answers', async () => {
  const stall = () => new Promise(() => {})
  const started = Date.now()
  const snap = await createFederationDashboard(stubs({
    memorySync: { isAvailable: async () => true, getStats: stall },
    audioSync: { getStats: stall },
    recordMirror: { status: stall },
    inbox: { list: stall },
    timeoutMs: 30
  })).snapshot()
  assert.ok(Date.now() - started < 1000)
  for (const kind of ['memories', 'audio', 'records', 'inbox']) assert.equal(snap.sync[kind].available, false, kind)
  assert.equal(snap.token.available, true)
  assert.equal(snap.peers.length, 4)
})

test('the memory counts (a full count over the graph) are read once and kept briefly', async () => {
  let reads = 0
  const dashboard = createFederationDashboard(stubs({
    memorySync: { isAvailable: async () => true, getStats: async () => { reads++; return { totalFederated: reads, syncStates: [] } } }
  }))
  await dashboard.snapshot()
  const second = await dashboard.snapshot()
  assert.equal(reads, 1)
  assert.equal(second.sync.memories.federated, 1)
})

test('what a peer advertises is kept only as short text', async () => {
  const odd = [
    { serverId: 'void-objname', trustLevel: 'seen', endpoint: 'https://o.example', customName: { evil: true }, version: ['1'] },
    { serverId: 'void-longnam', trustLevel: 'seen', endpoint: 'https://l.example', customName: 'x'.repeat(500), version: '  ' }
  ]
  const { peers } = summarizePeers(odd, { now: NOW })
  assert.equal(peers[0].name, null)
  assert.equal(peers[0].version, null)
  assert.equal(peers[1].name.length, 64)
  assert.equal(peers[1].version, null)
})

test('no wallet: no lookup, and the standing is the lowest tier', async () => {
  let lookups = 0
  const snap = await createFederationDashboard(stubs({
    relayWallet: () => null,
    tokenGate: { ...stubs().tokenGate, readClawedBalance: reader(async () => { lookups++; return 1 }) }
  })).snapshot()
  assert.equal(lookups, 0)
  assert.equal(snap.token.wallet, null)
  assert.equal(snap.token.reason, 'no-wallet')
  assert.equal(snap.token.tier, 'INITIATE')
})

test('a wallet list that cannot be read is a failed lookup, not a missing wallet', async () => {
  const snap = await createFederationDashboard(stubs({ relayWallet: () => { throw new Error('bad settings file') } })).snapshot()
  assert.equal(snap.token.reason, 'lookup-failed')
  assert.equal(snap.token.wallet, null)
})

test('DHT mode: no relay, the routing table instead, presence unknown; the relay wallet still counts', async () => {
  const snap = await createFederationDashboard(stubs({
    federation: {
      ...stubs().federation,
      getRelayStatus: () => ({ mode: 'dht', relayEnabled: false }),
      dht: { getStatus: () => ({ nodeId: 'n', nodeCount: 5, bootstrapNodes: 2, isBootstrapped: true, bucketStats: [] }) }
    }
  })).snapshot()
  assert.equal(snap.self.mode, 'dht')
  assert.deepEqual(snap.relay, { enabled: false })
  assert.deepEqual(snap.dht, { nodeCount: 5, bootstrapNodes: 2, isBootstrapped: true })
  assert.equal(snap.health.online, null)
  assert.equal(snap.token.tier, 'DISCIPLE')
})

test('federation not started: offline, not DHT', async () => {
  const snap = await createFederationDashboard(stubs({
    federation: { ...stubs().federation, getRelayStatus: () => ({ mode: 'dht', relayEnabled: false }) }
  })).snapshot()
  assert.equal(snap.self.mode, 'offline')
  assert.deepEqual(snap.relay, { enabled: false })
  assert.equal(snap.dht, null)
})

test('GET /dashboard is the owner\'s: a caller elsewhere is refused, this machine gets the snapshot', async (t) => {
  const http = require('http')
  const express = require('express')
  const { listen } = require('./helpers/http-server')
  const federationModule = require('../../server/services/federation/federation-service')
  const { getPeerService } = require('../../server/services/federation/peer-service')
  require('../../server/services/core-notices').setNoticeStore({ notify: async () => {} })
  for (const method of ['log', 'error', 'warn']) t.mock.method(console, method, () => {})
  const federation = federationModule.getFederationService()
  federationModule.stop()
  Object.assign(getPeerService(), { federationService: federation, isNeo4jAvailable: async () => false })
  t.mock.method(federation, 'getRelayStatus', () => ({ mode: 'relay', relayEnabled: true, connected: false, peers: [], authWallet: null }))

  const app = express()
  app.use(express.json())
  app.use('/api/federation', require('../../server/routes/federation'))
  const { port } = await listen(app, t)
  const get = (headers = {}) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method: 'GET', path: '/api/federation/dashboard', headers }, res => {
      let data = ''
      res.on('data', chunk => { data += chunk })
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(data) }))
    })
    req.on('error', reject)
    req.end()
  })

  const remote = await get({ 'x-real-ip': '203.0.113.9' })
  assert.equal(remote.status, 403)

  const local = await get()
  assert.equal(local.status, 200)
  assert.equal(local.body.success, true)
  assert.equal(local.body.self.serverId, federation.identity.serverId)
  assert.equal(local.body.relay.connected, false)
  assert.deepEqual(local.body.peers, [])
  assert.equal(local.body.token.reason, 'no-wallet')
  assert.equal(local.body.sync.memories.available, false) // Neo4j is unreachable here
})
