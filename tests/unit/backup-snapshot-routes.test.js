// /api/backup/snapshots routes: owner-only, strict ids, busy refusal and audit entries without file contents.
process.env.NEO4J_URI = 'bolt://127.0.0.1:9'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')
const { KEPT, makeDataDir } = require('./helpers/snapshot-fixture')

const { dataDir } = makeDataDir()
process.env.VOID_DATA_DIR = dataDir

const express = require('express')
const { loadOrCreateKey, getKey } = require('../../server/services/owner-key-service')
const backupRoutes = require('../../server/routes/backup')
const audit = require('../../server/services/audit-log')

loadOrCreateKey(dataDir)
const service = require('../../server/services/backup-service').getBackupService()
service.runBackup = async () => ({ success: false, error: 'Neo4j is not available' })

let call = null
let server = null
test.before(async () => {
  const app = express()
  app.use(express.json())
  app.use('/api/backup', backupRoutes)
  server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  const { port } = server.address()
  call = async (method, route, { body, owner = true } = {}) => {
    const res = await fetch(`http://127.0.0.1:${port}/api/backup${route}`, {
      method,
      headers: { 'content-type': 'application/json', ...(owner ? { authorization: `Bearer ${getKey()}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body)
    })
    return { status: res.status, body: await res.json().catch(() => null) }
  }
})
test.after(() => new Promise(resolve => server.close(resolve)))
test.beforeEach((t) => t.mock.method(console, 'log', () => {}))

const auditEvents = async (n = 20) => {
  await audit.flush()
  return (await audit.list({ limit: n, action: 'backup.snapshot' })).events
}
const auditText = () => fs.readdirSync(path.join(dataDir, 'audit')).map(f => fs.readFileSync(path.join(dataDir, 'audit', f), 'utf8')).join('')

const ID = '2026-12-10T02-00-00-000Z'

test('every snapshot route needs the owner', async () => {
  for (const [method, route, body] of [
    ['GET', '/snapshots'],
    ['POST', '/snapshots', {}],
    ['GET', `/snapshots/${ID}/verify`],
    ['POST', `/snapshots/${ID}/restore`, { dryRun: true }],
    ['DELETE', `/snapshots/${ID}`]
  ]) {
    const res = await call(method, route, { body, owner: false })
    assert.equal(res.status, 401, `${method} ${route}`)
  }
})

test('take, list, verify, dry-run restore, restore and delete a snapshot', async () => {
  const taken = await call('POST', '/snapshots', { body: {} })
  assert.equal(taken.status, 200)
  assert.equal(taken.body.success, true)
  assert.deepEqual(taken.body.neo4j, { status: 'skipped', reason: 'Neo4j is not available' })
  const { id } = taken.body

  const list = await call('GET', '/snapshots')
  assert.equal(list.status, 200)
  const listed = list.body.snapshots.find(s => s.id === id)
  assert.equal(listed.verified, true)
  assert.equal(listed.files, Object.keys(KEPT).length)
  assert.ok(listed.bytes > 0)
  assert.equal(list.body.settings.snapshots.keepLast, 5)

  const verify = await call('GET', `/snapshots/${id}/verify`)
  assert.equal(verify.status, 200)
  assert.equal(verify.body.ok, true)

  fs.writeFileSync(path.join(dataDir, 'chats/c1.json'), 'newer')
  const dry = await call('POST', `/snapshots/${id}/restore`, { body: {} })
  assert.equal(dry.status, 200)
  assert.equal(dry.body.dryRun, true, 'restore is a dry run unless dryRun is false')
  assert.deepEqual(dry.body.update, ['chats/c1.json'])
  assert.equal(fs.readFileSync(path.join(dataDir, 'chats/c1.json'), 'utf8'), 'newer')

  const real = await call('POST', `/snapshots/${id}/restore`, { body: { dryRun: false } })
  assert.equal(real.status, 200)
  assert.equal(real.body.success, true)
  assert.equal(real.body.updated, 1)
  assert.ok(real.body.safetySnapshotId)
  assert.equal(fs.readFileSync(path.join(dataDir, 'chats/c1.json'), 'utf8'), KEPT['chats/c1.json'])

  const removed = await call('DELETE', `/snapshots/${real.body.safetySnapshotId}`)
  assert.equal(removed.status, 200)
  assert.ok(!(await call('GET', '/snapshots')).body.snapshots.some(s => s.id === real.body.safetySnapshotId))

  const events = await auditEvents()
  assert.deepEqual(events.map(e => e.action), ['backup.snapshot.delete', 'backup.snapshot.restore', 'backup.snapshot.restore', 'backup.snapshot.create'])
  assert.equal(events[1].target, id)
  assert.equal(events[1].detail.dryRun, false)
  assert.equal(events[1].detail.safetySnapshotId, real.body.safetySnapshotId)
  assert.equal(events[1].detail.merged, 0)
  assert.equal(events[1].detail.mergedLines, 0)
  assert.deepEqual(real.body.records, { own: 0, repinned: 0, failed: 0, skipped: null }, 'the record store was reloaded')
  assert.equal(events[2].detail.dryRun, true)
  const raw = auditText()
  for (const secret of [KEPT['.owner-key'], KEPT['wallets/wallets.json'], 'not-a-real-seed', 'newer']) assert.ok(!raw.includes(secret), secret)
})

test('ids other than a snapshot timestamp are rejected before any path is built', async () => {
  for (const id of ['..%2F..%2Fetc', 'latest', `${ID}%2F..%2F..%2Fx`, '.partial-' + ID, `${ID}%00`, '%2Fetc%2Fpasswd', 'a'.repeat(100)]) {
    assert.equal((await call('GET', `/snapshots/${id}/verify`)).status, 400, id)
    assert.equal((await call('POST', `/snapshots/${id}/restore`, { body: { dryRun: false } })).status, 400, id)
    assert.equal((await call('DELETE', `/snapshots/${id}`)).status, 400, id)
  }
  assert.ok(fs.existsSync(path.join(dataDir, '.owner-key')))
})

test('unknown snapshots answer 404', async () => {
  assert.equal((await call('GET', '/snapshots/2001-01-01T00-00-00-000Z/verify')).status, 404)
  assert.equal((await call('POST', '/snapshots/2001-01-01T00-00-00-000Z/restore', { body: {} })).status, 404)
  assert.equal((await call('DELETE', '/snapshots/2001-01-01T00-00-00-000Z')).status, 404)
})

test('snapshot, restore and delete are refused with 409 while a backup runs', async (t) => {
  const { id } = (await call('POST', '/snapshots', { body: {} })).body
  service.isRunning = true
  t.after(() => { service.isRunning = false })
  assert.equal((await call('POST', '/snapshots', { body: {} })).status, 409)
  const restore = await call('POST', `/snapshots/${id}/restore`, { body: { dryRun: false } })
  assert.equal(restore.status, 409)
  assert.match(restore.body.error, /in progress/)
  assert.equal((await call('DELETE', `/snapshots/${id}`)).status, 409)
  const [event] = await auditEvents(1)
  assert.equal(event.action, 'backup.snapshot.restore')
  assert.equal(event.detail.success, false)
})

test('config accepts snapshot and mirror settings and rejects a mirror inside data/', async () => {
  const res = await call('POST', '/config', { body: { mirror: { path: path.join(dataDir, 'chats') } } })
  assert.equal(res.status, 400)
  assert.match(res.body.error, /data/)
  const ok = await call('POST', '/config', { body: { snapshots: { keepLast: 4, exclude: ['video-downloads/'] } } })
  assert.equal(ok.status, 200)
  assert.equal(ok.body.config.snapshots.keepLast, 4)
})
