// The plugin entry and its owner routes end to end (express on loopback), with fake AI and secrets.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const express = require('express')
const { buildPluginContext } = require('../../../server/plugin-loader')
const { errorHandler } = require('../../../server/middleware/error-handler')
const plugin = require('..')

const TOKEN = 'MTAwMDAwMDAwMDAwMDAwMDAx.GabcDE.fakefakefakefakefakefakefakefakefake12'
const USER = '400000000000000004'

test.before(() => {
  globalThis.__realWebSocket = globalThis.WebSocket
  globalThis.WebSocket = class { constructor () { throw new Error('the real WebSocket must never be used in tests') } }
})
test.after(() => { globalThis.WebSocket = globalThis.__realWebSocket })

let server = null
let call = null
const audits = []
const secretValues = new Map()
let worker = null

test.before(async () => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'discord-routes-'))
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'manifest.json'), 'utf8'))
  const ctx = buildPluginContext({
    manifest,
    pluginName: 'void-plugin-discord',
    mountPath: '/discord',
    core: { dataRoot, express, audit: { record: (req, action, target, detail) => audits.push({ action, target, detail }) }, notifications: { notify: async () => null } }
  })
  ctx.guards.requireOwner = (req, res, next) => next()
  ctx.services.ai = {
    generate: async () => '{"allow": true, "reason_code": "ok"}',
    enforce: async (text) => ({ text, passed: true, outcome: 'clean', attempts: 0, ruleIds: [] }),
    templates: { list: () => [{ id: 'discord-presence', name: 'Discord Presence', description: 'Neutral' }], render: () => 'PERSONA' }
  }
  ctx.services.secrets = {
    get: async (name) => secretValues.get(name) ?? null,
    set: async (name, value) => { secretValues.set(name, value); return { name } },
    delete: async (name) => secretValues.delete(name),
    list: async () => [...secretValues.keys()].map(name => ({ name, description: '', createdAt: '', updatedAt: '' }))
  }
  const registered = {}
  ctx.services.worker = { register: (def) => Object.assign(registered, def), status: () => ({ state: 'running', lastErrorCode: null, restarts: 0 }) }

  const app = express()
  app.use(express.json())
  await plugin(app, ctx)
  app.use(errorHandler)
  worker = registered
  await worker.start({ signal: new AbortController().signal, fail: () => {}, log: () => {} })

  server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  const { port } = server.address()
  call = async (method, route, body) => {
    const res = await fetch(`http://127.0.0.1:${port}/api/discord${route}`, {
      method,
      headers: { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body)
    })
    return { status: res.status, body: await res.json().catch(() => null), text: '' }
  }
})

test.after(async () => {
  await worker.stop()
  await new Promise(resolve => server.close(resolve))
})

test('the plugin registers a worker with start and stop', () => {
  assert.equal(typeof worker.start, 'function')
  assert.equal(typeof worker.stop, 'function')
})

test('GET /status shows a disabled, disconnected dry-run bot with no token, and never a token field', async () => {
  const res = await call('GET', '/status')
  assert.equal(res.status, 200)
  assert.equal(res.body.success, true)
  assert.equal(res.body.tokenSet, false)
  assert.equal(res.body.connection.state, 'disconnected')
  assert.equal(res.body.connection.code, 'disabled')
  assert.equal(res.body.settings.dryRun, true)
  assert.equal(res.body.settings.enabled, false)
  assert.deepEqual(res.body.settings.channels, [])
  assert.equal(res.body.worker.state, 'running')
  assert.ok(res.body.rate.global)
  assert.equal('token' in res.body.settings, false)
})

test('PUT /token is write-only: validated, stored as a secret, never echoed', async () => {
  const bad = await call('PUT', '/token', { token: 'short' })
  assert.equal(bad.status, 400)
  assert.doesNotMatch(JSON.stringify(bad.body), /short/)
  const ok = await call('PUT', '/token', { token: TOKEN })
  assert.equal(ok.status, 200)
  assert.doesNotMatch(JSON.stringify(ok.body), /fakefake/)
  assert.equal(secretValues.get('DISCORD_BOT_TOKEN'), TOKEN)
  assert.equal((await call('GET', '/status')).body.tokenSet, true)
  assert.ok(audits.some(a => a.action === 'plugin.discord.token.set'))
  assert.doesNotMatch(JSON.stringify(audits), /fakefake/)

  const removed = await call('DELETE', '/token')
  assert.equal(removed.status, 200)
  assert.equal((await call('GET', '/status')).body.tokenSet, false)
})

test('PUT /settings validates, audits changed keys, and needs confirmLive to leave dry run', async () => {
  const bad = await call('PUT', '/settings', { channels: ['nope'] })
  assert.equal(bad.status, 400)
  assert.match(bad.body.error, /channels/)

  const ok = await call('PUT', '/settings', { guildId: '100000000000000001', channels: ['200000000000000002'], storeText: true })
  assert.equal(ok.status, 200)
  assert.deepEqual(ok.body.settings.channels, ['200000000000000002'])
  const entry = audits.find(a => a.action === 'plugin.discord.settings.update')
  assert.deepEqual(entry.detail.changed.sort(), ['channels', 'guildId', 'storeText'])

  const refused = await call('PUT', '/settings', { dryRun: false })
  assert.equal(refused.status, 400)
  assert.match(refused.body.error, /confirmLive/)
  const live = await call('PUT', '/settings', { dryRun: false, confirmLive: true })
  assert.equal(live.status, 200)
  assert.equal(live.body.settings.dryRun, false)
  assert.ok(audits.some(a => a.action === 'plugin.discord.live.enable'))
  const back = await call('PUT', '/settings', { dryRun: true })
  assert.equal(back.status, 200)
})

test('GET /templates lists the owner\'s templates', async () => {
  const res = await call('GET', '/templates')
  assert.deepEqual(res.body.templates, [{ id: 'discord-presence', name: 'Discord Presence', description: 'Neutral' }])
})

test('people: tiers are set by the owner only through PUT /people/:id, audited', async () => {
  assert.deepEqual((await call('GET', '/people')).body.people, [])
  assert.equal((await call('PUT', '/people/not-an-id', { tier: 'known' })).status, 400)
  assert.equal((await call('PUT', `/people/${USER}`, { tier: 'superuser' })).status, 400)
  assert.equal((await call('PUT', `/people/${USER}`, { tier: 'known', note: 'x'.repeat(300) })).status, 400)
  const ok = await call('PUT', `/people/${USER}`, { tier: 'blocked', note: 'spam' })
  assert.equal(ok.status, 200)
  const [person] = (await call('GET', '/people')).body.people
  assert.equal(person.id, USER)
  assert.equal(person.tier, 'blocked')
  assert.deepEqual(audits.find(a => a.action === 'plugin.discord.trust.set'), { action: 'plugin.discord.trust.set', target: USER, detail: { tier: 'blocked' } })
})

test('blocks, outbox and archive are readable; bad hashes are refused', async () => {
  assert.deepEqual((await call('GET', '/blocks')).body.blocks, [])
  assert.equal((await call('DELETE', '/blocks/xyz')).status, 400)
  assert.equal((await call('DELETE', '/blocks/0123456789abcdef')).status, 404)
  assert.deepEqual((await call('GET', '/outbox')).body.outbox, [])
  assert.equal((await call('DELETE', '/outbox')).status, 200)
  const archive = await call('GET', '/archive?limit=10')
  assert.equal(archive.status, 200)
  assert.ok(Array.isArray(archive.body.events))
  assert.equal((await call('GET', '/archive?limit=abc')).status, 400)
  for (const bad of ['0', '501', '1.5', '-1']) assert.equal((await call('GET', `/archive?limit=${bad}`)).status, 400, bad)
  assert.equal((await call('GET', '/archive?limit=500')).status, 200)
  assert.equal((await call('GET', '/archive')).status, 200)
})
