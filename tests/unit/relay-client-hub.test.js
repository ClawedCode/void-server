// void-server's relay client against a relay hub stub on a loopback port (the stub the package's relay
// client is tested against, packages/federation-bootstrap/tests/helpers/relay-hub.js): what it sends
// to sign in and register, what it does with the peers the hub lists or announces, the answers it
// gives to relayed messages, and signing in again when a cached session is refused. Nothing but the
// stub is contacted; the wallet and the federation service are stand-ins.
const fs = require('fs')
const path = require('path')
const { tmpDir } = require('./helpers/tmp-dir')
process.env.VOID_DATA_DIR = tmpDir('relay-hub-')
process.env.NEO4J_URI = 'bolt://127.0.0.1:9'

const test = require('node:test')
const assert = require('node:assert/strict')
const nacl = require('tweetnacl')
const bs58 = require('bs58').default
const { startRelayHub } = require('../../packages/federation-bootstrap/tests/helpers/relay-hub')
const { setIO } = require('../../server/utils/broadcast')
const walletService = require('../../server/services/wallet/wallet-service')
const { RelayClientService } = require('../../server/services/federation/relay-client-service')
const { FederationService } = require('../../server/services/federation/federation-service')

const SESSION_FILE = path.join(process.env.VOID_DATA_DIR, 'federation-session.json')
const wallet = nacl.sign.keyPair.fromSeed(Buffer.alloc(32, 7))
const WALLET = bs58.encode(wallet.publicKey)
const ME = 'void-2f7b6559'
const MANIFEST = { serverId: ME, publicKey: 'J9emzNTaTXyohNHxr8pYy8r4tMGL2oKfNdF5PJ9GbjFa', version: '0.19.0', capabilities: ['memory'], plugins: [], uptime: 1, timestamp: 1767225600000 }
const LISTED = { serverId: 'void-listed01', manifest: { publicKey: 'pk-listed', capabilities: ['memory'] } }

const until = async (check, ms = 3000) => {
  const started = Date.now()
  while (!check()) {
    if (Date.now() - started > ms) throw new Error('timed out')
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}

test('signing in, registering, peers and relayed messages, as the hub sees them', async (t) => {
  t.mock.method(console, 'log', () => {})
  const broadcasts = []
  setIO({ to: () => ({ emit: (event, data) => broadcasts.push([event, data]) }) })
  t.after(() => setIO(null))
  t.mock.method(walletService, 'getWalletGroups', () => [{ name: 'Main', addresses: [{ publicKey: WALLET, label: 'Main' }] }])
  t.mock.method(walletService, 'signMessage', (publicKey, message) => ({ success: true, publicKey, message, signature: bs58.encode(nacl.sign.detached(Buffer.from(message, 'utf8'), wallet.secretKey)) }))

  const hub = await startRelayHub({ peers: [LISTED] })
  t.after(() => hub.close())
  process.env.RELAY_URL = hub.url
  t.after(() => { delete process.env.RELAY_URL })

  const added = []
  const health = []
  const federation = {
    identity: { serverId: ME, publicKey: MANIFEST.publicKey },
    getManifest: () => MANIFEST,
    addPeer: (...args) => added.push(args),
    updatePeerHealth: (...args) => health.push(args),
    getPeer: () => null
  }
  const client = new RelayClientService()
  client.initialize(federation)
  t.after(() => client.disconnect())
  // The handlers the federation service registers for relayed pings and manifest requests
  FederationService.prototype.setupRelayMessageHandlers.call({ relayClient: client, identity: federation.identity, getManifest: federation.getManifest })

  // Sign-in: the wallet's signature over the sign-in text, then the manifest
  const [[authEvent, auth], [registerEvent, manifest]] = await hub.waitFor(2)
  assert.equal(authEvent, 'relay:auth')
  assert.deepEqual(Object.keys(auth), ['publicKey', 'signature', 'message'])
  assert.equal(auth.publicKey, WALLET)
  const signed = JSON.parse(auth.message)
  assert.deepEqual(Object.keys(signed), ['action', 'timestamp', 'serverId'])
  assert.deepEqual([signed.action, signed.serverId, typeof signed.timestamp], ['federation:auth', ME, 'number'])
  assert.equal(registerEvent, 'relay:register')
  // With the federation service's relay:sealed handler, it says it takes sealed messages
  assert.deepEqual(manifest, { ...MANIFEST, relayFeatures: ['sealed'] })

  // The listed peer is recorded as seen through the relay, and the session kept for the next start
  await until(() => added.length === 1)
  assert.deepEqual(added[0], [{ ...LISTED.manifest, serverId: LISTED.serverId }, 'relay://void-listed01', { trustLevel: 'seen', reached: true }])
  assert.equal(JSON.parse(fs.readFileSync(SESSION_FILE, 'utf8')).sessionToken, 'session-1')
  assert.deepEqual([client.isConnected, client.isAuthenticated, client.isPeerConnected('void-listed01')], [true, true, true])
  await until(() => broadcasts.some(([event]) => event === 'federation:relay-registered'))
  assert.deepEqual(broadcasts.find(([event]) => event === 'federation:relay-registered')[1], { serverId: ME, peerCount: 1 })

  // A peer joining and leaving
  hub.emit('relay:peer-joined', { serverId: 'void-joined01', manifest: { publicKey: 'pk-joined', capabilities: [] } })
  await until(() => added.length === 2)
  assert.deepEqual(added[1], [{ publicKey: 'pk-joined', capabilities: [], serverId: 'void-joined01' }, 'relay://void-joined01', { trustLevel: 'seen', reached: true }])
  assert.deepEqual(client.getConnectedPeers().map(peer => peer.serverId), ['void-listed01', 'void-joined01'])
  hub.emit('relay:peer-left', { serverId: 'void-joined01' })
  await until(() => health.length === 1)
  assert.deepEqual(health[0], ['void-joined01', false])
  assert.equal(client.isPeerConnected('void-joined01'), false)

  // Relayed messages: answered, unhandled, refused
  const pong = await hub.deliver({ from: 'void-listed01', type: 'federation:ping', payload: {} })
  assert.deepEqual(Object.keys(pong), ['pong', 'serverId', 'timestamp'])
  assert.deepEqual([pong.pong, pong.serverId], [true, ME])
  assert.deepEqual(await hub.deliver({ from: 'void-listed01', type: 'federation:get-manifest', payload: {} }), MANIFEST)
  assert.deepEqual(await hub.deliver({ from: 'void-listed01', type: 'status_query' }), { received: true, unhandled: true })
  assert.deepEqual(await hub.deliver({ from: 'void-listed01', type: 'federation:ping', chunked: true, payload: '{not json' }), { success: false, error: 'Invalid chunked payload' })
  const refused = await hub.deliver({ from: 'void-listed01', type: 'audio_query', payload: {} })
  assert.deepEqual([refused.type, refused.success, typeof refused.error], ['audio_query_response', false, 'string'])

  // The memories notice reaches the UI
  hub.emit('relay:memories-updated', { count: 2, total: 9, timestamp: 5 })
  await until(() => broadcasts.some(([event]) => event === 'federation:memories-available'))
  assert.deepEqual(broadcasts.find(([event]) => event === 'federation:memories-available')[1], { count: 2, total: 9, timestamp: 5 })

  // Reconnecting with the cached session: registration first; the hub asks for a sign-in, which follows
  client.disconnect()
  assert.deepEqual([client.isConnected, client.getConnectedPeers()], [false, []])
  client.connect()
  const events = await hub.waitFor(5)
  assert.deepEqual(events.slice(2).map(([event]) => event), ['relay:register', 'relay:auth', 'relay:register'])
  await until(() => client.isAuthenticated && JSON.parse(fs.readFileSync(SESSION_FILE, 'utf8')).sessionToken === 'session-2')
})
