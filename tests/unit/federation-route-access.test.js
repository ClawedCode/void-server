// Who may call what under /api/federation. The whole prefix is exempt from the owner gate (peers call
// it server-to-server), so each route guards itself: owner actions need the admin role even with
// FEDERATION_AUTH_MODE off, peer protocol routes stay reachable, the token-gated routes want proof of
// the wallet, and encrypted peer messages that move data want a trusted sender.
// Every request here is refused or rejected before a handler reaches a service: nothing is contacted.
process.env.FEDERATION_RATE_LIMIT_MAX = '1000'
const os = require('os')
const fs = require('fs')
const path = require('path')
if (!process.env.VOID_DATA_DIR) process.env.VOID_DATA_DIR = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'fed-access-')), 'data')

const test = require('node:test')
const assert = require('node:assert/strict')
const http = require('http')
const express = require('express')
const nacl = require('tweetnacl')
const bs58Pkg = require('bs58')
const bs58 = bs58Pkg.default || bs58Pkg
const federationRoutes = require('../../server/routes/federation')
const { getMemorySyncService } = require('../../server/services/federation/memory-sync-service')

// A throwaway address: a wallet address is a base58 Ed25519 public key.
const WALLET = bs58.encode(nacl.sign.keyPair().publicKey)
// What a same-host proxy adds for a client elsewhere on the network: the TCP peer is still 127.0.0.1.
const REMOTE = { 'x-real-ip': '203.0.113.9' }

const startApp = async (t) => {
  const app = express()
  app.use(express.json())
  app.use('/api/federation', federationRoutes)
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  t.after(() => new Promise(resolve => server.close(resolve)))
  const { port } = server.address()
  return (method, route, headers = {}, body) => new Promise((resolve, reject) => {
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

const OWNER_ACTIONS = [
  ['POST', '/secure-message'],
  ['POST', '/verify-peer'],
  ['POST', '/test-crypto'],
  ['POST', '/dht/announce'],
  ['GET', '/dht/lookup/abc123'],
  ['POST', '/peers/connect-by-id'],
  ['GET', '/marketplace/top-memories'],
  ['POST', '/marketplace/contributor/void-x'],
  ['GET', '/marketplace/memory/m1/quality'],
  ['POST', '/marketplace/memory/m1/view'],
  ['POST', '/marketplace/memory/m1/interaction'],
  ['POST', '/marketplace/memory/m1/vote'],
  ['POST', '/marketplace/memory/m1/cite'],
  ['GET', '/ipfs/memories'],
  ['POST', '/ipfs/pin/m1'],
  ['POST', '/ipfs/pin-collection'],
  ['DELETE', '/ipfs/pin/m1'],
  ['POST', '/ipfs/auto-pin'],
  ['GET', '/ipfs/memory/bafy'],
  ['POST', '/ipfs/import/bafy'],
  ['POST', '/ipfs/publish-pinata/m1'],
  ['GET', '/memories/sync/stats'],
  ['GET', '/memories/sync/states'],
  ['GET', '/memories/sync/void-peer'],
  ['POST', '/memories/sync/void-peer'],
  ['POST', '/memories/sync/void-peer/preview'],
  ['POST', '/memories/bootstrap/push'],
  ['POST', '/memories/bootstrap/fetch'],
  ['POST', '/memories/publish'],
  ['POST', '/audio/import'],
  ['GET', '/audio/sync/stats'],
  ['POST', '/audio/sync/void-peer'],
  ['POST', '/audio/publish']
]

test('owner actions are refused to a non-owner caller from elsewhere, with federation auth off', async (t) => {
  delete process.env.FEDERATION_AUTH_MODE
  const call = await startApp(t)
  for (const [method, route] of OWNER_ACTIONS) {
    const res = await call(method, route, REMOTE, method === 'POST' ? {} : undefined)
    assert.equal(res.status, 403, `${method} ${route}`)
    assert.equal(res.body.error, 'Admin role required', `${method} ${route}`)
  }
})

test('peer protocol routes are not admin-only: a remote peer reaches their own validation', async (t) => {
  delete process.env.FEDERATION_AUTH_MODE
  const call = await startApp(t)
  const reached = [
    ['/message', {}, /fromServerId, encrypted, and signature required/],
    ['/verify/respond', {}, /challenge and serverId \(the verifying server\) required/]
  ]
  for (const [route, body, error] of reached) {
    const res = await call('POST', route, REMOTE, body)
    assert.equal(res.status, 400, route)
    assert.match(res.body.error, error, route)
  }
  // The DHT peer routes get past the role check too; in the default relay mode the DHT is off.
  // A body with a nodeId is a peer's announcement, not this node announcing itself.
  for (const [route, body] of [['/dht/find-node', {}], ['/dht/peer-push', {}], ['/dht/announce', { nodeId: 'abc' }]]) {
    const res = await call('POST', route, REMOTE, body)
    assert.equal(res.status, 409, route)
    assert.match(res.body.error, /DHT is disabled/, route)
  }
})

test('memory and audio transfers between peers keep the peer trust gate', async (t) => {
  delete process.env.FEDERATION_AUTH_MODE
  delete process.env.FEDERATION_TRUST_GATING
  const call = await startApp(t)
  for (const route of ['/memories/export', '/memories/import', '/audio/export']) {
    const res = await call('POST', route, REMOTE, {})
    assert.equal(res.status, 400, route)
    assert.match(res.body.error, /requesterId required/, route)
  }
})

// Holding tokens buys the read only: the gated routes that write or make this server sync are owner actions
const GATED_READS = ['/gated/memories/export', '/gated/audio/export']
const GATED_OWNER_ACTIONS = ['/gated/memories/import', '/gated/memories/sync/void-peer', '/gated/audio/import', '/gated/audio/sync/void-peer']

test('token-gated routes never accept a bare wallet address', async (t) => {
  delete process.env.FEDERATION_AUTH_MODE
  const call = await startApp(t)
  // The exports as anyone elsewhere calls them; the owner actions as this machine does (a local caller
  // has the admin role and still has to prove the wallet)
  const gated = [...GATED_READS.map(route => [route, REMOTE]), ...GATED_OWNER_ACTIONS.map(route => [route, {}])]
  for (const [route, from] of gated) {
    const viaHeader = await call('POST', route, { ...from, 'x-wallet-address': WALLET }, {})
    assert.equal(viaHeader.status, 401, route)
    assert.equal(viaHeader.body.error, 'Wallet ownership proof required', route)

    const viaBody = await call('POST', route, from, { walletAddress: WALLET })
    assert.equal(viaBody.status, 401, route)

    const madeUp = await call('POST', route, { ...from, 'x-wallet-address': WALLET, 'x-wallet-challenge': WALLET, 'x-wallet-signature': WALLET }, {})
    assert.equal(madeUp.status, 401, route)
    assert.equal(madeUp.body.error, 'Invalid wallet ownership proof', route)
  }
})

test('the token-gated import and sync routes are owner actions: a wallet elsewhere is refused before its proof is read', async (t) => {
  const call = await startApp(t)
  const exportData = { manifest: { sourceServerId: 'void-peer' }, signature: 'x', memories: [], tracks: [] }
  process.env.FEDERATION_AUTH_TOKEN = 'peer-token'
  t.after(() => { delete process.env.FEDERATION_AUTH_MODE; delete process.env.FEDERATION_AUTH_TOKEN })
  for (const mode of [undefined, 'token']) {
    if (mode) process.env.FEDERATION_AUTH_MODE = mode
    else delete process.env.FEDERATION_AUTH_MODE
    // A peer token is not the admin role either
    const from = { ...REMOTE, authorization: 'Bearer peer-token', 'x-wallet-address': WALLET, 'x-wallet-challenge': WALLET, 'x-wallet-signature': WALLET }
    for (const route of GATED_OWNER_ACTIONS) {
      const res = await call('POST', route, from, { exportData })
      assert.equal(res.status, 403, `${route} (${mode})`)
      assert.equal(res.body.error, 'Admin role required', `${route} (${mode})`)
    }
    // The reads stay open to a wallet that proves itself
    for (const route of GATED_READS) {
      const res = await call('POST', route, from, {})
      assert.equal(res.status, 401, `${route} (${mode})`)
      assert.equal(res.body.error, 'Invalid wallet ownership proof', `${route} (${mode})`)
    }
  }
})

test('a wallet challenge is refused for anything but a wallet address', async (t) => {
  const call = await startApp(t)
  for (const body of [{}, { wallet: 'nope' }, { wallet: 42 }]) {
    const res = await call('POST', '/token-gate/challenge', REMOTE, body)
    assert.equal(res.status, 400, JSON.stringify(body))
  }
})

// ---------- encrypted peer messages ----------

const federation = { capabilities: ['memory'] }
const peer = (trustLevel) => ({ serverId: 'void-peer', publicKey: 'pk', trustLevel })

test('a known but untrusted peer cannot read or write memories and audio by message', async () => {
  delete process.env.FEDERATION_TRUST_GATING
  const exportData = { manifest: {}, memories: [], tracks: [] }
  for (const trustLevel of ['unknown', 'seen', 'blocked', undefined]) {
    for (const type of ['memory_query', 'memory_share', 'audio_query', 'audio_share']) {
      const response = await federationRoutes.handleFederationMessage({ type, exportData }, peer(trustLevel), federation)
      assert.equal(response.success, false, `${type} from ${trustLevel}`)
      assert.equal(response.type, `${type}_response`)
      assert.match(response.error, /Insufficient trust level/)
    }
  }
})

test('a verified peer can still share memories by message, and anyone known can ask for capabilities', async (t) => {
  delete process.env.FEDERATION_TRUST_GATING
  const sync = getMemorySyncService()
  const imports = []
  const original = sync.importMemories
  sync.importMemories = async (data, options) => { imports.push({ data, options }); return { success: true, imported: 0 } }
  t.after(() => { sync.importMemories = original })

  const exportData = { manifest: {}, memories: [] }
  for (const trustLevel of ['verified', 'trusted']) {
    const response = await federationRoutes.handleFederationMessage({ type: 'memory_share', exportData }, peer(trustLevel), federation)
    assert.deepEqual(response, { type: 'memory_share_response', success: true, imported: 0 })
  }
  assert.equal(imports.length, 2)

  const capabilities = await federationRoutes.handleFederationMessage({ type: 'capability_check' }, peer('unknown'), federation)
  assert.deepEqual(capabilities, { type: 'capability_response', capabilities: ['memory'] })
})
