// The relay client against a relay hub stub on a loopback port (tests/helpers/relay-hub.js, the stub
// void-server's own relay client is tested against): the sign-in and registration it sends, byte for
// byte; peers; answers to relayed messages; the session hooks; the checks on the hub's address; the
// bounded reconnect backoff; and that socket.io-client is loaded only by a client that connects.
// Nothing outside this machine is contacted (DNS is mocked where a name is used).
'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const dns = require('node:dns')
const https = require('node:https')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { EventEmitter } = require('node:events')
const nacl = require('tweetnacl')
const { startRelayHub } = require('./helpers/relay-hub')
const fb = require('..')
const { createRelayClient, reconnectSettings, RECONNECT_LIMITS } = require('../src/relay-client')

// A wallet signing the way void-server's wallet service does: Ed25519 over the UTF-8 text, base58
const wallet = nacl.sign.keyPair.fromSeed(crypto.createHash('sha256').update('void relay wallet test vector').digest())
const signAuth = (message) => ({
  publicKey: fb.bs58.encode(wallet.publicKey),
  signature: fb.bs58.encode(nacl.sign.detached(Buffer.from(message, 'utf-8'), wallet.secretKey))
})

const VECTORS = {
  // relay:auth from void-server-2f7b6559 at 1767225600000 (2026-01-01), as the hub receives it
  auth: {
    publicKey: 'GnPUZ8gMx4fo7EtZK2V8Es4eMTSuwUZSa5oaXZZDoHNh',
    signature: '5WFm4DfKhEK4PUkXYS5UYfSffnVKFjD2quMkxuoHUnBMbmmEAhk3qejFSpVK8bp5QFWDitTAuYc7bBTr77YA2URy',
    message: '{"action":"federation:auth","timestamp":1767225600000,"serverId":"void-2f7b6559"}'
  }
}

const ME = 'void-2f7b6559'

test('the relay sign-in vector: the text and the wallet signature the hub checks', () => {
  const message = fb.relayAuthMessage(ME, 1767225600000)
  assert.deepEqual({ ...signAuth(message), message }, VECTORS.auth)
})
const MANIFEST = { serverId: ME, publicKey: 'J9emzNTaTXyohNHxr8pYy8r4tMGL2oKfNdF5PJ9GbjFa', version: '0.1.0', capabilities: ['dht-bootstrap'], plugins: [], uptime: 1, timestamp: 1767225600000 }
const LISTED = { serverId: 'void-listed01', manifest: { publicKey: 'pk-listed', capabilities: ['memory'] } }

const until = async (check, ms = 3000) => {
  const started = Date.now()
  while (!check()) {
    if (Date.now() - started > ms) throw new Error('timed out')
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}

test('sign-in, registration, peers and relayed messages, as the hub sees them', async (t) => {
  const hub = await startRelayHub({ peers: [LISTED] })
  t.after(() => hub.close())

  const stored = []
  let session = null
  const peers = []
  const client = createRelayClient({
    relayUrl: hub.url,
    allowPrivateRelay: true,
    identity: { serverId: ME },
    signAuth,
    manifest: () => MANIFEST,
    session: { load: () => session, save: (value) => { stored.push(value); session = value }, clear: () => { session = null } },
    onPeer: (peer) => peers.push(peer)
  })
  t.after(() => client.disconnect())
  client.connect()

  // The sign-in: the wallet's signature over relayAuthMessage at the time it was sent
  const [[authEvent, auth], [registerEvent, manifest]] = await hub.waitFor(2)
  assert.equal(authEvent, 'relay:auth')
  const { timestamp } = JSON.parse(auth.message)
  assert.ok(Math.abs(Date.now() - timestamp) < 5000)
  assert.deepEqual(auth, { ...signAuth(fb.relayAuthMessage(ME, timestamp)), message: fb.relayAuthMessage(ME, timestamp) })
  assert.deepEqual(Object.keys(auth), ['publicKey', 'signature', 'message'])
  assert.equal(registerEvent, 'relay:register')
  assert.deepEqual(manifest, MANIFEST)

  await until(() => client.isPeerConnected(LISTED.serverId))
  assert.deepEqual(peers, [{ serverId: 'void-listed01', manifest: { publicKey: 'pk-listed', capabilities: ['memory'], serverId: 'void-listed01' }, endpoint: 'relay://void-listed01', listed: true }])
  assert.deepEqual(stored.map(value => value.sessionToken), ['session-1'])
  assert.deepEqual([client.isConnected, client.isAuthenticated], [true, true])

  const joined = new Promise(resolve => client.once('peer-joined', resolve))
  hub.emit('relay:peer-joined', { serverId: 'void-joined01', manifest: { publicKey: 'pk-joined' } })
  assert.deepEqual(await joined, { serverId: 'void-joined01', manifest: { publicKey: 'pk-joined', serverId: 'void-joined01' }, endpoint: 'relay://void-joined01', listed: false })
  assert.deepEqual(client.getConnectedPeers(), [
    { serverId: 'void-listed01', publicKey: 'pk-listed', capabilities: ['memory'], viaRelay: true },
    { serverId: 'void-joined01', publicKey: 'pk-joined', viaRelay: true }
  ])
  const left = new Promise(resolve => client.once('peer-left', resolve))
  hub.emit('relay:peer-left', { serverId: 'void-joined01' })
  assert.deepEqual(await left, { serverId: 'void-joined01' })

  // What any server answers, and what it does not handle
  const pong = await hub.deliver({ from: 'void-listed01', type: 'federation:ping', payload: {} })
  assert.deepEqual(Object.keys(pong), ['pong', 'serverId', 'timestamp'])
  assert.deepEqual([pong.pong, pong.serverId], [true, ME])
  assert.deepEqual(await hub.deliver({ from: 'void-listed01', type: 'federation:get-manifest', payload: {} }), MANIFEST)
  assert.deepEqual(await hub.deliver({ from: 'void-listed01', type: 'status_query' }), { received: true, unhandled: true })
  assert.deepEqual(await hub.deliver({ from: 'void-listed01', type: 'federation:ping', chunked: true, payload: '{not json' }), { success: false, error: 'Invalid chunked payload' })
  client.onMessage('echo', (from, payload) => Promise.resolve({ from, payload }))
  assert.deepEqual(await hub.deliver({ from: 'void-listed01', type: 'echo', chunked: true, payload: '{"n":1}' }), { from: 'void-listed01', payload: { n: 1 } })
  client.onMessage('fails', () => { throw new Error('no') })
  assert.deepEqual(await hub.deliver({ from: 'void-listed01', type: 'fails' }), { success: false, error: 'no' })
  client.refuseSender = (from) => (from === 'void-blocked1' ? { success: false, error: 'Peer is blocked' } : null)
  assert.deepEqual(await hub.deliver({ from: 'void-blocked1', type: 'federation:ping' }), { success: false, error: 'Peer is blocked' })

  const notice = new Promise(resolve => client.once('memories-updated', resolve))
  hub.emit('relay:memories-updated', { count: 2, total: 9, timestamp: 5 })
  assert.deepEqual(await notice, { count: 2, total: 9, timestamp: 5 })

  // Reconnecting: the cached session first; the hub refuses it, so the client signs in again
  client.disconnect()
  assert.deepEqual([client.isConnected, client.getConnectedPeers()], [false, []])
  client.connect()
  const events = await hub.waitFor(5)
  assert.deepEqual(events.slice(2).map(([event]) => event), ['relay:register', 'relay:auth', 'relay:register'])
  await until(() => stored.length === 2)
  assert.equal(stored[1].sessionToken, 'session-2')
})

test('a failed sign-in is reported and nothing is registered', async (t) => {
  const hub = await startRelayHub()
  t.after(() => hub.close())
  const client = createRelayClient({
    relayUrl: hub.url,
    allowPrivateRelay: true,
    identity: { serverId: ME },
    signAuth: (message) => ({ ...signAuth(message), signature: signAuth('another text').signature }),
    manifest: MANIFEST
  })
  t.after(() => client.disconnect())
  const failed = new Promise(resolve => client.once('auth-failed', resolve))
  client.connect()
  assert.deepEqual(await failed, { success: false, error: 'Invalid signature' })
  assert.deepEqual(hub.received.map(([event]) => event), ['relay:auth'])
  assert.equal(client.isAuthenticated, false)

  // Without a wallet there is nothing to send
  const noWallet = createRelayClient({ relayUrl: hub.url, allowPrivateRelay: true, identity: { serverId: ME }, manifest: MANIFEST })
  t.after(() => noWallet.disconnect())
  const reason = new Promise(resolve => noWallet.once('auth-failed', resolve))
  noWallet.connect()
  assert.deepEqual(await reason, { success: false, error: 'No wallet to sign in to the relay hub with' })
  assert.equal(hub.received.length, 1)
})

test('the hub\'s address: a private one only when the caller allows it, and a name must resolve to public addresses', async (t) => {
  const hub = await startRelayHub()
  t.after(() => hub.close())
  const options = { identity: { serverId: ME }, signAuth, manifest: MANIFEST, reconnect: { attempts: 1 } }

  // Written as a private address: refused before any connection
  const literal = createRelayClient({ ...options, relayUrl: hub.url })
  const refused = new Promise(resolve => literal.once('connect-error', resolve))
  literal.connect()
  assert.equal((await refused).message, 'Relay URL refused: endpoint not allowed')
  assert.equal(literal.socket, null)

  // A public-looking name that resolves to this machine: the connection is refused at the lookup
  const asked = []
  t.mock.method(dns, 'lookup', (hostname, lookupOptions, callback) => {
    asked.push(hostname)
    callback(null, [{ address: '127.0.0.1', family: 4 }])
  })
  const named = createRelayClient({ ...options, relayUrl: `http://169.254.169.254.nip.io:${hub.port}` })
  t.after(() => named.disconnect())
  const failed = new Promise(resolve => named.once('connect-error', resolve))
  named.connect()
  const error = await failed
  assert.deepEqual([error.description?.error?.code, error.description?.error?.message], ['ENOTPUBLIC', '169.254.169.254.nip.io resolves to a non-public address (127.0.0.1)'])
  assert.deepEqual(asked, ['169.254.169.254.nip.io'])
  assert.deepEqual([hub.connections.length, hub.received.length, named.isConnected], [0, 0, false])
})

test('reconnecting backs off within bounds, and the socket is set up as void-server sets it up', () => {
  assert.deepEqual(reconnectSettings(), { delayMs: 5000, maxDelayMs: 30000, attempts: 10 })
  assert.deepEqual(reconnectSettings({ delayMs: 0, maxDelayMs: 1e12, attempts: Infinity }), { delayMs: RECONNECT_LIMITS.minDelayMs, maxDelayMs: RECONNECT_LIMITS.maxDelayMs, attempts: 10 })
  assert.deepEqual(reconnectSettings({ delayMs: 20000, maxDelayMs: 1000, attempts: 1e6 }), { delayMs: 20000, maxDelayMs: 20000, attempts: RECONNECT_LIMITS.maxAttempts })

  const calls = []
  const io = (url, socketOptions) => { calls.push([url, socketOptions]); return new EventEmitter() }
  const client = createRelayClient({ relayUrl: 'https://hub.example', io })
  client.connect()
  const [[url, { agent, ...rest }]] = calls
  assert.equal(url, 'wss://hub.example/relay')
  assert.deepEqual(rest, { transports: ['websocket'], reconnection: true, reconnectionDelay: 5000, reconnectionDelayMax: 30000, reconnectionAttempts: 10 })
  assert.ok(agent instanceof https.Agent, 'a public hub is reached through the address-checking agent')

  createRelayClient({ relayUrl: 'http://127.0.0.1:4421', allowPrivateRelay: true, io }).connect()
  assert.equal(calls[1][0], 'ws://127.0.0.1:4421/relay')
  assert.equal(calls[1][1].agent, undefined)
})

test('socket.io-client is loaded only when a relay client connects', () => {
  const script = `
    const loaded = () => Object.keys(require.cache).some(file => file.includes('socket.io-client'))
    require('@clawedcode/federation-bootstrap')
    const { createRelayClient } = require('@clawedcode/federation-bootstrap/relay-client')
    const before = loaded()
    createRelayClient({ relayUrl: 'http://127.0.0.1:9', allowPrivateRelay: true, reconnect: { attempts: 1 } }).connect()
    console.log(JSON.stringify([before, loaded()]))
    process.exit(0)
  `
  const out = execFileSync(process.execPath, ['-e', script], { cwd: path.join(__dirname, '..'), encoding: 'utf8' })
  assert.deepEqual(JSON.parse(out), [false, true])
})

// A client whose first sign-in the hub never answers, recording what its hooks and events report
async function unansweredFirstSignIn(t, clientOptions) {
  const hub = await startRelayHub({ unansweredAuths: 1 })
  t.after(() => hub.close())
  const reported = []
  let session = null
  const client = createRelayClient({
    relayUrl: hub.url,
    allowPrivateRelay: true,
    identity: { serverId: ME },
    signAuth,
    manifest: MANIFEST,
    session: {
      load: () => session,
      save: (value) => { reported.push('save'); session = value },
      clear: () => { reported.push('clear'); session = null }
    },
    ...clientOptions
  })
  t.after(() => client.disconnect())
  for (const event of ['registered', 'auth-failed']) client.on(event, (data) => reported.push(data?.error ? `${event}: ${data.error}` : event))
  client.connect()
  await hub.waitFor(1)
  return { hub, client, reported, session: () => session }
}

test('a sign-in left unanswered when the client reconnects is dropped, not reported later', async (t) => {
  const { hub, client, reported, session } = await unansweredFirstSignIn(t, { ackTimeoutMs: 300 })

  client.disconnect()
  client.connect()
  await hub.waitFor(3)
  await until(() => reported.includes('registered'))

  // Past the first sign-in's answer timeout: nothing from it arrives
  await new Promise(resolve => setTimeout(resolve, 500))
  assert.deepEqual(reported, ['save', 'registered'])
  assert.equal(session()?.sessionToken, 'session-1')
  assert.deepEqual([client.isConnected, client.isAuthenticated], [true, true])
})

test('a sign-in left unanswered when socket.io reconnects by itself is dropped, not reported later', async (t) => {
  const { hub, client, reported, session } = await unansweredFirstSignIn(t, { ackTimeoutMs: 2500, reconnect: { delayMs: 1000, maxDelayMs: 1000 } })

  hub.drop()
  await until(() => hub.received.filter(([event]) => event === 'relay:register').length === 1, 5000)
  await until(() => reported.includes('registered'))

  // Past the first sign-in's answer timeout: nothing from it arrives
  await new Promise(resolve => setTimeout(resolve, 2600))
  assert.deepEqual(reported, ['save', 'registered'])
  assert.equal(session()?.sessionToken, 'session-1')
  assert.deepEqual([client.isConnected, client.isAuthenticated], [true, true])
})

test('a disconnect ends the wait for an answer at once', async (t) => {
  const { client, reported } = await unansweredFirstSignIn(t, { ackTimeoutMs: 0 })
  assert.equal(client.pendingAnswers.size, 1)
  client.disconnect()
  assert.equal(client.pendingAnswers.size, 0)
  await new Promise(resolve => setTimeout(resolve, 50))
  assert.deepEqual([reported, client.isAuthenticated], [[], false])
})

// --- relay:sealed: an envelope sealed for one peer, carried only by a hub that lists the feature ---

// The frames of one sealed message, as the hub and the peer see them. The envelope is opaque to the relay:
// whatever the sender sealed (void-server's is { fromServerId, encrypted: { nonce, ciphertext, encoding },
// signature }) arrives byte for byte.
const SEALED_VECTORS = {
  envelope: {
    fromServerId: 'void-2f7b6559',
    encrypted: { nonce: 'q83vEjRWeJCrze8SNFZ4kKvN7xI0Vng=', ciphertext: 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=', encoding: 'base64' },
    signature: '5WFm4DfKhEK4PUkXYS5UYfSffnVKFjD2quMkxuoHUnBMbmmEAhk3qejFSpVK8bp5QFWDitTAuYc7bBTr77YA2URy'
  },
  // What a server that takes relay:sealed registers with: its manifest and relayFeatures
  registration: { ...MANIFEST, serverId: 'void-peer0002', relayFeatures: ['sealed'] },
  // What the hub answers registration with when it carries relay:sealed
  registered: { success: true, peers: [], features: ['sealed'] },
  // What the sender emits (relay:sealed, with an acknowledgement)
  request: (messageId) => ({ to: 'void-peer0002', envelope: SEALED_VECTORS.envelope, messageId }),
  // What the hub delivers to the peer (relay:sealed, with an acknowledgement)
  delivered: (messageId) => ({ from: 'void-2f7b6559', envelope: SEALED_VECTORS.envelope, messageId }),
  // What the peer answers and the hub passes back as `answer`
  answer: { success: true, sealedResponse: { fromServerId: 'void-peer0002', encrypted: { nonce: 'AAAA', ciphertext: 'AAAA', encoding: 'base64' }, signature: '1' } }
}

// A client of `hub` registered as serverId; `sealed` answers relay:sealed (and so advertises it)
const joinHub = async (t, hub, serverId, { sealed, ...options } = {}) => {
  const client = createRelayClient({ relayUrl: hub.url, allowPrivateRelay: true, identity: { serverId }, signAuth, manifest: () => ({ ...MANIFEST, serverId }), ...options })
  t.after(() => client.disconnect())
  if (sealed) client.onSealed(sealed)
  const registered = new Promise(resolve => client.once('registered', resolve))
  client.connect()
  await registered
  return client
}

test('relay:sealed vectors: the frames the hub receives and delivers, the envelope byte for byte', async (t) => {
  assert.equal(fb.RELAY_EVENTS.SEALED, 'relay:sealed')
  assert.equal(fb.RELAY_FEATURES.SEALED, 'sealed')
  assert.deepEqual(fb.SEALED_REFUSALS, { NOT_REGISTERED: 'not-registered', RATE_LIMITED: 'rate-limited', TOO_LARGE: 'too-large', TARGET_OFFLINE: 'target-offline', TARGET_UNSUPPORTED: 'target-unsupported', TARGET_TIMEOUT: 'target-timeout' })
  // The hub's wait for the peer: above void-server's 10 s plugin handler limit, below the sender's own wait
  assert.ok(fb.SEALED_DELIVERY_TIMEOUT_MS > 10000 && fb.SEALED_DELIVERY_TIMEOUT_MS < fb.SEALED_SEND_TIMEOUT_MS)
  assert.deepEqual(fb.sealedRequest('void-peer0002', SEALED_VECTORS.envelope, 'm-1'), SEALED_VECTORS.request('m-1'))

  const hub = await startRelayHub({ features: ['sealed'] })
  t.after(() => hub.close())
  const sender = await joinHub(t, hub, 'void-2f7b6559')
  const delivered = []
  await joinHub(t, hub, 'void-peer0002', { sealed: (from, envelope) => { delivered.push({ from, envelope }); return SEALED_VECTORS.answer } })
  assert.equal(sender.canSendSealed(), true)
  // Only the server that answers relay:sealed lists it when it registers
  const registrations = hub.received.filter(([event]) => event === 'relay:register').map(([, m]) => m)
  assert.deepEqual(registrations, [{ ...MANIFEST, serverId: 'void-2f7b6559' }, SEALED_VECTORS.registration])

  assert.deepEqual(await sender.sendSealed('void-peer0002', SEALED_VECTORS.envelope), { ok: true, answer: SEALED_VECTORS.answer })
  const [, request] = hub.received.find(([e]) => e === 'relay:sealed')
  assert.match(request.messageId, /^[0-9a-f-]{36}$/)
  assert.equal(JSON.stringify(request), JSON.stringify(SEALED_VECTORS.request(request.messageId)))
  assert.deepEqual(delivered, [{ from: 'void-2f7b6559', envelope: SEALED_VECTORS.envelope }])
})

test('the hub\'s refusals: before delivery they say why, after it the message is unconfirmed', async (t) => {
  const hub = await startRelayHub({ features: ['sealed'], deliveryTimeoutMs: 100 })
  t.after(() => hub.close())
  const sender = await joinHub(t, hub, 'void-2f7b6559')
  let slow = null
  await joinHub(t, hub, 'void-peer0002', { sealed: () => slow || SEALED_VECTORS.answer })
  await joinHub(t, hub, 'void-older003') // an older server: no relay:sealed listener, not advertised

  assert.deepEqual(await sender.sendSealed('void-absent00', SEALED_VECTORS.envelope), { ok: false, code: 'peer-offline', error: 'Target not connected' })
  assert.deepEqual(await sender.sendSealed('void-older003', SEALED_VECTORS.envelope), { ok: false, code: 'peer-unsupported', error: 'Target does not take sealed messages' })
  // Delivered, and the peer's handler takes longer than the hub waits: it may yet have been taken
  slow = new Promise(resolve => setTimeout(() => resolve(SEALED_VECTORS.answer), 400))
  assert.deepEqual(await sender.sendSealed('void-peer0002', SEALED_VECTORS.envelope), { ok: false, code: 'relay-unconfirmed', error: 'Target did not answer' })
  // A refusal this client does not know is not taken as "not delivered"
  sender.socket.emit = (event, payload, ack) => ack({ success: false, code: 'something-new', error: 'Hub trouble' })
  sender.socket.timeout = () => ({ emit: (event, payload, ack) => ack(null, { success: false, code: 'something-new', error: 'Hub trouble' }) })
  assert.deepEqual(await sender.sendSealed('void-peer0002', SEALED_VECTORS.envelope), { ok: false, code: 'relay-unconfirmed', error: 'Hub trouble' })
  // The hub holding this server to its limit: refused before delivery, so it can be sent again
  sender.socket.timeout = () => ({ emit: (event, payload, ack) => ack(null, { success: false, code: 'rate-limited', error: 'Slow down' }) })
  assert.deepEqual(await sender.sendSealed('void-peer0002', SEALED_VECTORS.envelope), { ok: false, code: 'relay-rate-limited', error: 'Slow down' })
})

test('an older hub is never sent relay:sealed: the send fails at once instead of waiting', async (t) => {
  const hub = await startRelayHub()
  t.after(() => hub.close())
  const client = await joinHub(t, hub, 'void-2f7b6559')
  assert.equal(client.canSendSealed(), false)
  const started = Date.now()
  assert.deepEqual(await client.sendSealed('void-peer0002', SEALED_VECTORS.envelope, { timeoutMs: 10_000 }),
    { ok: false, code: 'relay-unsupported', error: 'The relay hub cannot carry sealed messages' })
  assert.ok(Date.now() - started < 200)
  assert.equal(hub.received.some(([event]) => event === 'relay:sealed'), false)
})

test('a hub that never answers costs one timeout per send and leaves nothing waiting, even with no default limit', async (t) => {
  const hub = await startRelayHub({ features: ['sealed'], sealed: 'drop' })
  t.after(() => hub.close())
  // void-server's client waits as long as it takes for sign-in and registration (ackTimeoutMs 0)
  const client = await joinHub(t, hub, 'void-2f7b6559', { ackTimeoutMs: 0 })
  const sends = Array.from({ length: 50 }, () => client.sendSealed('void-peer0002', SEALED_VECTORS.envelope, { timeoutMs: 5 }))
  for (const result of await Promise.all(sends)) assert.deepEqual(result, { ok: false, code: 'relay-unconfirmed', error: 'The relay hub did not answer in time' })
  assert.equal(client.pendingAnswers.size, 0)
  assert.equal(Object.keys(client.socket.acks).length, 0) // socket.io's own acknowledgement callbacks

  // The connection ending while waiting: the hub may have delivered it
  const waiting = client.sendSealed('void-peer0002', SEALED_VECTORS.envelope, { timeoutMs: 10_000 })
  await until(() => hub.received.filter(([e]) => e === 'relay:sealed').length === 51)
  client.disconnect()
  assert.deepEqual(await waiting, { ok: false, code: 'relay-unconfirmed', error: 'The connection to the relay hub ended before it answered' })
  assert.deepEqual(await client.sendSealed('void-peer0002', SEALED_VECTORS.envelope), { ok: false, code: 'relay-down', error: 'Not connected to the relay hub' })
  assert.equal(client.canSendSealed(), false)
})

test('sealed sends are bounded, and what arrives is checked and rate-limited before the handler sees it', async (t) => {
  const hub = await startRelayHub({ features: ['sealed'] })
  t.after(() => hub.close())
  const client = await joinHub(t, hub, 'void-2f7b6559', { sealedRateLimit: { max: 3 } })
  assert.equal((await client.sendSealed('void-peer0002', { blob: 'x'.repeat(fb.MAX_SEALED_BYTES) })).code, 'too-large')
  assert.equal((await client.sendSealed('', SEALED_VECTORS.envelope)).code, 'invalid')

  const ack = (message) => new Promise(resolve => client.handleIncomingSealed(message, resolve))
  for (const bad of [null, {}, { from: 'void-x' }, { from: 'void-x', envelope: 'text' }, { from: 'void-x', envelope: [] }, { from: 7, envelope: {} }]) {
    assert.deepEqual(await ack(bad), { success: false, error: 'Malformed sealed message' }, JSON.stringify(bad))
  }
  assert.deepEqual(await ack({ from: 'void-x', envelope: {} }), { success: false, error: 'This server does not take sealed messages' })
  let opened = 0
  client.onSealed(() => { opened++; throw new Error('cannot open') })
  assert.deepEqual(await ack({ from: 'void-x', envelope: {} }), { success: false, error: 'cannot open' })
  assert.deepEqual(await ack({ from: 'void-x', envelope: {} }), { success: false, error: 'cannot open' })
  // The fourth from one sender in a window is refused before the handler opens it; another sender is not held up
  assert.deepEqual(await ack({ from: 'void-x', envelope: {} }), { success: false, code: 'rate-limited', error: 'Too many sealed messages. Please slow down.' })
  assert.equal(opened, 2)
  assert.deepEqual(await ack({ from: 'void-y', envelope: {} }), { success: false, error: 'cannot open' })
  client.refuseSender = (from) => (from === 'void-blocked' ? { success: false, error: 'Peer is blocked' } : null)
  assert.deepEqual(await ack({ from: 'void-blocked', envelope: {} }), { success: false, error: 'Peer is blocked' })
})
