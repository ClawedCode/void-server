// What the live-code plugin shares: chat context while a session is live, the session-opened bus event, and quote
// cards of approved suggestions through cards.render, with the real loader context, bus and chat context registry.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')
const express = require('express')
const { buildPluginContext } = require('../../../server/plugin-loader')
const { errorHandler } = require('../../../server/middleware/error-handler')
const { createSlotQueueStore } = require('../../../server/services/slot-queue-store')
const { createPluginBus } = require('../../../server/services/plugin-api/plugin-bus')
const { createChatContextRegistry } = require('../../../server/services/plugin-api/plugin-chat-context')
const { tmpDir } = require('../../../tests/unit/helpers/tmp-dir')
const { mountLivecode } = require('../server')

const ADMIN = 'livecode-connections-test-token'
const MANIFEST = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'manifest.json'), 'utf8'))

async function setup (t) {
  const saved = process.env.ADMIN_TOKEN
  process.env.ADMIN_TOKEN = ADMIN
  t.after(() => { process.env.ADMIN_TOKEN = saved })
  const dataRoot = tmpDir('livecode-connections-', t)
  const bus = createPluginBus({ log: () => {} })
  const chatContext = createChatContextRegistry()
  const audits = []
  const ctx = buildPluginContext({
    manifest: MANIFEST,
    pluginName: 'void-plugin-livecode',
    mountPath: '/livecode',
    inTree: true,
    core: {
      dataRoot,
      express,
      bus,
      chatContext,
      queues: createSlotQueueStore({ dir: path.join(dataRoot, 'queues') }),
      audit: { record: (req, action, target, detail) => audits.push({ action, target, detail }) }
    }
  })
  ctx.log = { info: () => {}, warn: () => {}, error: () => {} }
  const app = express()
  app.use(express.json())
  mountLivecode(app, ctx)
  app.use(errorHandler)
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve) }))
  const base = `http://127.0.0.1:${server.address().port}/api/livecode`
  const call = async (method, route, body) => {
    const res = await fetch(`${base}${route}`, {
      method,
      headers: { authorization: `Bearer ${ADMIN}`, ...(body !== undefined && { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body)
    })
    return { status: res.status, body: await res.json() }
  }
  const [provider] = chatContext.providers()
  const context = () => provider.provide({ message: 'hi', chat: { id: 'c' }, maxTokens: provider.maxTokens, signal: new AbortController().signal })
  // A suggestion approved through the routes: open suggestions, submit through the store, approve
  const approveOne = async (text) => {
    const store = require('../server/store').createStore({ file: path.join(dataRoot, 'void-plugin-livecode', 'state.json'), lib: ctx.lib })
    const item = await store.submit({ text, name: 'viewer', signals: [], submitter: 'sub1', ipHash: 'h', issuedAt: 0 })
    const res = await call('POST', `/suggestions/${item.id}/approve`, {})
    assert.equal(res.status, 200, JSON.stringify(res.body))
    return item.id
  }
  return { bus, chatContext, provider, context, call, approveOne, audits }
}

test('chat context: nothing without a live session, then the session and approved suggestions', async (t) => {
  const { provider, context, call, approveOne } = await setup(t)
  assert.equal(provider.plugin, 'void-plugin-livecode')
  assert.equal(provider.id, 'live-session')
  assert.equal(provider.inTree, true)
  assert.equal(await context(), null)

  await call('POST', '/session', { title: 'Shader jam' })
  assert.match(await context(), /^Live-code session "Shader jam" is live since \d\d:\d\d UTC\. Audience suggestions are closed; 0 wait/)

  await call('PUT', '/session/submissions', { open: true })
  await approveOne('add a bloom pass')
  const text = await context()
  assert.match(text, /suggestions are open/)
  assert.match(text, /Approved audience suggestions, newest first:\n- "add a bloom pass" \(from viewer\), approved \d\d:\d\d UTC/)
})

test('opening a session emits session-opened to subscribed plugins', async (t) => {
  const { bus, call } = await setup(t)
  bus.register('void-plugin-listener', { provides: {}, emits: {}, requests: [], subscribes: ['livecode.session-opened'] })
  const heard = []
  bus.forPlugin('void-plugin-listener').on('livecode.session-opened', (payload, meta) => heard.push({ payload, from: meta.from }))
  const res = await call('POST', '/session', { title: 'Morning code' })
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.deepEqual(heard, [{ payload: { sessionId: res.body.session.id, title: 'Morning code', openedAt: res.body.session.openedAt }, from: 'livecode' }])
})

test('an approved suggestion becomes a quote card through cards.render', async (t) => {
  const { bus, call, approveOne, audits } = await setup(t)
  await call('POST', '/session', { title: 'Cards' })
  await call('PUT', '/session/submissions', { open: true })
  const id = await approveOne('rotate the cube')

  // Without the cards plugin on the bus the route says so
  const missing = await call('POST', `/approved/${id}/card`, {})
  assert.equal(missing.status, 503)
  assert.match(missing.body.error, /cards is not loaded/)

  const requests = []
  bus.register('void-plugin-cards', {
    provides: { render: MANIFEST_CARDS.bus.provides.render },
    emits: {}, requests: [], subscribes: []
  })
  bus.forPlugin('void-plugin-cards').handle('render', (input, meta) => {
    requests.push({ input, from: meta.from })
    return { id: 'card-1', template: 'quote', theme: 'dark', size: 'landscape', width: 1920, height: 1080, bytes: 10, createdAt: '2026-01-01T00:00:00.000Z' }
  })
  const made = await call('POST', `/approved/${id}/card`, {})
  assert.equal(made.status, 201)
  assert.equal(made.body.card.id, 'card-1')
  assert.deepEqual(requests, [{ input: { template: 'quote', theme: 'dark', size: 'landscape', fields: { quote: 'rotate the cube', author: 'viewer', source: 'Live code' } }, from: 'livecode' }])
  assert.deepEqual(audits.at(-1), { action: 'plugin.livecode.approved.card', target: id, detail: { card: 'card-1' } })
  assert.equal((await call('POST', '/approved/nope/card', {})).status, 404)
})

const MANIFEST_CARDS = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'void-plugin-cards', 'manifest.json'), 'utf8'))
