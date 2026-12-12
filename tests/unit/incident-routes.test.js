// /api/incidents: open and recent incidents, and dismissal. Owner only.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const express = require('express')
const { errorHandler } = require('../../server/middleware/error-handler')
const { loadOrCreateKey, getKey } = require('../../server/services/owner-key-service')
const { ownerGate } = require('../../server/middleware/owner-gate')
const { createIncidentStore } = require('../../server/services/incident-service')
const { createIncidentRoutes } = require('../../server/routes/incidents')

loadOrCreateKey(fs.mkdtempSync(path.join(os.tmpdir(), 'incident-routes-key-')))

const startApp = async (t) => {
  const incidents = createIncidentStore({
    file: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'incident-routes-')), 'incidents.json'),
    notify: () => {},
    log: () => {}
  })
  const audited = []
  const audit = { record: (req, action, target, detail) => { audited.push([action, target, detail]) } }
  const app = express()
  app.use(express.json())
  app.use(ownerGate)
  app.use('/api/incidents', createIncidentRoutes({ incidents, audit }))
  app.use(errorHandler)
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve) }))
  t.mock.method(console, 'log', () => {})
  const base = `http://127.0.0.1:${server.address().port}/api/incidents`
  const call = async (method, route = '', { owner = true } = {}) => {
    const res = await fetch(`${base}${route}`, { method, headers: owner ? { authorization: `Bearer ${getKey()}` } : {} })
    return { status: res.status, body: await res.json().catch(() => null) }
  }
  return { incidents, call, audited }
}

test('incident routes need the owner', async (t) => {
  const { incidents, call } = await startApp(t)
  const { incident } = await incidents.report('backup', new Error('disk full'))
  assert.equal((await call('GET', '', { owner: false })).status, 401)
  assert.equal((await call('POST', `/${incident.id}/dismiss`, { owner: false })).status, 401)
  assert.equal((await incidents.list()).open.length, 1)
})

test('GET lists open and recently resolved incidents', async (t) => {
  const { incidents, call } = await startApp(t)
  await incidents.report('backup', new Error('disk full'))
  await incidents.resolve('backup')
  await incidents.report('dht-refresh', new Error('no peers'))
  const res = await call('GET')
  assert.equal(res.status, 200)
  assert.deepEqual(res.body.open.map(i => i.source), ['dht-refresh'])
  assert.deepEqual(res.body.recent.map(i => i.source), ['backup'])
})

test('POST /:id/dismiss dismisses and audits; bad and unknown ids are refused', async (t) => {
  const { incidents, call, audited } = await startApp(t)
  const { incident } = await incidents.report('backup', new Error('disk full'))
  const res = await call('POST', `/${incident.id}/dismiss`)
  assert.equal(res.status, 200)
  assert.equal(res.body.incident.status, 'dismissed')
  assert.deepEqual(audited, [['incident.dismiss', incident.id, { source: 'backup' }]])
  assert.equal((await call('GET')).body.open.length, 0)
  assert.equal((await call('POST', '/inc_000000000000/dismiss')).status, 404)
  assert.equal((await call('POST', '/nope/dismiss')).status, 400)
})
