// /api/federation/records routes: status, own list and publish. The record service is stubbed on the shared
// instance; the audit entry carries ids only, and service errors reach the client with their status.
const test = require('node:test')
const assert = require('node:assert/strict')
const express = require('express')
const { listen } = require('./helpers/http-server')
const { errorHandler } = require('../../server/middleware/error-handler')
const { HttpError } = require('../../server/lib/http-error')
const audit = require('../../server/services/audit-log')
const { getRecordService } = require('../../server/services/federation/records/record-service')
const recordRoutes = require('../../server/routes/federation/records')

const CID = 'bafkreitest'
const SECRET = 'a private thought'

const OWN_ENTRY = { cid: CID, kind: 'publish', author: '0xabc', root: null, target: 'mem_1', at: '2026-01-01T00:00:00.000Z' }

// role: the federation role the caller has (null for none)
const start = async (t, publish, role = 'local') => {
  const records = getRecordService()
  const audits = []
  t.mock.method(audit, 'record', (req, action, target, detail) => { audits.push({ action, target, detail }) })
  t.mock.method(records, 'availability', () => ({ available: true, reason: null, author: '0xabc' }))
  // The store's entry carries more than the route may show (origin, and anything added later)
  t.mock.method(records, 'listOwn', async () => [{ ...OWN_ENTRY, origin: 'own', extra: SECRET }])
  const result = (extra) => async () => ({ cid: CID, record: { kind: 'x', text: SECRET }, ...extra })
  t.mock.method(records, 'patchMemory', result({ reused: false }))
  t.mock.method(records, 'withdraw', result({ reused: false }))
  t.mock.method(records, 'annotate', result())
  t.mock.method(records, 'history', async () => ({ root: CID, status: 'live', entries: [] }))
  t.mock.method(records, 'publishMemory', publish || (async () => ({ cid: CID, reused: false, record: { kind: 'publish', text: SECRET } })))
  const app = express()
  app.use(express.json())
  app.use((req, res, next) => { if (role) req.federationAuth = { role, isLocal: role === 'local' }; next() })
  app.use('/api/federation', recordRoutes)
  app.use(errorHandler)
  const { url } = await listen(app, t)
  const call = async (method, route, body) => {
    const res = await fetch(`${url}/api/federation${route}`, {
      method,
      ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    })
    return { status: res.status, body: await res.json() }
  }
  return { call, audits, records }
}

test('GET /records/status returns the availability', async (t) => {
  const { call } = await start(t)
  const res = await call('GET', '/records/status')
  assert.equal(res.status, 200)
  assert.deepEqual(res.body, { success: true, available: true, reason: null, author: '0xabc' })
})

test('GET /records/own returns the own records with a count', async (t) => {
  const { call } = await start(t)
  const res = await call('GET', '/records/own')
  assert.equal(res.status, 200)
  assert.deepEqual(res.body, { success: true, count: 1, records: [OWN_ENTRY] })
})

test('POST /records/publish/:memoryId returns 201 and audits ids only', async (t) => {
  const { call, audits, records } = await start(t)
  const res = await call('POST', '/records/publish/mem_1')
  assert.equal(res.status, 201)
  assert.equal(res.body.success, true)
  assert.equal(res.body.cid, CID)
  assert.equal(res.body.reused, false)
  assert.equal(records.publishMemory.mock.calls[0].arguments[0], 'mem_1')
  assert.deepEqual(audits, [{ action: 'federation.record.publish', target: 'mem_1', detail: { cid: CID, reused: false } }])
  assert.ok(!JSON.stringify(audits).includes(SECRET))
})

test('POST /records/publish/:memoryId answers 200 when it reuses the record already published', async (t) => {
  const { call, audits } = await start(t, async () => ({ cid: CID, reused: true, record: { kind: 'publish' } }))
  const res = await call('POST', '/records/publish/mem_1')
  assert.equal(res.status, 200)
  assert.equal(res.body.reused, true)
  assert.deepEqual(audits, [{ action: 'federation.record.publish', target: 'mem_1', detail: { cid: CID, reused: true } }])
})

test('a service HttpError reaches the client with its status and writes no audit entry', async (t) => {
  const { call, audits } = await start(t, async () => { throw new HttpError(409, 'Memory is not shared') })
  const res = await call('POST', '/records/publish/mem_1')
  assert.equal(res.status, 409)
  assert.equal(res.body.error, 'Memory is not shared')
  assert.equal(audits.length, 0)
})

test('the routes refuse a caller that is not an admin', async (t) => {
  const { call, records } = await start(t, undefined, null)
  for (const [method, route] of [['POST', '/records/publish/mem_1'], ['GET', '/records/history/r'], ['POST', '/records/patch/mem_1'],
    ['POST', '/records/withdraw/r'], ['POST', '/records/annotate/c']]) {
    const res = await call(method, route, method === 'POST' ? { note: 'n' } : undefined)
    assert.equal(res.status, 403, route)
  }
  for (const name of ['publishMemory', 'patchMemory', 'withdraw', 'annotate', 'history']) assert.equal(records[name].mock.calls.length, 0, name)
})

test('the routes refuse a federation peer', async (t) => {
  const { call, records, audits } = await start(t, undefined, 'peer')
  const routes = [['POST', '/records/publish/mem_1'], ['GET', '/records/own'], ['GET', '/records/status'], ['GET', '/records/history/r'],
    ['POST', '/records/patch/mem_1'], ['POST', '/records/withdraw/r'], ['POST', '/records/annotate/c']]
  for (const [method, route] of routes) {
    const res = await call(method, route, method === 'POST' ? { note: 'n' } : undefined)
    assert.equal(res.status, 403, route)
  }
  for (const name of ['publishMemory', 'patchMemory', 'withdraw', 'annotate', 'history']) assert.equal(records[name].mock.calls.length, 0, name)
  assert.equal(audits.length, 0)
})

test('GET /records/history/:root spreads the history into the response', async (t) => {
  const { call, records, audits } = await start(t)
  const res = await call('GET', '/records/history/root1')
  assert.equal(res.status, 200)
  assert.deepEqual(res.body, { success: true, root: CID, status: 'live', entries: [] })
  assert.equal(records.history.mock.calls[0].arguments[0], 'root1')
  assert.equal(audits.length, 0)
})

test('POST /records/patch/:memoryId returns 201 and audits ids and the note length only', async (t) => {
  const { call, audits, records } = await start(t)
  const res = await call('POST', '/records/patch/mem_1', { note: SECRET })
  assert.equal(res.status, 201)
  assert.equal(res.body.success, true)
  assert.equal(res.body.cid, CID)
  assert.equal(res.body.reused, false)
  assert.deepEqual(records.patchMemory.mock.calls[0].arguments, ['mem_1', { note: SECRET }])
  assert.deepEqual(audits, [{ action: 'federation.record.patch', target: 'mem_1', detail: { cid: CID, reused: false, noteLength: SECRET.length } }])
  assert.ok(!JSON.stringify(audits).includes(SECRET))
})

test('POST /records/patch/:memoryId answers 200 when it re-points the memory at the patch already published', async (t) => {
  const { call, audits, records } = await start(t)
  records.patchMemory.mock.mockImplementation(async () => ({ cid: CID, reused: true, record: { kind: 'patch' } }))
  const res = await call('POST', '/records/patch/mem_1')
  assert.equal(res.status, 200)
  assert.equal(res.body.reused, true)
  assert.deepEqual(audits, [{ action: 'federation.record.patch', target: 'mem_1', detail: { cid: CID, reused: true, noteLength: 0 } }])
})

test('POST /records/withdraw/:root answers 201, or 200 when reused, and audits ids and the note length only', async (t) => {
  const first = await start(t)
  const res = await first.call('POST', '/records/withdraw/root1', { note: SECRET })
  assert.equal(res.status, 201)
  assert.equal(res.body.reused, false)
  assert.deepEqual(first.records.withdraw.mock.calls[0].arguments, ['root1', { note: SECRET }])
  assert.deepEqual(first.audits, [{ action: 'federation.record.withdraw', target: 'root1', detail: { cid: CID, reused: false, noteLength: SECRET.length } }])
  assert.ok(!JSON.stringify(first.audits).includes(SECRET))
})

test('POST /records/withdraw/:root answers 200 when it reuses the withdrawal', async (t) => {
  const { call, audits } = await start(t)
  getRecordService().withdraw.mock.mockImplementation(async () => ({ cid: CID, reused: true, record: { kind: 'invalidate' } }))
  const res = await call('POST', '/records/withdraw/root1')
  assert.equal(res.status, 200)
  assert.equal(res.body.reused, true)
  assert.deepEqual(audits, [{ action: 'federation.record.withdraw', target: 'root1', detail: { cid: CID, reused: true, noteLength: 0 } }])
})

test('POST /records/annotate/:cid returns 201 and audits the annotated cid with the note length only', async (t) => {
  const { call, audits, records } = await start(t)
  const res = await call('POST', '/records/annotate/target1', { note: SECRET })
  assert.equal(res.status, 201)
  assert.equal(res.body.cid, CID)
  assert.deepEqual(records.annotate.mock.calls[0].arguments, ['target1', { note: SECRET }])
  assert.deepEqual(audits, [{ action: 'federation.record.annotate', target: 'target1', detail: { cid: CID, noteLength: SECRET.length } }])
  assert.ok(!JSON.stringify(audits).includes(SECRET))
})

test('patch and withdraw pass an absent, empty or whitespace note to the service as null', async (t) => {
  const { call, records, audits } = await start(t)
  for (const body of [undefined, {}, { note: '' }, { note: '  \n ' }]) {
    await call('POST', '/records/patch/mem_1', body)
    await call('POST', '/records/withdraw/root1', body)
  }
  for (const name of ['patchMemory', 'withdraw']) {
    assert.equal(records[name].mock.calls.length, 4)
    for (const c of records[name].mock.calls) assert.deepEqual(c.arguments[1], { note: null })
  }
  assert.ok(audits.every((a) => a.detail.noteLength === 0))
})

test('annotate passes the note as given, so the service refuses an empty one', async (t) => {
  const { call, records } = await start(t, undefined)
  records.annotate.mock.mockImplementation(async (cid, { note }) => {
    if (!note) throw new HttpError(400, 'note is required')
    return { cid: CID, record: {} }
  })
  const res = await call('POST', '/records/annotate/target1', { note: '' })
  assert.equal(res.status, 400)
  assert.deepEqual(records.annotate.mock.calls[0].arguments, ['target1', { note: '' }])
})

test('a non-string note answers 400 without calling the service', async (t) => {
  const { call, records, audits } = await start(t)
  for (const route of ['/records/patch/mem_1', '/records/withdraw/root1', '/records/annotate/target1']) {
    const res = await call('POST', route, { note: 5 })
    assert.equal(res.status, 400, route)
    assert.equal(res.body.error, 'note must be a string')
  }
  for (const name of ['patchMemory', 'withdraw', 'annotate']) assert.equal(records[name].mock.calls.length, 0, name)
  assert.equal(audits.length, 0)
})

test('a service HttpError keeps its status on patch, withdraw, annotate and history', async (t) => {
  const { call, records, audits } = await start(t)
  for (const name of ['patchMemory', 'withdraw', 'annotate', 'history']) records[name].mock.mockImplementation(async () => { throw new HttpError(404, 'Unknown') })
  for (const [method, route] of [['POST', '/records/patch/m'], ['POST', '/records/withdraw/r'], ['POST', '/records/annotate/c'], ['GET', '/records/history/r']]) {
    const res = await call(method, route, method === 'POST' ? { note: 'n' } : undefined)
    assert.equal(res.status, 404, route)
  }
  assert.equal(audits.length, 0)
})
