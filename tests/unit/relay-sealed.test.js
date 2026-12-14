// Sealed plugin messages through the relay hub (relay:sealed): two hand-built federation services, each with
// void-server's relay client signed in to the package's relay hub stub on a loopback port
// (packages/federation-bootstrap/tests/helpers/relay-hub.js). The hub routes envelopes it can neither read nor
// forge: a request or an answer it changes is refused or comes back unconfirmed. A hub without the feature is
// never sent one. Nothing but the stub is contacted; the wallet is a stand-in.
const { tmpDir } = require('./helpers/tmp-dir')
process.env.VOID_DATA_DIR = tmpDir('relay-sealed-')
process.env.NEO4J_URI = 'bolt://127.0.0.1:9'

const test = require('node:test')
const assert = require('node:assert/strict')
const nacl = require('tweetnacl')
const bs58 = require('bs58').default
const { startRelayHub } = require('../../packages/federation-bootstrap/tests/helpers/relay-hub')
const walletService = require('../../server/services/wallet/wallet-service')
const { RelayClientService } = require('../../server/services/federation/relay-client-service')
const { FederationService } = require('../../server/services/federation/federation-service')
const { createFederationMessages, getFederationMessages, PLUGIN_MESSAGE, RESPONSE_TYPE } = require('../../server/services/plugin-api/plugin-federation')

const wallet = nacl.sign.keyPair.fromSeed(Buffer.alloc(32, 9))
const WALLET = bs58.encode(wallet.publicKey)

const server = (serverId) => {
  const keys = nacl.sign.keyPair()
  const service = new FederationService()
  service.identity = { serverId, publicKey: bs58.encode(keys.publicKey), secretKey: bs58.encode(keys.secretKey) }
  service.savePeers = () => {}
  service.mirrorPeer = () => {}
  service.addPeer = () => {} // the hub's peer notices are not under test here
  service.getManifest = () => ({ serverId, publicKey: service.identity.publicKey, version: '0.19.0', capabilities: [], plugins: [] })
  return service
}

// `a` knows `b` only through the relay, at a trust level
const knowsOnRelay = (a, b, trustLevel = 'seen') =>
  a.peers.set(b.identity.serverId, { serverId: b.identity.serverId, publicKey: b.identity.publicKey, endpoint: `relay://${b.identity.serverId}`, trustLevel })

// Signs `s` in to the hub with void-server's relay client and resolves once it has registered; an `older` server
// has no relay:sealed handler, so it does not list the feature when it registers
const onHub = async (t, s, { older = false } = {}) => {
  const client = new RelayClientService()
  s.relayClient = client
  if (!older) s.setupRelayMessageHandlers()
  // void-server's client tells the page, not listeners, that it registered
  const onRegistered = client.onRegistered.bind(client)
  const registered = new Promise(resolve => { client.onRegistered = (...args) => { onRegistered(...args); resolve() } })
  client.initialize(s)
  t.after(() => client.disconnect())
  await registered
  return client
}

// A hub (with `options`) and two servers on it that know each other through it only, with the echo plugin:
// B answers through the shared registry (where the /message route and the relay hand plugin messages), A sends
// through a registry of its own. The echo handler takes `waitMs` before it answers.
async function setup (t, { olderPeer = false, ...options } = {}) {
  for (const method of ['log', 'error']) t.mock.method(console, method, () => {})
  t.mock.method(walletService, 'getWalletGroups', () => [{ name: 'Main', addresses: [{ publicKey: WALLET, label: 'Main' }] }])
  t.mock.method(walletService, 'signMessage', (publicKey, message) => ({ success: true, publicKey, message, signature: bs58.encode(nacl.sign.detached(Buffer.from(message, 'utf8'), wallet.secretKey)) }))
  const hub = await startRelayHub(options)
  t.after(() => hub.close())
  process.env.RELAY_URL = hub.url
  t.after(() => { delete process.env.RELAY_URL })

  const a = server('void-aaaa0001')
  const b = server('void-bbbb0002')
  knowsOnRelay(a, b)
  knowsOnRelay(b, a)
  const relayA = await onHub(t, a)
  const relayB = await onHub(t, b, { older: olderPeer })
  relayA.connectedPeers.set(b.identity.serverId, {}) // as the hub would announce B

  const heard = []
  const shared = getFederationMessages()
  t.after(() => shared.unregisterPlugin('void-plugin-echo'))
  shared.forPlugin('void-plugin-echo', { inTree: true }).onMessage('say', async (payload, { from, transport }) => {
    heard.push(payload)
    if (payload.waitMs) await new Promise(resolve => setTimeout(resolve, payload.waitMs))
    return { from: from.serverId, transport }
  })
  const echoA = createFederationMessages({ federation: () => a, isEnabled: () => true, isAllowed: () => true, log: () => {} }).forPlugin('void-plugin-echo')
  const send = (payload = { text: 'across the hub' }, options) => echoA.send(b.identity.serverId, 'say', payload, options)
  return { hub, a, b, relayA, relayB, heard, send }
}

const { openReply } = require('../../server/services/federation/secure-message')

const sealedFrames = (hub) => hub.received.filter(([event]) => event === 'relay:sealed').map(([, frame]) => frame)

test('a relay-only peer gets the sealed envelope through the hub and answers sealed; the hub sees only ciphertext', async (t) => {
  const { hub, a, b, heard, send } = await setup(t, { features: ['sealed'] })
  assert.deepEqual(await send(), { ok: true, transport: 'relay', reply: { from: a.identity.serverId, transport: 'relay' } })
  assert.deepEqual(heard, [{ text: 'across the hub' }])

  const [frame] = sealedFrames(hub)
  assert.deepEqual(Object.keys(frame), ['to', 'envelope', 'messageId'])
  assert.equal(frame.to, b.identity.serverId)
  assert.deepEqual(Object.keys(frame.envelope), ['fromServerId', 'encrypted', 'signature'])
  assert.equal(frame.envelope.encrypted.encoding, 'base64')
  for (const plain of ['across the hub', 'echo', 'say', PLUGIN_MESSAGE]) assert.ok(!JSON.stringify(frame).includes(plain), plain)
})

test('a hub that changes the request, names another sender or makes up the answer gets nothing past either side', async (t) => {
  const tamper = {}
  const { b, heard, send } = await setup(t, { features: ['sealed'], tamper })
  const unconfirmed = (result) => assert.deepEqual([result.ok, result.transport, result.code], [false, 'relay', 'unconfirmed'])

  // A changed ciphertext fails the signature at B; B's refusal is not sealed, so A cannot count it as anything
  tamper.request = (delivered) => {
    const c = delivered.envelope.encrypted.ciphertext
    return { ...delivered, envelope: { ...delivered.envelope, encrypted: { ...delivered.envelope.encrypted, ciphertext: (c[0] === 'A' ? 'B' : 'A') + c.slice(1) } } }
  }
  unconfirmed(await send())
  // The hub naming another server it knows as the sender
  const third = server('void-cccc0003')
  knowsOnRelay(b, third)
  tamper.request = (delivered) => ({ ...delivered, from: third.identity.serverId })
  unconfirmed(await send())
  assert.deepEqual(heard, [])

  // B hears the genuine message, but the hub replaces the sealed answer: in the clear, or B's answer to the
  // earlier message
  delete tamper.request
  tamper.answer = () => ({ success: true, response: { type: RESPONSE_TYPE, success: true, reply: { from: 'the hub' } } })
  unconfirmed(await send())
  const kept = []
  let replay = null
  tamper.answer = (answer) => { kept.push(answer); return replay || answer }
  assert.equal((await send()).ok, true)
  replay = kept[0]
  unconfirmed(await send())
  assert.equal(heard.length, 3)
})

test('an older hub is never sent a sealed message: the send fails at once with relay-unsupported', async (t) => {
  const { hub, relayA, send } = await setup(t)
  assert.equal(relayA.canSendSealed(), false)
  const started = Date.now()
  assert.deepEqual(await send(undefined, { timeoutMs: 30_000 }), {
    ok: false, transport: 'relay', code: 'relay-unsupported', error: 'The relay hub cannot carry sealed messages'
  })
  assert.ok(Date.now() - started < 500)
  assert.deepEqual(sealedFrames(hub), [])
})

test('a peer that takes longer than the hub waits for it: delivered, so unconfirmed rather than failed', async (t) => {
  const { heard, send } = await setup(t, { features: ['sealed'], deliveryTimeoutMs: 100 })
  assert.deepEqual(await send({ text: 'slow', waitMs: 400 }), { ok: false, transport: 'relay', code: 'unconfirmed', error: 'Target did not answer' })
  assert.deepEqual(heard, [{ text: 'slow', waitMs: 400 }])
})

test('a peer on an older release is refused by the hub before anything is delivered: unsupported', async (t) => {
  const { hub, a, b, heard, send } = await setup(t, { features: ['sealed'], olderPeer: true })
  const listed = Object.fromEntries(hub.received.filter(([event]) => event === 'relay:register').map(([, m]) => [m.serverId, m.relayFeatures]))
  assert.deepEqual(listed, { [a.identity.serverId]: ['sealed'], [b.identity.serverId]: undefined })
  assert.deepEqual(await send(), { ok: false, transport: 'relay', code: 'unsupported', error: 'Target does not take sealed messages' })
  assert.deepEqual(heard, [])
})

test('a sealed message from an older sender (relay:message sealed_message) gets an answer it reads as unsupported', async (t) => {
  const { a, b, relayB, heard } = await setup(t, { features: ['sealed'] })
  const sealed = a.sealMessage(b.identity.serverId, { type: PLUGIN_MESSAGE, plugin: 'echo', kind: 'say', payload: {} })
  const answer = await new Promise(resolve => relayB.handleIncomingMessage({ from: a.identity.serverId, type: 'sealed_message', payload: sealed.envelope }, resolve))
  // The older sender's relay client hands back the acknowledgement as the answer to open
  assert.equal(openReply(a, b.identity.serverId, sealed.envelope.encrypted.nonce, answer).code, 'unsupported')
  assert.deepEqual(heard, [])
})

test('sealed messages through the relay are held to the federation rate limit per sender, before they are opened', async (t) => {
  const { a, b, relayB } = await setup(t, { features: ['sealed'] })
  const { FEDERATION_RATE_LIMIT } = require('../../server/routes/federation/rate-limits')
  const opened = t.mock.method(b, 'receiveRelayedSealed', () => ({ success: true }))
  const ack = (from) => new Promise(resolve => relayB.handleIncomingSealed({ from, envelope: {} }, resolve))
  for (let i = 0; i < FEDERATION_RATE_LIMIT.max; i++) assert.deepEqual(await ack(a.identity.serverId), { success: true })
  assert.equal((await ack(a.identity.serverId)).code, 'rate-limited')
  assert.equal(opened.mock.callCount(), FEDERATION_RATE_LIMIT.max)
  assert.deepEqual(await ack('void-other0009'), { success: true })
})

test('a hub that takes a sealed message and never answers costs one timeout, reported as unconfirmed', async (t) => {
  const { hub, send } = await setup(t, { features: ['sealed'], sealed: 'drop' })
  const started = Date.now()
  assert.deepEqual(await send(undefined, { timeoutMs: 1000 }), {
    ok: false, transport: 'relay', code: 'unconfirmed', error: 'The relay hub did not answer in time'
  })
  assert.ok(Date.now() - started < 3000)
  assert.equal(sealedFrames(hub).length, 1)
})

test('through the relay only plugin messages open, and a blocked sender is refused before anything opens', async (t) => {
  const { a, b, relayB } = await setup(t, { features: ['sealed'] })
  const ack = (from, envelope) => new Promise(resolve => relayB.handleIncomingSealed({ from, envelope }, resolve))
  const query = a.sealMessage(b.identity.serverId, { type: 'memory_query', filters: {} })
  assert.deepEqual(await ack(a.identity.serverId, query.envelope), { success: false, error: 'Only plugin messages travel through the relay' })
  const sealed = a.sealMessage(b.identity.serverId, { type: PLUGIN_MESSAGE, plugin: 'echo', kind: 'say', payload: {} })
  b.peers.get(a.identity.serverId).trustLevel = 'blocked'
  assert.deepEqual(await ack(a.identity.serverId, sealed.envelope), { success: false, error: 'Peer is blocked' })
})
