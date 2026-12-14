// The `federation` plugin capability (server/services/plugin-api/plugin-federation.js) and the sealed-message path
// under it: two hand-built federation services with their own keys seal, open and answer each other's plugin
// messages over a fake wire (direct HTTP) and a fake relay hub. Nothing is contacted.
const { tmpDir } = require('./helpers/tmp-dir')
process.env.VOID_DATA_DIR = tmpDir('plugin-federation-')
process.env.NEO4J_URI = 'bolt://127.0.0.1:9'

const test = require('node:test')
const assert = require('node:assert/strict')
const nacl = require('tweetnacl')
const bs58Pkg = require('bs58')
const bs58 = bs58Pkg.default || bs58Pkg
const express = require('express')
const { FederationService } = require('../../server/services/federation/federation-service')
const { RelayClientService } = require('../../server/services/federation/relay-client-service')
const { openSecureMessage, sealReply } = require('../../server/services/federation/secure-message')
const { handleFederationMessage } = require('../../server/routes/federation/verify')
const { createFederationMessages, getFederationMessages, PLUGIN_MESSAGE, RESPONSE_TYPE, LIMITS } = require('../../server/services/plugin-api/plugin-federation')
const { buildPluginContext, CAPABILITIES } = require('../../server/plugin-loader')

const server = (serverId, customName) => {
  const keys = nacl.sign.keyPair()
  const service = new FederationService()
  service.identity = { serverId, publicKey: bs58.encode(keys.publicKey), secretKey: bs58.encode(keys.secretKey), ...(customName && { customName }) }
  service.savePeers = () => {}
  service.mirrorPeer = () => {}
  return service
}

// `a` knows `b` at a trust level, under an address or on the relay only
const knows = (a, b, trustLevel = 'verified', endpoint = `https://${b.identity.serverId}.example`) =>
  a.peers.set(b.identity.serverId, { serverId: b.identity.serverId, publicKey: b.identity.publicKey, endpoint, trustLevel, customName: b.identity.customName })

// Two servers whose registries answer each other over a fake /message route
const pair = ({ handlerTimeoutMs } = {}) => {
  test.mock.method(console, 'log', () => {})
  const a = server('void-aaaaaaa1', 'Alpha')
  const b = server('void-bbbbbbb2', 'Beta')
  knows(a, b)
  knows(b, a)
  const logs = []
  const registries = new Map()
  for (const s of [a, b]) {
    registries.set(s, createFederationMessages({ federation: () => s, isEnabled: () => true, isAllowed: () => true, log: (line) => logs.push(line), handlerTimeoutMs }))
  }
  // What /api/federation/message does: open, dispatch, answer sealed for the sender. `path.answer` stands for
  // whatever sits on the path and may change the answer on its way back.
  const wire = []
  const replies = []
  const path = { answer: (data) => data }
  const route = (from, to) => async (serverId, envelope) => {
    wire.push(JSON.parse(JSON.stringify(envelope)))
    const opened = openSecureMessage(to, envelope)
    if (!opened.ok) return { ok: false, status: opened.status, error: `HTTP ${opened.status}`, text: JSON.stringify({ success: false, error: opened.error }) }
    const response = await registries.get(to).dispatch(opened.message, opened.peer, { transport: 'direct' })
    const data = sealReply(to, opened.peer, envelope, response)
    replies.push(JSON.parse(JSON.stringify(data)))
    return { ok: true, status: 200, data: path.answer(data) }
  }
  a.deliverSealed = route(a, b)
  b.deliverSealed = route(b, a)
  return { a, b, regA: registries.get(a), regB: registries.get(b), wire, replies, path, logs }
}

test('the capability is known to the loader and doctor, and present only when declared', (t) => {
  assert.ok(CAPABILITIES.includes('federation'))
  assert.ok(require('../../scripts/doctor').CAPABILITIES.includes('federation'))
  const dataRoot = tmpDir('plugin-federation-ctx-', t)
  const federationMessages = createFederationMessages({ federation: () => null, isEnabled: () => false })
  const core = { dataRoot, express, federationMessages }
  const without = buildPluginContext({ manifest: { capabilities: ['broadcast'] }, pluginName: 'void-plugin-echo', mountPath: '/echo', core })
  assert.equal(without.services.federation, undefined)
  const withIt = buildPluginContext({ manifest: { capabilities: ['federation'] }, pluginName: 'void-plugin-echo', mountPath: '/echo', core })
  assert.deepEqual(Object.keys(withIt.services.federation).sort(), ['enabled', 'identity', 'limits', 'offMessage', 'onMessage', 'peers', 'send'])
})

test('a plugin message is sealed for the peer, opened there and answered by the plugin of the same short name', async () => {
  const { a, b, regA, regB, wire, replies } = pair()
  const echoA = regA.forPlugin('void-plugin-echo')
  const echoB = regB.forPlugin('void-plugin-echo')
  const seen = []
  echoB.onMessage('say', (payload, meta) => {
    seen.push({ payload, meta })
    return { heard: payload.text.length }
  })

  const result = await echoA.send(b.identity.serverId, 'say', { text: 'hello across' })
  assert.deepEqual(result, { ok: true, transport: 'direct', reply: { heard: 12 } })
  assert.equal(seen.length, 1)
  assert.deepEqual(seen[0].payload, { text: 'hello across' })
  assert.deepEqual(seen[0].meta.from, {
    serverId: a.identity.serverId, displayName: 'Alpha', trustLevel: 'verified', verified: true, publicKey: a.identity.publicKey, transport: 'direct'
  })
  assert.equal(seen[0].meta.transport, 'direct')
  assert.ok(Math.abs(Date.parse(seen[0].meta.sentAt) - Date.now()) < 5000)

  // What travelled is ciphertext signed by A: no plaintext, no plugin name, no kind
  assert.equal(wire.length, 1)
  assert.deepEqual(Object.keys(wire[0]).sort(), ['encrypted', 'fromServerId', 'signature'])
  const onWire = JSON.stringify(wire[0])
  for (const plain of ['hello across', 'echo', 'say', PLUGIN_MESSAGE]) assert.ok(!onWire.includes(plain), plain)
  assert.ok(a.verify(wire[0].encrypted, wire[0].signature, a.identity.publicKey))
  assert.equal(wire[0].encrypted.encoding, 'base64')
  // The answer came back sealed by B for A: no plaintext either
  assert.deepEqual(Object.keys(replies[0]).sort(), ['sealedResponse', 'success'])
  assert.equal(replies[0].sealedResponse.fromServerId, b.identity.serverId)
  assert.ok(!JSON.stringify(replies[0]).includes('heard'))
  // Only B can open it
  const third = server('void-ccccccc3')
  knows(third, a)
  assert.equal(openSecureMessage(third, wire[0]).ok, false)
})

test('the receiving side refuses a message that is not for a registered kind, too large, tampered, replayed or from a blocked peer', async () => {
  const { a, b, regA, regB, wire } = pair()
  const echoA = regA.forPlugin('void-plugin-echo')
  const echoB = regB.forPlugin('void-plugin-echo')
  echoB.onMessage('say', () => ({ ok: 1 }))

  assert.deepEqual(await echoA.send(b.identity.serverId, 'shout', { text: 'x' }), {
    ok: false, transport: 'direct', code: 'not-accepted', error: 'This server does not take echo.shout messages'
  })
  // Another plugin's name does not reach echo
  const otherA = regA.forPlugin('void-plugin-other')
  assert.equal((await otherA.send(b.identity.serverId, 'say', { text: 'x' })).code, 'not-accepted')

  // Too large is refused before sealing
  await assert.rejects(echoA.send(b.identity.serverId, 'say', { text: 'x'.repeat(LIMITS.maxPayloadBytes) }), { code: 'too-large' })
  await assert.rejects(echoA.send(b.identity.serverId, 'say', ['not', 'an', 'object']), { code: 'too-large' })
  await assert.rejects(echoA.send(b.identity.serverId, 'Bad Kind', {}), { code: 'invalid' })

  // Replay of a captured envelope
  await echoA.send(b.identity.serverId, 'say', { text: 'once' })
  const captured = wire.at(-1)
  assert.deepEqual(openSecureMessage(b, captured), { ok: false, status: 403, error: 'This signed request was already received: each is accepted once' })

  // Tampering breaks the signature; a forged sender is unknown or fails the key on record
  const tampered = { ...captured, encrypted: { ...captured.encrypted, nonce: Buffer.from(nacl.randomBytes(24)).toString('base64') } }
  assert.equal(openSecureMessage(b, tampered).status, 401)
  assert.equal(openSecureMessage(b, { ...captured, fromServerId: 'void-nobody00' }).status, 404)
  assert.equal(openSecureMessage(b, { ...captured, signature: 'not base58 0OIl' }).status, 400)

  // A peer B blocked is refused, and A hears why
  b.peers.get(a.identity.serverId).trustLevel = 'blocked'
  const blocked = await echoA.send(b.identity.serverId, 'say', { text: 'x' })
  assert.deepEqual([blocked.ok, blocked.code, blocked.error], [false, 'failed', 'Peer is blocked'])

  // A server that does not know A says so
  b.peers.delete(a.identity.serverId)
  const unknown = await echoA.send(b.identity.serverId, 'say', { text: 'x' })
  assert.deepEqual([unknown.code, unknown.error], ['unknown-to-peer', 'Unknown peer'])
})

test('send reports what stops it without contacting the peer', async () => {
  const { a, b, regA } = pair()
  const echoA = regA.forPlugin('void-plugin-echo')
  let delivered = 0
  a.deliverSealed = async () => { delivered++; return { ok: false, status: 0, error: 'fetch failed' } }

  assert.equal((await echoA.send('void-unknown01', 'say', { text: 'x' })).code, 'unknown-peer')
  a.peers.get(b.identity.serverId).trustLevel = 'blocked'
  assert.equal((await echoA.send(b.identity.serverId, 'say', { text: 'x' })).code, 'blocked')
  a.peers.get(b.identity.serverId).trustLevel = 'seen'
  delete a.peers.get(b.identity.serverId).publicKey
  assert.equal((await echoA.send(b.identity.serverId, 'say', { text: 'x' })).code, 'no-key')
  assert.equal(delivered, 0)
  knows(a, b, 'seen')
  assert.deepEqual(await echoA.send(b.identity.serverId, 'say', { text: 'x' }), { ok: false, transport: 'direct', code: 'unreachable', error: 'fetch failed' })
  assert.equal(delivered, 1)

  const off = createFederationMessages({ federation: () => a, isEnabled: () => false, log: () => {} }).forPlugin('void-plugin-echo')
  assert.equal((await off.send(b.identity.serverId, 'say', { text: 'x' })).code, 'federation-off')

  // A peer on an older release answers the envelope but not the plugin message
  a.deliverSealed = async () => ({ ok: true, status: 200, data: { success: true, response: { type: 'unknown', status: 'unrecognized_message_type' } } })
  assert.equal((await echoA.send(b.identity.serverId, 'say', { text: 'x' })).code, 'unsupported')
})

test('a handler that refuses, fails, is slow or answers too much is reported to the sender by code', async () => {
  const { b, regA, regB, logs } = pair({ handlerTimeoutMs: 50 })
  const echoA = regA.forPlugin('void-plugin-echo')
  const echoB = regB.forPlugin('void-plugin-echo')
  const refusal = Object.assign(new Error('Not taking messages from you'), { status: 403, code: 'not-allowed' })
  echoB.onMessage('refuse', () => { throw refusal })
  echoB.onMessage('crash', () => { throw new TypeError('secret detail') })
  echoB.onMessage('slow', () => new Promise(resolve => setTimeout(resolve, 500)))
  echoB.onMessage('big', () => ({ blob: 'x'.repeat(LIMITS.maxReplyBytes) }))
  echoB.onMessage('quiet', () => undefined)

  assert.deepEqual(await echoA.send(b.identity.serverId, 'refuse', {}), { ok: false, transport: 'direct', code: 'not-allowed', error: 'Not taking messages from you' })
  const crash = await echoA.send(b.identity.serverId, 'crash', {})
  assert.deepEqual([crash.code, crash.error], ['handler-error', 'echo.crash failed'])
  assert.ok(!logs.join('\n').includes('secret detail'))
  assert.equal((await echoA.send(b.identity.serverId, 'slow', {})).code, 'timeout')
  assert.deepEqual(await echoA.send(b.identity.serverId, 'big', {}), { ok: true, transport: 'direct', reply: null })
  assert.deepEqual(await echoA.send(b.identity.serverId, 'quiet', {}), { ok: true, transport: 'direct', reply: null })
})

test('registration is bounded, and an unloaded plugin neither sends nor answers', async () => {
  const { b, regA, regB } = pair()
  const echoB = regB.forPlugin('void-plugin-echo')
  assert.throws(() => echoB.onMessage('say', 'not a function'), { code: 'invalid' })
  for (let i = 0; i < LIMITS.maxKinds; i++) echoB.onMessage(`k${i}`, () => null)
  assert.throws(() => echoB.onMessage('one-more', () => null), /at most 10 kinds/)
  assert.deepEqual(regB.list(), [{ plugin: 'void-plugin-echo', short: 'echo', inTree: false, allowed: true, kinds: Array.from({ length: 10 }, (_, i) => `k${i}`).sort() }])

  const echoA = regA.forPlugin('void-plugin-echo')
  assert.equal((await echoA.send(b.identity.serverId, 'k1', {})).ok, true)
  regB.unregisterPlugin('void-plugin-echo')
  assert.equal((await echoA.send(b.identity.serverId, 'k1', {})).code, 'not-accepted')
  assert.throws(() => echoB.onMessage('k2', () => null), { code: 'not-loaded' })

  regA.unregisterPlugin('void-plugin-echo')
  await assert.rejects(echoA.send(b.identity.serverId, 'k1', {}), { code: 'not-loaded' })
  // A reload's entry is not removed by the unload of another plugin of a different name
  const reloaded = regA.forPlugin('void-plugin-echo')
  regA.unregisterPlugin('void-plugin-other')
  assert.equal(regA.list().length, 1)
  assert.equal(typeof reloaded.send, 'function')
})

test('identity and peers show a plugin only names, trust and keys, never blocked peers or addresses', () => {
  const { a, b, regA } = pair()
  knows(a, server('void-ddddddd4'), 'blocked')
  knows(a, server('void-eeeeeee5'), 'seen', 'relay://void-eeeeeee5')
  const echoA = regA.forPlugin('void-plugin-echo')
  assert.deepEqual(echoA.identity(), { serverId: a.identity.serverId, displayName: 'Alpha' })
  const peers = echoA.peers()
  assert.deepEqual(peers.map(p => [p.serverId, p.trustLevel, p.verified, p.transport]), [
    [b.identity.serverId, 'verified', true, 'direct'],
    ['void-eeeeeee5', 'seen', false, 'relay']
  ])
  assert.ok(!JSON.stringify(peers).includes('.example'))
})

test('the /message handler hands plugin messages to the shared registry', async (t) => {
  t.mock.method(console, 'log', () => {})
  const registry = getFederationMessages()
  t.after(() => registry.unregisterPlugin('void-plugin-echo'))
  const echo = registry.forPlugin('void-plugin-echo', { inTree: true })
  echo.onMessage('say', (payload, { from, transport }) => ({ from: from.serverId, transport, text: payload.text }))
  const peer = { serverId: 'void-peer0001', trustLevel: 'seen', publicKey: 'pk' }
  const message = { type: PLUGIN_MESSAGE, plugin: 'echo', kind: 'say', payload: { text: 'hi' }, timestamp: Date.now() }
  assert.deepEqual(await handleFederationMessage(message, peer, {}), {
    type: 'plugin_message_response', success: true, reply: { from: 'void-peer0001', transport: 'direct', text: 'hi' }
  })
  assert.equal((await handleFederationMessage({ ...message, plugin: '../x' }, peer, {})).code, 'invalid')
})

// The relay hub between two relay clients: it names the sender and hands back the receiver's answer
const hubBetween = (from, to) => ({
  emit: (event, envelope, ack) => {
    assert.equal(event, 'relay:message')
    to.relayClient.handleIncomingMessage({ from: from.identity.serverId, type: envelope.type, payload: envelope.payload }, (answer) => ack({ success: true, ack: answer }))
  }
})

const onRelay = (s) => {
  const relay = new RelayClientService()
  relay.federationService = s
  relay.isConnected = true
  relay.isAuthenticated = true
  s.relayClient = relay
  s.setupRelayMessageHandlers()
  return relay
}

test('a relay-only peer gets the same sealed envelope through the hub, which cannot read or re-address it', async (t) => {
  t.mock.method(console, 'log', () => {})
  const a = server('void-aaaaaaa1')
  const b = server('void-bbbbbbb2')
  knows(a, b, 'seen', `relay://${b.identity.serverId}`)
  knows(b, a, 'seen', `relay://${a.identity.serverId}`)
  const relayA = onRelay(a)
  onRelay(b)
  relayA.socket = hubBetween(a, b)

  const registry = getFederationMessages()
  t.after(() => registry.unregisterPlugin('void-plugin-echo'))
  registry.forPlugin('void-plugin-echo', { inTree: true }).onMessage('say', (payload, { from, transport }) => ({ from: from.serverId, transport }))
  const regA = createFederationMessages({ federation: () => a, isEnabled: () => true, isAllowed: () => true, log: () => {} })
  const echoA = regA.forPlugin('void-plugin-echo')

  // Not on the relay now: nothing is sent
  assert.deepEqual(await echoA.send(b.identity.serverId, 'say', {}), { ok: false, transport: 'relay', code: 'unreachable', error: 'The peer is not on the relay now' })
  relayA.connectedPeers.set(b.identity.serverId, {})
  assert.deepEqual(await echoA.send(b.identity.serverId, 'say', {}), { ok: true, transport: 'relay', reply: { from: a.identity.serverId, transport: 'relay' } })

  // The hub naming another sender than the one that sealed the envelope is refused
  const sealed = a.sealMessage(b.identity.serverId, { type: PLUGIN_MESSAGE, plugin: 'echo', kind: 'say', payload: {} })
  const ack = (envelope) => new Promise(resolve => b.relayClient.handleIncomingMessage(envelope, resolve))
  const third = server('void-ccccccc3')
  knows(b, third, 'seen')
  assert.deepEqual(await ack({ from: third.identity.serverId, type: 'sealed_message', payload: sealed.envelope }), {
    success: false, error: 'The sender the relay names did not seal this message'
  })
  // Only plugin messages travel sealed through the relay: a memory query keeps its own gate
  const query = a.sealMessage(b.identity.serverId, { type: 'memory_query', filters: {} })
  assert.deepEqual(await ack({ from: a.identity.serverId, type: 'sealed_message', payload: query.envelope }), {
    success: false, error: 'Only plugin messages travel through the relay'
  })
  // A blocked sender is refused by the relay client before the envelope is opened
  b.peers.get(a.identity.serverId).trustLevel = 'blocked'
  assert.deepEqual(await ack({ from: a.identity.serverId, type: 'sealed_message', payload: sealed.envelope }), { success: false, error: 'Peer is blocked' })
})

test('sendToPeer reports a relay that is down, refuses or does not answer', async (t) => {
  const relay = new RelayClientService()
  assert.deepEqual(await relay.sendToPeer('void-x', 'sealed_message', {}), { ok: false, status: 0, error: 'Not connected to the relay' })
  relay.isConnected = true
  relay.isAuthenticated = true
  relay.socket = { emit: (event, envelope, ack) => ack({ success: false, error: 'Target not connected' }) }
  assert.deepEqual(await relay.sendToPeer('void-x', 'sealed_message', {}), { ok: false, status: 0, error: 'Target not connected' })
  relay.socket = { emit: () => {} }
  assert.deepEqual(await relay.sendToPeer('void-x', 'sealed_message', {}, { timeout: 20 }), { ok: false, status: 0, error: 'The relay did not answer in time' })

  // Delivered: an addressed relay:message, answered with the peer's reply
  const sent = []
  relay.socket = { emit: (event, envelope, ack) => { sent.push({ event, envelope }); ack({ success: true, ack: { reply: 1 } }) } }
  assert.deepEqual(await relay.sendToPeer('void-x', 'sealed_message', { a: 1 }), { ok: true, status: 200, data: { reply: 1 } })
  assert.equal(sent[0].event, 'relay:message')
  assert.equal(sent[0].envelope.to, 'void-x')
  assert.deepEqual(sent[0].envelope.payload, { a: 1 })
})

test('only an answer sealed by the peer for this very message counts as delivered', async () => {
  const { a, b, regA, regB, path, replies } = pair()
  const echoA = regA.forPlugin('void-plugin-echo')
  regB.forPlugin('void-plugin-echo').onMessage('say', () => ({ fine: true }))
  const to = b.identity.serverId
  assert.equal((await echoA.send(to, 'say', {})).ok, true)

  const unconfirmed = (result) => assert.deepEqual([result.ok, result.code], [false, 'unconfirmed'])
  // Made up on the path, in the clear: a success, or a refusal
  path.answer = () => ({ success: true, response: { type: RESPONSE_TYPE, success: true, reply: { fine: false } } })
  unconfirmed(await echoA.send(to, 'say', {}))
  path.answer = () => ({ success: true, response: { type: RESPONSE_TYPE, success: false, code: 'not-accepted', error: 'no' } })
  unconfirmed(await echoA.send(to, 'say', {}))
  // B's genuine answer to an earlier message, passed off as the answer to this one
  const earlier = replies[0]
  path.answer = () => earlier
  unconfirmed(await echoA.send(to, 'say', {}))
  // An answer sealed by another server A knows, naming B
  const third = server('void-ccccccc3')
  knows(third, a)
  knows(a, third)
  path.answer = (data) => {
    const forged = third.sealMessage(a.identity.serverId, { type: RESPONSE_TYPE, success: true, inReplyTo: 'x' })
    return { success: true, sealedResponse: { ...forged.envelope, fromServerId: data.sealedResponse.fromServerId } }
  }
  unconfirmed(await echoA.send(to, 'say', {}))
  // A plugin message sealed base58, or another type sealed base64, is refused by the receiver
  path.answer = (data) => data
  const legacy = { ...a.sealMessage(to, { type: 'capability_check' }).envelope }
  assert.equal(openSecureMessage(b, legacy).ok, true)
  const wrongEncoding = a.encrypt({ type: PLUGIN_MESSAGE, plugin: 'echo', kind: 'say', payload: {}, from: a.identity.serverId, timestamp: Date.now() }, b.identity.publicKey)
  assert.deepEqual(openSecureMessage(b, { fromServerId: a.identity.serverId, encrypted: wrongEncoding, signature: a.sign(wrongEncoding) }),
    { ok: false, status: 400, error: 'Plugin messages are sealed base64, other messages base58' })
})

test('a payload at the full 32 KiB, multibyte text included, is sealed, opened and answered', async () => {
  const { b, regA, regB } = pair()
  const echoA = regA.forPlugin('void-plugin-echo')
  const got = []
  regB.forPlugin('void-plugin-echo').onMessage('say', (payload) => { got.push(payload.text); return { chars: [...payload.text].length } })
  const json = (text) => Buffer.byteLength(JSON.stringify({ text }))

  // CJK (3 bytes each) and astral emoji (4 bytes each) filled to exactly LIMITS.maxPayloadBytes
  for (const unit of ['\u5b57', '\u{1F30A}']) {
    let text = unit.repeat(Math.floor((LIMITS.maxPayloadBytes - json('')) / Buffer.byteLength(unit)))
    while (json(text + 'a') <= LIMITS.maxPayloadBytes) text += 'a'
    assert.equal(json(text), LIMITS.maxPayloadBytes)
    const started = Date.now()
    const result = await echoA.send(b.identity.serverId, 'say', { text })
    assert.equal(result.ok, true, result.error)
    assert.equal(got.at(-1), text)
    assert.ok(Date.now() - started < 1000, `sealing and opening ${LIMITS.maxPayloadBytes} bytes took ${Date.now() - started} ms`)
  }
  // One byte more is refused before anything is sealed
  await assert.rejects(echoA.send(b.identity.serverId, 'say', { text: 'a'.repeat(LIMITS.maxPayloadBytes) }), { code: 'too-large' })
})
