// /api/memories/inbox routes: strict id validation, edits passed through, bulk, settings and audit entries
// that carry ids and counts only. The inbox service is a fake.
const test = require('node:test')
const assert = require('node:assert/strict')
const express = require('express')

const { createInboxRouter } = require('../../server/routes/memory-inbox')
const { errorHandler } = require('../../server/middleware/error-handler')
const { HttpError } = require('../../server/lib/http-error')

const ID = 'inbox_0123456789abcdef'

const startApp = async (t, overrides = {}) => {
  const calls = []
  const audits = []
  const record = (name, result) => async (...args) => {
    calls.push({ name, args })
    if (result instanceof Error) throw result
    return typeof result === 'function' ? result(...args) : result
  }
  const inbox = {
    list: record('list', { items: [{ id: ID, kind: 'model', proposed: { text: 'secret text' } }], count: 1, cap: 200, settings: { autoApproveModel: false } }),
    approve: record('approve', (id) => ({ id, kind: 'model', memory: { id: 'mem_7', scope: 'space:work', category: 'social' }, edited: ['content'] })),
    dismiss: record('dismiss', (id) => ({ id, kind: 'federation' })),
    bulk: record('bulk', (body) => ({ action: body.action, done: body.ids.slice(1).map(id => ({ id })), failed: [{ id: body.ids[0], status: 404, error: 'Inbox item not found' }] })),
    getSettings: record('getSettings', { autoApproveModel: false }),
    updateSettings: record('updateSettings', (patch) => ({ autoApproveModel: patch.autoApproveModel })),
    ...overrides
  }
  const app = express()
  app.use(express.json())
  app.use('/api/memories/inbox', createInboxRouter({
    inbox,
    audit: { record: (req, action, target, detail) => audits.push({ action, target, detail }) }
  }))
  app.use(errorHandler)
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  t.after(() => new Promise(resolve => server.close(resolve)))
  const base = `http://127.0.0.1:${server.address().port}/api/memories/inbox`
  const call = async (method, route, body) => {
    const res = await fetch(base + route, {
      method,
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(5000)
    })
    return { status: res.status, body: await res.json() }
  }
  return { call, calls, audits }
}

test('GET /inbox lists pending items with the count, cap and settings', async (t) => {
  const { call } = await startApp(t)
  const res = await call('GET', '/')
  assert.equal(res.status, 200)
  assert.equal(res.body.count, 1)
  assert.equal(res.body.cap, 200)
  assert.deepEqual(res.body.settings, { autoApproveModel: false })
  assert.equal(res.body.items[0].id, ID)
})

test('approve validates the id, passes edits and audits ids only', async (t) => {
  const { call, calls, audits } = await startApp(t)
  for (const bad of ['inbox_123', 'INBOX_0123456789ABCDEF', 'mem_001', '..%2F..%2Fetc']) {
    const res = await call('POST', `/${bad}/approve`, {})
    assert.equal(res.status, 400, bad)
  }
  assert.equal(calls.length, 0)
  const res = await call('POST', `/${ID}/approve`, { content: 'edited text', scope: 'space:work' })
  assert.equal(res.status, 200)
  assert.equal(res.body.memory.id, 'mem_7')
  assert.deepEqual(calls[0], { name: 'approve', args: [ID, { content: 'edited text', scope: 'space:work' }] })
  assert.deepEqual(audits, [{ action: 'memory.inbox.approve', target: ID, detail: { memoryId: 'mem_7', kind: 'model', edited: ['content'] } }])
  assert.ok(!JSON.stringify(audits).includes('edited text'), 'audit never records memory text')
})

test('approve with no body approves as proposed', async (t) => {
  const { call, calls } = await startApp(t)
  assert.equal((await call('POST', `/${ID}/approve`)).status, 200)
  assert.deepEqual(calls[0].args, [ID, {}])
})

test('approve passes service errors through with their status and records no audit', async (t) => {
  const { call, audits } = await startApp(t, { approve: async () => { throw new HttpError(409, 'A memory with id fed_x already exists') } })
  const res = await call('POST', `/${ID}/approve`, {})
  assert.equal(res.status, 409)
  assert.match(res.body.error, /already exists/)
  assert.equal(audits.length, 0)
})

test('dismiss validates the id and audits', async (t) => {
  const { call, audits } = await startApp(t)
  assert.equal((await call('POST', '/nope/dismiss')).status, 400)
  const res = await call('POST', `/${ID}/dismiss`)
  assert.equal(res.status, 200)
  assert.deepEqual(audits, [{ action: 'memory.inbox.dismiss', target: ID, detail: { kind: 'federation' } }])
})

test('bulk validates strictly, runs the action and audits ids and counts', async (t) => {
  const { call, calls, audits } = await startApp(t)
  assert.equal((await call('POST', '/bulk', { action: 'approve', ids: ['x'] })).status, 400)
  assert.equal((await call('POST', '/bulk', { action: 'nuke', ids: [ID] })).status, 400)
  assert.equal((await call('POST', '/bulk', { action: 'dismiss', ids: [ID, ID] })).status, 400)
  assert.equal(calls.length, 0)
  const other = 'inbox_fedcba9876543210'
  const res = await call('POST', '/bulk', { action: 'dismiss', ids: [ID, other] })
  assert.equal(res.status, 200)
  assert.deepEqual(res.body.done, [{ id: other }])
  assert.equal(res.body.failed.length, 1)
  assert.deepEqual(audits, [{ action: 'memory.inbox.bulk', target: null, detail: { action: 'dismiss', ids: [other], done: 1, failed: 1 } }])
})

test('settings: read, update with a boolean, audited', async (t) => {
  const { call, audits } = await startApp(t)
  assert.deepEqual((await call('GET', '/settings')).body.settings, { autoApproveModel: false })
  assert.equal((await call('PUT', '/settings', { autoApproveModel: 'on' })).status, 400)
  const res = await call('PUT', '/settings', { autoApproveModel: true })
  assert.equal(res.status, 200)
  assert.deepEqual(res.body.settings, { autoApproveModel: true })
  assert.deepEqual(audits, [{ action: 'memory.inbox.settings', target: null, detail: { autoApproveModel: true } }])
})
