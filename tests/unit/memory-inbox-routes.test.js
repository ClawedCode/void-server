// /api/memories/inbox routes: strict id validation, edits passed through, bulk, settings and audit entries
// that carry ids and counts only. The inbox service is a fake.
const test = require('node:test')
const assert = require('node:assert/strict')
const express = require('express')

const { createInboxRouter } = require('../../server/routes/memory-inbox')
const { errorHandler } = require('../../server/middleware/error-handler')
const { HttpError } = require('../../server/lib/http-error')

const ID = 'inbox_0123456789abcdef'
const ID2 = 'inbox_fedcba9876543210'
const CID = 'bafkreih2mbnajd47ewj3oislavoxewnaotyjder6slyo77ikg3wbzckf6e'
const MINT = 'ELusVXzUPHyAuPB3M7qemr2Y2KshiWnGXauK17XYpump'
const PENDING = 'bafkreicjtzb7aaprenoggz7v26xuqp4k4wto47stx4qyfucopalllwy6zi'

// A record burn service answering from a fixed ledger: CID burned 1500, anything else unburned
function fakeBurns() {
  const asked = []
  const weightOf = (cid) => (cid === CID
    ? { verified: true, amount: 1500, raw: '1500000000', txs: ['tx'], pending: [], minimum: 1000, meetsMinimum: true, network: 'mainnet-beta' }
    : cid === PENDING
      ? { verified: false, amount: 0, raw: '0', txs: [], pending: ['tx'], minimum: 1000, meetsMinimum: false, network: 'mainnet-beta' }
      : { verified: false, amount: 0, raw: '0', txs: [], pending: [], minimum: 1000, meetsMinimum: false, network: 'mainnet-beta' })
  return {
    asked,
    weights: async (cids) => { asked.push(cids); return new Map(cids.map((cid) => [cid, weightOf(cid)])) },
    getSettings: async () => ({ mint: MINT, network: 'mainnet-beta' })
  }
}

// `burns`: the record burn service the router reads weights from (a fake; null leaves the router's default)
const startApp = async (t, overrides = {}, burns = fakeBurns()) => {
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
    burns,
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
  return { call, calls, audits, burns }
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

test('GET /inbox adds the verified burn of each record item, from the ledger, and nothing without record items', async (t) => {
  const items = [
    { id: ID, kind: 'record', source: { cid: CID, root: CID, author: 'A' }, proposed: { text: 'a' } },
    { id: ID2, kind: 'record', source: { cid: 'bafkreibnoelefnzgwbcacyt4vh52ymxvzbjq7mmqhtcnwarfq4lzegsiqe' }, proposed: { text: 'b' } },
    { id: 'inbox_1111111111111111', kind: 'model', proposed: { text: 'c' } }
  ]
  const { call, burns } = await startApp(t, { list: async () => ({ items, count: 3, cap: 200, settings: {} }) })
  const res = await call('GET', '/')
  assert.equal(res.body.recordBurns.mint, MINT)
  assert.equal(res.body.recordBurns.weights[CID].amount, 1500)
  assert.equal(res.body.recordBurns.weights['bafkreibnoelefnzgwbcacyt4vh52ymxvzbjq7mmqhtcnwarfq4lzegsiqe'].verified, false)
  assert.deepEqual(burns.asked, [[CID, 'bafkreibnoelefnzgwbcacyt4vh52ymxvzbjq7mmqhtcnwarfq4lzegsiqe']])

  const plain = await startApp(t)
  const none = await plain.call('GET', '/')
  assert.equal(none.body.recordBurns, undefined)
  assert.deepEqual(plain.burns.asked, [])
})

test('GET /inbox passes a record item\'s pending burn through', async (t) => {
  const items = [{ id: ID, kind: 'record', source: { cid: PENDING }, proposed: { text: 'a' } }]
  const { call } = await startApp(t, { list: async () => ({ items, count: 1, cap: 200, settings: {} }) })
  const weight = (await call('GET', '/')).body.recordBurns.weights[PENDING]
  assert.equal(weight.verified, false)
  assert.deepEqual(weight.pending, ['tx'])
})

test('GET /inbox still lists the items when the burn ledger cannot be read', async (t) => {
  const items = [{ id: ID, kind: 'record', source: { cid: CID }, proposed: { text: 'a' } }]
  const broken = { weights: async () => { throw new Error('EACCES') }, getSettings: async () => ({ mint: MINT }) }
  t.mock.method(console, 'log', () => {})
  const { call } = await startApp(t, { list: async () => ({ items, count: 1, cap: 200, settings: {} }) }, broken)
  const res = await call('GET', '/')
  assert.equal(res.status, 200)
  assert.equal(res.body.items.length, 1)
  assert.deepEqual(res.body.recordBurns, { error: 'Record burns could not be read' })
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
