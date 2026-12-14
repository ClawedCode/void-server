// The federation status routes are public (peers and monitors read them), so they show a caller that is
// not the owner only what a peer needs: the relay connection and the peers, never the wallets this server
// holds, the auth wallet's balance or why the owner blocked a peer. The owner's own page (an admin caller:
// the owner, or this machine) still gets every field it shows.
// Runs on the shared services with a fake in place of Neo4j; no relay, peer, RPC node or database is contacted.
const { tmpDir } = require('./helpers/tmp-dir')
const { listen } = require('./helpers/http-server')
process.env.NEO4J_URI = 'bolt://127.0.0.1:9'
process.env.RELAY_URL = 'http://127.0.0.1:9'
process.env.FEDERATION_RATE_LIMIT_MAX = '1000'
process.env.VOID_DATA_DIR = tmpDir('status-fields-')

const test = require('node:test')
const assert = require('node:assert/strict')
const http = require('http')
const express = require('express')
const federationModule = require('../../server/services/federation/federation-service')
const { getPeerService } = require('../../server/services/federation/peer-service')
const tokenGate = require('../../server/services/federation/token-gate-service')
const federationRoutes = require('../../server/routes/federation')

// New peers raise an owner notification; nothing is stored here
require('../../server/services/core-notices').setNoticeStore({ notify: async () => {} })

// The shared federation service, without its relay connection and discovery timers
const federation = federationModule.getFederationService()
federationModule.stop()
// The Neo4j copy of the peer list is not under test
Object.assign(getPeerService(), { federationService: federation, isNeo4jAvailable: async () => false })

// What a same-host proxy adds for a client elsewhere on the network: such a caller is not the owner.
const REMOTE = { 'x-real-ip': '203.0.113.9' }
const WALLETS = [
  { publicKey: 'AuthWa11etPubKey1111111111111111111111111111', label: 'Treasury' },
  { publicKey: 'OtherWa11etPubKey111111111111111111111111111', label: 'Savings' }
]
const RELAY_STATUS = {
  mode: 'relay',
  relayEnabled: true,
  connected: true,
  authenticated: true,
  sessionExpiresAt: 1234567890,
  relayUrl: 'https://relay.example',
  connectedPeers: 1,
  peers: [{ serverId: 'void-online01', publicKey: 'pk' }],
  authWallet: WALLETS[0],
  availableWallets: WALLETS
}
const CHECKED_AT = '2026-12-13T12:00:00.000Z'
const { authWallet: _authWallet, availableWallets: _availableWallets, ...CONNECTION } = RELAY_STATUS

const startApp = async (t) => {
  for (const method of ['log', 'error']) t.mock.method(console, method, () => {})
  t.mock.method(federation, 'getRelayStatus', () => structuredClone(RELAY_STATUS))
  const balanceLookups = t.mock.method(tokenGate, 'readClawedBalance', async () => ({ balance: 2_000_000, at: CHECKED_AT, stale: false }))
  const app = express()
  app.use(express.json())
  app.use('/api/federation', federationRoutes)
  const { port } = await listen(app, t)
  const get = (route, headers = {}) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method: 'GET', path: `/api/federation${route}`, headers }, res => {
      let data = ''
      res.on('data', chunk => { data += chunk })
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(data) }))
    })
    req.on('error', reject)
    req.end()
  })
  return { get, balanceLookups }
}

test('the relay status shows wallets, balance and tier to admin callers only', async (t) => {
  const { get, balanceLookups } = await startApp(t)

  process.env.FEDERATION_AUTH_TOKEN = 'peer-token'
  process.env.FEDERATION_ADMIN_TOKEN = 'admin-token'
  t.after(() => { for (const name of ['FEDERATION_AUTH_MODE', 'FEDERATION_AUTH_TOKEN', 'FEDERATION_ADMIN_TOKEN', 'FEDERATION_AUTH_ALLOW_LOCAL']) delete process.env[name] })
  for (const mode of [undefined, 'token']) {
    if (mode) process.env.FEDERATION_AUTH_MODE = mode
    else delete process.env.FEDERATION_AUTH_MODE

    // Anyone elsewhere, also with the peer token: the connection and the peers, as before
    const peer = await get('/relay/status', { ...REMOTE, authorization: 'Bearer peer-token' })
    assert.equal(peer.status, 200, mode)
    assert.deepEqual(peer.body, { success: true, ...CONNECTION }, mode)
    const overall = await get('/status', { ...REMOTE, authorization: 'Bearer peer-token' })
    assert.deepEqual(overall.body.status.relay, CONNECTION, mode)
    assert.equal(overall.body.status.serverId, federation.identity.serverId)
    // No balance was looked up for a caller who is not shown it
    assert.equal(balanceLookups.mock.callCount(), 0, mode)
    assert.doesNotMatch(JSON.stringify([peer.body, overall.body]), /Wa11et|Treasury|Savings|discipleInfo|balance/, mode)
  }

  // The admin token is an admin caller once an auth mode is set
  const admin = await get('/relay/status', { ...REMOTE, authorization: 'Bearer admin-token' })
  assert.deepEqual(admin.body.availableWallets, WALLETS)
  assert.equal(balanceLookups.mock.callCount(), 1)

  // The Federation page: a local caller (or the owner from anywhere) gets every field the page shows
  delete process.env.FEDERATION_AUTH_MODE
  const local = await get('/relay/status')
  assert.deepEqual(local.body, {
    success: true,
    ...RELAY_STATUS,
    discipleInfo: { balance: 2_000_000, tier: tokenGate.getTierForBalance(2_000_000), isDisciple: true, stale: false, checkedAt: CHECKED_AT }
  })
  assert.deepEqual((await get('/status')).body.status.relay, RELAY_STATUS)
  assert.equal(balanceLookups.mock.callCount(), 2)

  // Local callers can be switched off: this machine is then a caller like any other
  process.env.FEDERATION_AUTH_ALLOW_LOCAL = 'false'
  assert.deepEqual((await get('/relay/status')).body, { success: true, ...CONNECTION })
})

test('why a peer was blocked is shown to admin callers only', async (t) => {
  const { get } = await startApp(t)
  delete process.env.FEDERATION_AUTH_MODE
  federation.peers.clear()
  federation.addPeer({ serverId: 'void-blocked1', publicKey: 'pk1', capabilities: ['memory'] }, 'https://void-blocked1.example')
  federation.addPeer({ serverId: 'void-trusted1', publicKey: 'pk2', capabilities: ['memory'] }, 'https://void-trusted1.example')
  federation.setTrustLevel('void-trusted1', 'trusted')
  federation.blockPeer('void-blocked1', 'sent spam: see my notes')
  const reasons = (body) => (body.peers || [body.peer]).map(peer => [peer.serverId, peer.trustLevel, peer.blockReason])

  // A caller elsewhere still sees which peers there are and that one is blocked
  const list = await get('/peers/neo4j?includeBlocked=true', REMOTE)
  assert.deepEqual(reasons(list.body).sort(), [['void-blocked1', 'blocked', undefined], ['void-trusted1', 'trusted', undefined]])
  const one = await get('/peers/neo4j/void-blocked1', REMOTE)
  assert.deepEqual(reasons(one.body), [['void-blocked1', 'blocked', undefined]])
  assert.ok(one.body.peer.blockedAt)
  for (const route of ['/peers/neo4j', '/peers/neo4j/healthy', '/peers/neo4j/trusted', '/peers']) {
    const res = await get(route, REMOTE)
    assert.equal(res.status, 200, route)
    assert.doesNotMatch(JSON.stringify(res.body), /blockReason|sent spam/, route)
  }

  // The owner's page gets the peers as they are stored
  const ownList = await get('/peers/neo4j?includeBlocked=true')
  assert.deepEqual(reasons(ownList.body).sort(), [['void-blocked1', 'blocked', 'sent spam: see my notes'], ['void-trusted1', 'trusted', undefined]])
  for (const serverId of ['void-blocked1', 'void-trusted1']) {
    assert.deepEqual((await get(`/peers/neo4j/${serverId}`)).body.peer, JSON.parse(JSON.stringify(federation.getPeer(serverId))))
  }
})
