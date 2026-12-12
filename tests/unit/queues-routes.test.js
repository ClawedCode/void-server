// /api/queues: the owner lists plugin queues, reorders untimed items, retries and removes items.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const express = require('express')
const { errorHandler } = require('../../server/middleware/error-handler')
const { loadOrCreateKey, getKey } = require('../../server/services/owner-key-service')
const { createSlotQueueStore } = require('../../server/services/slot-queue-store')
const { createQueuesRoutes } = require('../../server/routes/queues')

loadOrCreateKey(fs.mkdtempSync(path.join(os.tmpdir(), 'queues-routes-')))

const MIN = 60_000
const T0 = Date.parse('2026-12-11T10:00:00.000Z')

const startApp = async (t) => {
  const store = createSlotQueueStore({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'queues-data-')), now: () => T0 })
  const audited = []
  const audit = { record: (req, action, target, detail) => { audited.push({ action, target, detail }) } }
  const app = express()
  app.use(express.json())
  app.use('/api/queues', createQueuesRoutes({ store, audit }))
  app.use(errorHandler)
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve) }))
  t.mock.method(console, 'log', () => {})
  const { port } = server.address()
  const call = async (method, route, body, { owner = true } = {}) => {
    const res = await fetch(`http://127.0.0.1:${port}/api/queues${route}`, {
      method,
      headers: {
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(owner ? { authorization: `Bearer ${getKey()}` } : {})
      },
      body: body === undefined ? undefined : JSON.stringify(body)
    })
    return { status: res.status, body: await res.json() }
  }
  await store.open('void-plugin-a', 'renders', { slotMs: 15 * MIN, retry: { maxAttempts: 1 } })
  for (const id of ['a', 'b', 'c']) await store.enqueue('void-plugin-a', 'renders', { id, payload: { id } })
  return { store, call, audited }
}

test('every queues route needs the owner', async (t) => {
  const { store, call } = await startApp(t)
  for (const [method, route, body] of [
    ['GET', '/'], ['GET', '/void-plugin-a/renders'], ['POST', '/void-plugin-a/renders/reorder', { ids: ['c', 'b', 'a'] }],
    ['POST', '/void-plugin-a/renders/items/a/retry', {}], ['DELETE', '/void-plugin-a/renders/items/a']
  ]) {
    const res = await call(method, route, body, { owner: false })
    assert.equal(res.status, 401, `${method} ${route}`)
  }
  assert.deepEqual((await store.get('void-plugin-a', 'renders')).items.map(i => i.id), ['a', 'b', 'c'])
})

test('GET lists queues and returns one queue with its items', async (t) => {
  const { call } = await startApp(t)
  const list = await call('GET', '/')
  assert.equal(list.status, 200)
  assert.deepEqual(list.body.queues, [
    { owner: 'void-plugin-a', name: 'renders', slotMs: 15 * MIN, counts: { queued: 3, running: 0, done: 0, failed: 0 } }
  ])
  const one = await call('GET', '/void-plugin-a/renders')
  assert.equal(one.status, 200)
  assert.equal(one.body.queue.owner, 'void-plugin-a')
  assert.deepEqual(one.body.queue.items.map(i => [i.id, i.slotAt]), [
    ['a', new Date(T0).toISOString()],
    ['b', new Date(T0 + 15 * MIN).toISOString()],
    ['c', new Date(T0 + 30 * MIN).toISOString()]
  ])
  assert.equal((await call('GET', '/void-plugin-a/nope')).status, 404)
  assert.equal((await call('GET', '/void-plugin-a/..%2F..%2Fsecrets')).status, 400)
})

test('POST reorder lays the untimed items out in the new order (audited)', async (t) => {
  const { call, audited } = await startApp(t)
  const res = await call('POST', '/void-plugin-a/renders/reorder', { ids: ['c', 'a', 'b'] })
  assert.equal(res.status, 200)
  assert.deepEqual(res.body.queue.items.map(i => i.id), ['c', 'a', 'b'])
  assert.deepEqual(audited, [{ action: 'queue.reorder', target: 'void-plugin-a/renders', detail: { count: 3 } }])
  for (const body of [{}, { ids: 'c,a,b' }, { ids: ['a'] }, { ids: ['a', 'a', 'b'] }]) {
    assert.equal((await call('POST', '/void-plugin-a/renders/reorder', body)).status, 400, JSON.stringify(body))
  }
  assert.equal((await call('POST', '/void-plugin-a/nope/reorder', { ids: [] })).status, 404)
})

test('POST retry puts a failed item back; DELETE removes an item (both audited)', async (t) => {
  const { store, call, audited } = await startApp(t)
  assert.equal((await call('POST', '/void-plugin-a/renders/items/a/retry', {})).status, 409)
  await store.start('void-plugin-a', 'renders', 'a')
  await store.fail('void-plugin-a', 'renders', 'a', 'boom')
  const retried = await call('POST', '/void-plugin-a/renders/items/a/retry', {})
  assert.equal(retried.status, 200)
  assert.equal(retried.body.queue.items.find(i => i.id === 'a').status, 'queued')

  const removed = await call('DELETE', '/void-plugin-a/renders/items/b')
  assert.equal(removed.status, 200)
  assert.deepEqual(removed.body.queue.items.map(i => i.id).sort(), ['a', 'c'])
  assert.equal((await call('DELETE', '/void-plugin-a/renders/items/b')).status, 404)
  assert.equal((await call('DELETE', '/void-plugin-a/renders/items/bad%20id')).status, 400)
  assert.deepEqual(audited.map(a => [a.action, a.target, a.detail]), [
    ['queue.retry', 'void-plugin-a/renders', { id: 'a' }],
    ['queue.remove', 'void-plugin-a/renders', { id: 'b' }]
  ])
})
