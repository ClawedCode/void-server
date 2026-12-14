// The runtime (worker start/stop/reload, settings, token, outbox, people) with a fake socket, fake fetch
// and fake AI. A throwing global WebSocket makes sure nothing reaches the real one.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const express = require('express')
const { buildPluginContext } = require('../../../server/plugin-loader')
const { createRuntime, TOKEN_SECRET } = require('../server/runtime')

const TOKEN = 'MTAwMDAwMDAwMDAwMDAwMDAx.GabcDE.fakefakefakefakefakefakefakefakefake12'
const GUILD = '100000000000000001'
const CH = '200000000000000002'
const BOT = '300000000000000003'
const USER = '400000000000000004'

test.before(() => {
  globalThis.__realWebSocket = globalThis.WebSocket
  globalThis.WebSocket = class { constructor () { throw new Error('the real WebSocket must never be used in tests') } }
})
test.after(() => { globalThis.WebSocket = globalThis.__realWebSocket })

class FakeSocket {
  static instances = []
  constructor (url) { this.url = url; this.sent = []; this.listeners = {}; FakeSocket.instances.push(this) }
  addEventListener (type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn) }
  send (data) { this.sent.push(JSON.parse(data)) }
  close (code = 1000) { this.closedWith = code; (this.listeners.close || []).forEach(fn => fn({ code })) }
  receive (payload) { (this.listeners.message || []).forEach(fn => fn({ data: JSON.stringify(payload) })) }
}

const fakeSecrets = () => {
  const values = new Map()
  return {
    values,
    get: async (name) => values.get(name) ?? null,
    set: async (name, value) => { values.set(name, value); return { name } },
    delete: async (name) => values.delete(name),
    list: async () => [...values.keys()].map(name => ({ name }))
  }
}

const fakeAi = () => ({
  generate: async (prompt, { system }) => (system.includes('safety classifier') ? '{"allow": true, "reason_code": "ok"}' : 'Hello there.'),
  enforce: async (text) => ({ text, passed: true, outcome: 'clean', attempts: 0, ruleIds: [] }),
  templates: { list: () => [], render: () => 'PERSONA' }
})

const setup = async (t) => {
  FakeSocket.instances = []
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'discord-runtime-'))
  const ctx = buildPluginContext({ manifest: { capabilities: ['ai', 'secrets', 'notify', 'worker'] }, pluginName: 'void-plugin-discord', mountPath: '/discord', core: { dataRoot, express } })
  const fetchCalls = []
  const secrets = fakeSecrets()
  const notes = []
  const lines = []
  const runtime = await createRuntime({
    dataDir: ctx.dataDir,
    mountPath: ctx.mountPath,
    lib: ctx.lib,
    ai: fakeAi(),
    secrets,
    notify: async (n) => { notes.push(n) },
    log: { info: (l) => lines.push(l), warn: (l) => lines.push(l), error: (l) => lines.push(l) },
    WebSocket: FakeSocket,
    fetch: async (url, init) => { fetchCalls.push({ url, init }); return { ok: true, status: 200 } },
    tickMs: 60 * 60_000
  })
  t.after(() => runtime.stop())
  return { ctx, runtime, secrets, fetchCalls, notes, lines, socket: () => FakeSocket.instances.at(-1) }
}

const connectFake = (ws) => {
  ws.receive({ op: 10, d: { heartbeat_interval: 40_000 } })
  ws.receive({ op: 0, s: 1, t: 'READY', d: { session_id: 's', resume_gateway_url: 'wss://resume.example.test', user: { id: BOT, username: 'Helper' } } })
}

const addressed = (id = '900000000000000001') => ({
  op: 0, s: 2, t: 'MESSAGE_CREATE',
  d: { id, channel_id: CH, guild_id: GUILD, author: { id: USER }, content: `<@${BOT}> hi`, mentions: [{ id: BOT }] }
})

// Waits (up to 5 s) for the async message pipeline to reach a condition, instead of a fixed delay
const until = async (condition) => {
  for (const end = Date.now() + 5000; !condition();) {
    if (Date.now() > end) throw new Error('timed out waiting for the message pipeline')
    await new Promise(resolve => setTimeout(resolve, 5))
  }
}

test('defaults: disabled, dry run, nothing connects even when started', async (t) => {
  const { runtime } = await setup(t)
  await runtime.start({ signal: new AbortController().signal, fail: () => {} })
  assert.equal(FakeSocket.instances.length, 0)
  assert.deepEqual(runtime.connection(), { state: 'disconnected', code: 'disabled', user: null })
  const settings = runtime.settings()
  assert.equal(settings.enabled, false)
  assert.equal(settings.dryRun, true)
})

test('enabled without a token stays disconnected and says why', async (t) => {
  const { runtime } = await setup(t)
  await runtime.start({ signal: new AbortController().signal, fail: () => {} })
  await runtime.updateSettings({ enabled: true })
  assert.equal(FakeSocket.instances.length, 0)
  assert.equal(runtime.connection().state, 'disconnected')
  assert.equal(runtime.connection().code, 'no_token')
  assert.equal(await runtime.tokenSet(), false)
})

test('a token in the secrets store connects; the token never shows in status, settings or logs', async (t) => {
  const { runtime, secrets, socket, lines } = await setup(t)
  await runtime.start({ signal: new AbortController().signal, fail: () => {} })
  await runtime.updateSettings({ enabled: true, guildId: GUILD, channels: [CH] })
  await runtime.setToken(TOKEN)
  assert.equal(secrets.values.get(TOKEN_SECRET), TOKEN)
  const ws = socket()
  connectFake(ws)
  assert.equal(ws.sent.find(p => p.op === 2).d.token, TOKEN)
  assert.equal(runtime.connection().state, 'connected')
  assert.equal(await runtime.tokenSet(), true)
  const visible = JSON.stringify({ c: runtime.connection(), s: runtime.settings(), lines, file: fs.readFileSync(path.join(runtime.dataDir, 'settings.json'), 'utf8') })
  assert.doesNotMatch(visible, /fakefake/)
})

test('in dry run a reply lands in the outbox and nothing is posted to Discord', async (t) => {
  const { runtime, socket, fetchCalls } = await setup(t)
  await runtime.start({ signal: new AbortController().signal, fail: () => {} })
  await runtime.updateSettings({ enabled: true, guildId: GUILD, channels: [CH] })
  await runtime.setToken(TOKEN)
  connectFake(socket())
  socket().receive(addressed())
  await until(() => runtime.outbox().length === 1)
  assert.equal(runtime.outbox()[0].message.content, 'Hello there.')
  assert.deepEqual(fetchCalls, [])
  runtime.clearOutbox()
  assert.deepEqual(runtime.outbox(), [])
})

test('going live swaps in the live sender; going back to dry run swaps it out', async (t) => {
  const { runtime, socket, fetchCalls } = await setup(t)
  await runtime.start({ signal: new AbortController().signal, fail: () => {} })
  await runtime.updateSettings({ enabled: true, guildId: GUILD, channels: [CH], dryRun: false })
  await runtime.setToken(TOKEN)
  connectFake(socket())
  socket().receive(addressed('900000000000000002'))
  await until(() => fetchCalls.length === 1)
  assert.match(fetchCalls[0].url, new RegExp(`/channels/${CH}/messages$`))

  await runtime.updateSettings({ dryRun: true })
  socket().receive(addressed('900000000000000003'))
  await until(() => runtime.outbox().length === 1)
  assert.equal(fetchCalls.length, 1)
})

test('disabling, deleting the token and stopping all disconnect', async (t) => {
  const { runtime, socket } = await setup(t)
  await runtime.start({ signal: new AbortController().signal, fail: () => {} })
  await runtime.updateSettings({ enabled: true })
  await runtime.setToken(TOKEN)
  connectFake(socket())
  await runtime.updateSettings({ enabled: false })
  assert.equal(socket().closedWith, 1000)
  assert.equal(runtime.connection().code, 'disabled')

  await runtime.updateSettings({ enabled: true })
  connectFake(socket())
  await runtime.deleteToken()
  assert.equal(runtime.connection().code, 'no_token')

  await runtime.setToken(TOKEN)
  await runtime.stop()
  assert.equal(runtime.connection().state, 'stopped')
})

test('settings changes while the worker is not running are saved but connect nothing', async (t) => {
  const { runtime } = await setup(t)
  await runtime.updateSettings({ enabled: true })
  await runtime.setToken(TOKEN)
  assert.equal(FakeSocket.instances.length, 0)
  assert.deepEqual(runtime.connection(), { state: 'stopped', code: 'worker_not_running', user: null })
})

test('people merge who was seen with their trust records; tiers and blocks are operator actions', async (t) => {
  const { ctx, runtime, socket } = await setup(t)
  await runtime.start({ signal: new AbortController().signal, fail: () => {} })
  await runtime.updateSettings({ enabled: true, guildId: GUILD, channels: [CH] })
  await runtime.setToken(TOKEN)
  connectFake(socket())
  socket().receive(addressed('900000000000000004'))
  await until(() => runtime.outbox().length === 1)
  const [person] = await runtime.people()
  assert.equal(person.id, USER)
  assert.equal(person.tier, 'unknown')
  assert.equal(person.posture, 'neutral')
  assert.equal(person.messages, 1)

  await runtime.setPerson(USER, { tier: 'trusted', note: 'organiser' })
  const [updated] = await runtime.people()
  assert.equal(updated.tier, 'trusted')
  assert.equal(updated.note, 'organiser')
  assert.equal(updated.posture, 'warm')

  const { hash } = await ctx.lib.agentSafety.createTrustStore({ file: 'trust.json' }).operator.blockText('some spam text here', { kind: 'shape' })
  assert.deepEqual((await runtime.blocks()).map(b => b.hash), [hash])
  assert.equal(await runtime.unblock(hash), true)
  assert.deepEqual(await runtime.blocks(), [])
})

test('an unexpected failure while handling a message is a worker crash', async (t) => {
  const { runtime, socket } = await setup(t)
  const failures = []
  await runtime.start({ signal: new AbortController().signal, fail: (err) => failures.push(err) })
  await runtime.updateSettings({ enabled: true, guildId: GUILD, channels: [CH] })
  await runtime.setToken(TOKEN)
  connectFake(socket())
  fs.rmSync(runtime.dataDir, { recursive: true, force: true })
  fs.writeFileSync(runtime.dataDir, 'not a directory')
  socket().receive(addressed('900000000000000005'))
  await until(() => failures.length > 0)
  assert.equal(failures.length, 1)
})

test('a corrupt settings file falls back to the safe defaults', async () => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'discord-runtime-'))
  const ctx = buildPluginContext({ manifest: {}, pluginName: 'void-plugin-discord', mountPath: '/discord', core: { dataRoot, express } })
  fs.writeFileSync(path.join(ctx.dataDir, 'settings.json'), '{ broken')
  const lines = []
  const runtime = await createRuntime({ dataDir: ctx.dataDir, mountPath: '/discord', lib: ctx.lib, ai: fakeAi(), secrets: fakeSecrets(), log: { info: () => {}, warn: (l) => lines.push(l), error: () => {} }, WebSocket: FakeSocket, fetch: async () => ({ ok: true }) })
  assert.equal(runtime.settings().enabled, false)
  assert.ok(lines.some(l => /settings/i.test(l)))
})

test('a live-code session is announced only when switched on, running and in an allowlisted channel', async (t) => {
  const { runtime } = await setup(t)
  const session = { sessionId: 's1', title: 'Shader   jam', openedAt: '2026-01-01T00:00:00.000Z' }
  const codes = async () => (await runtime.archive.recent({ code: 'announce' })).map(e => e.code)

  await runtime.announceSession(session)
  await runtime.start({ signal: new AbortController().signal, fail: () => {} })
  await runtime.updateSettings({ announce: { livecode: true } })
  await runtime.announceSession(session)
  await runtime.updateSettings({ enabled: true, guildId: GUILD, channels: [CH], announce: { channelId: '200000000000000009' } })
  await runtime.announceSession(session)
  assert.deepEqual(await codes(), ['announce.skip.not-allowlisted', 'announce.skip.stopped', 'announce.skip.off'])
  assert.equal(runtime.outbox().length, 0)

  // Dry run (the default): the line goes to the outbox, never to Discord
  await runtime.updateSettings({ announce: { channelId: CH } })
  await runtime.announceSession(session)
  assert.equal((await codes())[0], 'announce.sent')
  assert.deepEqual(runtime.outbox().map(({ message }) => [message.channelId, message.content]), [[CH, '🔴 Live coding now: Shader jam']])
  const [sent] = await runtime.archive.recent({ code: 'announce.sent' })
  assert.equal(sent.dryRun, true)
  assert.equal(sent.replyText, undefined, 'no text archived unless storeText is on')
  assert.match(runtime.settings().announce.channelId, /^\d+$/)
  assert.match((await runtime.updateSettings({ announce: { channelId: 'general' } })).error, /announce.channelId/)
})
