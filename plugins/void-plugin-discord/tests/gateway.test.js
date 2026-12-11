// The gateway adapter against a fake WebSocket, fake timers and a fake fetch: no network.
const test = require('node:test')
const assert = require('node:assert/strict')
const { createGateway, normalizeMessage, INTENTS, GATEWAY_URL } = require('../server/gateway')

const TOKEN = 'MTAwMDAwMDAwMDAwMDAwMDAx.GabcDE.fakefakefakefakefakefakefakefakefake12'
const BOT = '300000000000000003'

class FakeSocket {
  static instances = []
  constructor (url) {
    this.url = url
    this.sent = []
    this.listeners = {}
    this.closedWith = null
    FakeSocket.instances.push(this)
  }

  addEventListener (type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn) }
  send (data) { this.sent.push(JSON.parse(data)) }
  close (code = 1000) {
    if (this.closedWith !== null) return
    this.closedWith = code
    this.emit('close', { code })
  }

  emit (type, event = {}) { (this.listeners[type] || []).forEach(fn => fn(event)) }
  open () { this.emit('open') }
  receive (payload) { this.emit('message', { data: JSON.stringify(payload) }) }
  serverClose (code) {
    this.closedWith = code
    this.emit('close', { code })
  }
}

const fakeTimers = () => {
  let t = 0
  let seq = 0
  const timers = new Map()
  return {
    setTimeout: (fn, ms) => { timers.set(++seq, { at: t + ms, fn }); return seq },
    clearTimeout: (id) => { timers.delete(id) },
    advance: (ms) => {
      const end = t + ms
      for (;;) {
        const next = [...timers.entries()].sort((a, b) => a[1].at - b[1].at)[0]
        if (!next || next[1].at > end) break
        timers.delete(next[0])
        t = next[1].at
        next[1].fn()
      }
      t = end
    },
    pending: () => timers.size
  }
}

const setup = (overrides = {}) => {
  FakeSocket.instances = []
  const timers = fakeTimers()
  const received = []
  const fetchCalls = []
  const gateway = createGateway({
    WebSocket: FakeSocket,
    fetch: overrides.fetch || (async (url, init) => { fetchCalls.push({ url, init }); return { ok: true, status: 200 } }),
    timers,
    random: () => 0.5,
    onMessage: async (m) => { received.push(m) },
    log: () => {},
    ...overrides.options
  })
  const socket = () => FakeSocket.instances.at(-1)
  return { gateway, timers, received, fetchCalls, socket }
}

const hello = (ws, interval = 40_000) => ws.receive({ op: 10, d: { heartbeat_interval: interval } })
const ready = (ws, seq = 1) => ws.receive({ op: 0, s: seq, t: 'READY', d: { session_id: 'sess-1', resume_gateway_url: 'wss://gateway-us-east1-b.discord.gg', user: { id: BOT, username: 'Helper' } } })

test('without a token nothing connects and the status says so', () => {
  const { gateway } = setup()
  gateway.connect('')
  assert.equal(FakeSocket.instances.length, 0)
  assert.deepEqual(gateway.status(), { state: 'disconnected', code: 'no_token', user: null, since: gateway.status().since })
  gateway.connect(null)
  assert.equal(FakeSocket.instances.length, 0)
})

test('without a WebSocket implementation the adapter reports it and does not throw', () => {
  const gateway = createGateway({ WebSocket: null, fetch: async () => ({}), timers: fakeTimers(), onMessage: async () => {}, log: () => {} })
  gateway.connect(TOKEN)
  assert.equal(gateway.status().state, 'failed')
  assert.equal(gateway.status().code, 'websocket_unavailable')
})

test('connect identifies with guild message intents only (no direct messages) and reaches connected on READY', () => {
  const { gateway, socket } = setup()
  gateway.connect(TOKEN)
  assert.equal(gateway.status().state, 'connecting')
  const ws = socket()
  assert.match(ws.url, /^wss:\/\/gateway\.discord\.gg\/\?v=10&encoding=json$/)
  ws.open()
  hello(ws)
  const identify = ws.sent.find(p => p.op === 2)
  assert.equal(identify.d.token, TOKEN)
  assert.equal(identify.d.intents, INTENTS)
  assert.equal(INTENTS & (1 << 12), 0, 'no DIRECT_MESSAGES intent')
  assert.equal(INTENTS & (1 << 15), 1 << 15, 'MESSAGE_CONTENT, to see names at the start of a message')
  ready(ws)
  const status = gateway.status()
  assert.equal(status.state, 'connected')
  assert.deepEqual(status.user, { id: BOT, name: 'Helper' })
  assert.doesNotMatch(JSON.stringify(status), /fakefake/, 'the token never appears in the status')
})

test('MESSAGE_CREATE reaches onMessage normalised; other events do not', async () => {
  const { gateway, socket, received } = setup()
  gateway.connect(TOKEN)
  const ws = socket()
  hello(ws)
  ready(ws)
  ws.receive({
    op: 0, s: 2, t: 'MESSAGE_CREATE',
    d: { id: '9', channel_id: '200000000000000002', guild_id: '100000000000000001', author: { id: '4', username: 'x' }, content: 'hi', mentions: [{ id: BOT }], referenced_message: { author: { id: BOT } } }
  })
  ws.receive({ op: 0, s: 3, t: 'TYPING_START', d: {} })
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(received, [{ id: '9', channelId: '200000000000000002', guildId: '100000000000000001', authorId: '4', authorIsBot: false, content: 'hi', mentions: [BOT], replyToAuthorId: BOT }])
})

test('normalizeMessage: DMs have no guild, webhooks count as bots, missing fields are safe', () => {
  assert.equal(normalizeMessage({ id: '1', channel_id: '2', author: { id: '3' } }).guildId, null)
  assert.equal(normalizeMessage({ id: '1', channel_id: '2', webhook_id: '7', author: { id: '3' } }).authorIsBot, true)
  assert.deepEqual(normalizeMessage({}), { id: null, channelId: null, guildId: null, authorId: null, authorIsBot: false, content: '', mentions: [], replyToAuthorId: null })
})

test('heartbeats carry the last sequence; a missed ACK reconnects and resumes', () => {
  const { gateway, socket, timers } = setup()
  gateway.connect(TOKEN)
  const ws = socket()
  hello(ws, 40_000)
  ready(ws, 5)
  timers.advance(20_000) // first beat after interval * random (0.5)
  assert.deepEqual(ws.sent.filter(p => p.op === 1).map(p => p.d), [5])
  ws.receive({ op: 11 })
  timers.advance(40_000)
  assert.equal(ws.sent.filter(p => p.op === 1).length, 2)
  timers.advance(40_000) // no ACK for the second beat: zombie connection
  assert.notEqual(ws.closedWith, null)
  assert.equal(gateway.status().state, 'reconnecting')
  timers.advance(60_000)
  const next = socket()
  assert.notEqual(next, ws)
  assert.equal(next.url, 'wss://gateway-us-east1-b.discord.gg/?v=10&encoding=json')
  hello(next)
  const resume = next.sent.find(p => p.op === 6)
  assert.deepEqual(resume.d, { token: TOKEN, session_id: 'sess-1', seq: 5 })
})

test('the server asking for a heartbeat gets one at once; op 7 reconnects', () => {
  const { gateway, socket, timers } = setup()
  gateway.connect(TOKEN)
  const ws = socket()
  hello(ws)
  ready(ws, 3)
  ws.receive({ op: 1 })
  assert.deepEqual(ws.sent.filter(p => p.op === 1).map(p => p.d), [3])
  ws.receive({ op: 7 })
  assert.equal(gateway.status().state, 'reconnecting')
  timers.advance(60_000)
  assert.equal(FakeSocket.instances.length, 2)
})

test('an invalid session that cannot resume identifies afresh', () => {
  const { gateway, socket, timers } = setup()
  gateway.connect(TOKEN)
  const ws = socket()
  hello(ws)
  ready(ws, 3)
  ws.receive({ op: 9, d: false })
  timers.advance(60_000)
  const next = socket()
  assert.match(next.url, /gateway\.discord\.gg/)
  hello(next)
  assert.ok(next.sent.some(p => p.op === 2))
  assert.ok(!next.sent.some(p => p.op === 6))
})

test('an authentication failure is fatal: no reconnect, code auth_failed', () => {
  const { gateway, socket, timers } = setup()
  gateway.connect(TOKEN)
  socket().serverClose(4004)
  timers.advance(10 * 60_000)
  assert.equal(FakeSocket.instances.length, 1)
  assert.equal(gateway.status().state, 'failed')
  assert.equal(gateway.status().code, 'auth_failed')
})

test('other closes reconnect with growing backoff', () => {
  const { gateway, socket, timers } = setup()
  gateway.connect(TOKEN)
  socket().serverClose(1006)
  timers.advance(999)
  assert.equal(FakeSocket.instances.length, 1)
  timers.advance(1)
  assert.equal(FakeSocket.instances.length, 2)
  socket().serverClose(1006)
  timers.advance(1999)
  assert.equal(FakeSocket.instances.length, 2)
  timers.advance(1)
  assert.equal(FakeSocket.instances.length, 3)
})

test('disconnect closes the socket, clears timers and stays down', () => {
  const { gateway, socket, timers } = setup()
  gateway.connect(TOKEN)
  const ws = socket()
  hello(ws)
  ready(ws)
  gateway.disconnect()
  assert.equal(ws.closedWith, 1000)
  assert.equal(gateway.status().state, 'disconnected')
  assert.equal(gateway.status().user, null)
  timers.advance(10 * 60_000)
  assert.equal(FakeSocket.instances.length, 1)
  assert.equal(timers.pending(), 0)
})

test('send posts to the channel with mentions disabled and a reply reference', async () => {
  const { gateway, fetchCalls } = setup()
  gateway.connect(TOKEN)
  const result = await gateway.send({ channelId: '200000000000000002', content: 'hello', replyTo: '900000000000000009' })
  assert.deepEqual(result, { sent: true })
  const [call] = fetchCalls
  assert.equal(call.url, 'https://discord.com/api/v10/channels/200000000000000002/messages')
  assert.equal(call.init.method, 'POST')
  assert.equal(call.init.headers.Authorization, `Bot ${TOKEN}`)
  assert.deepEqual(JSON.parse(call.init.body), {
    content: 'hello',
    allowed_mentions: { parse: [], replied_user: false },
    message_reference: { message_id: '900000000000000009', fail_if_not_exists: false }
  })
})

test('send refuses bad channel ids, needs a token, and turns HTTP failures into codes', async () => {
  const failing = setup({ fetch: async () => ({ ok: false, status: 403 }) })
  failing.gateway.connect(TOKEN)
  await assert.rejects(failing.gateway.send({ channelId: '../x', content: 'a' }), e => e.code === 'bad_channel')
  await assert.rejects(failing.gateway.send({ channelId: '200000000000000002', content: 'a' }), e => e.code === 'http_403')
  const none = setup()
  none.gateway.connect('')
  await assert.rejects(none.gateway.send({ channelId: '200000000000000002', content: 'a' }), e => e.code === 'no_token')
})

test('a resume URL that is not a Discord gateway host is ignored', () => {
  for (const url of ['wss://resume.example.test', 'ws://gateway.discord.gg', 'wss://discord.gg.example.test', 'wss://user@x.discord.gg', 'not a url']) {
    const { gateway, socket, timers } = setup()
    gateway.connect(TOKEN)
    hello(socket())
    socket().receive({ op: 0, s: 1, t: 'READY', d: { session_id: 's', resume_gateway_url: url, user: { id: BOT, username: 'Helper' } } })
    socket().receive({ op: 7 })
    timers.advance(60_000)
    assert.equal(socket().url, `${GATEWAY_URL}/?v=10&encoding=json`, url)
    gateway.disconnect()
  }
})
