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

const start = async (t, publish, anonymous = false) => {
  const records = getRecordService()
  const audits = []
  t.mock.method(audit, 'record', (req, action, target, detail) => { audits.push({ action, target, detail }) })
  t.mock.method(records, 'availability', () => ({ available: true, reason: null, author: '0xabc' }))
  t.mock.method(records, 'listOwn', async () => [{ cid: CID, kind: 'publish', author: '0xabc', root: null, target: 'mem_1', at: '2026-01-01T00:00:00.000Z' }])
  t.mock.method(records, 'publishMemory', publish || (async () => ({ cid: CID, reused: false, record: { kind: 'publish', text: SECRET } })))
  const app = express()
  app.use(express.json())
  app.use((req, res, next) => { if (!anonymous) req.federationAuth = { role: 'local', isLocal: true }; next() })
  app.use('/api/federation', recordRoutes)
  app.use(errorHandler)
  const { url } = await listen(app, t)
  const call = async (method, route) => {
    const res = await fetch(`${url}/api/federation${route}`, { method })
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
  assert.equal(res.body.count, 1)
  assert.equal(res.body.records[0].cid, CID)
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

test('a service HttpError reaches the client with its status and writes no audit entry', async (t) => {
  const { call, audits } = await start(t, async () => { throw new HttpError(409, 'Memory is not shared') })
  const res = await call('POST', '/records/publish/mem_1')
  assert.equal(res.status, 409)
  assert.equal(res.body.error, 'Memory is not shared')
  assert.equal(audits.length, 0)
})

test('the routes refuse a caller that is not an admin', async (t) => {
  const { call, records } = await start(t, undefined, true)
  const res = await call('POST', '/records/publish/mem_1')
  assert.equal(res.status, 403)
  assert.equal(records.publishMemory.mock.calls.length, 0)
})
