const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const express = require('express')
const { loadOrCreateKey, getKey } = require('../../server/services/owner-key-service')
const backupRoutes = require('../../server/routes/backup')
const { getBackupService, NEO4J_UNAVAILABLE } = require('../../server/services/backup-service')
const { errorHandler } = require('../../server/middleware/error-handler')

loadOrCreateKey(fs.mkdtempSync(path.join(os.tmpdir(), 'backup-routes-')))

const startApp = async (t) => {
  const app = express()
  app.use(express.json())
  app.use('/api/backup', backupRoutes)
  app.use(errorHandler)
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  t.after(() => new Promise(resolve => server.close(resolve)))
  const { port } = server.address()
  return async (route, body, { owner = true } = {}) => {
    const res = await fetch(`http://127.0.0.1:${port}/api/backup${route}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(owner ? { authorization: `Bearer ${getKey()}` } : {})
      },
      body: JSON.stringify(body)
    })
    return { status: res.status, body: await res.json() }
  }
}

test('backup write routes without the owner key -> 401', async (t) => {
  const post = await startApp(t)
  const payloads = {
    '/toggle': { enabled: true },
    '/config': { backupPath: '/tmp/x"; touch /tmp/pwn; "' },
    '/run': {},
    '/restore': { fileName: 'backup_x.json' },
    '/restore/upload': { metadata: {} }
  }
  for (const [route, body] of Object.entries(payloads)) {
    const res = await post(route, body, { owner: false })
    assert.equal(res.status, 401, route)
    assert.equal(res.body.success, false, route)
  }
})

test('owner requests reach the route handlers', async (t) => {
  const post = await startApp(t)
  const missing = await post('/restore', {})
  assert.equal(missing.status, 400)
  assert.equal(missing.body.error, 'fileName is required')
  // A non-string fileName is the caller's error, not a 500
  for (const fileName of [42, ['backup_x.json'], { name: 'backup_x.json' }, true]) {
    const res = await post('/restore', { fileName })
    assert.equal(res.status, 400, JSON.stringify(fileName))
    assert.deepEqual(res.body, { success: false, error: 'fileName must be a string' })
  }
  const upload = await post('/restore/upload', {})
  assert.equal(upload.status, 400)
})

test('POST /config with an invalid backup path -> 400', async (t) => {
  const post = await startApp(t)
  for (const backupPath of ['relative/dir', 'x"; touch pwned; "']) {
    const res = await post('/config', { backupPath })
    assert.equal(res.status, 400, backupPath)
    assert.equal(res.body.success, false)
    assert.match(res.body.error, /backupPath/)
  }
})

test('backup and restore answer 409 while another backup runs', async (t) => {
  const post = await startApp(t)
  const backupService = getBackupService()
  backupService.isRunning = true
  t.after(() => { backupService.isRunning = false })
  const run = await post('/run', {})
  assert.equal(run.status, 409)
  assert.equal(run.body.busy, true)
  assert.equal((await post('/restore/upload', { metadata: {} })).status, 409)
})

test('a failed backup answers 503 when Neo4j is down and 500 otherwise, with the result body', async (t) => {
  const post = await startApp(t)
  const backupService = getBackupService()
  t.mock.method(backupService, 'runBackup', async () => ({ success: false, error: NEO4J_UNAVAILABLE, fileName: 'backup_x.json' }))
  const down = await post('/run', {})
  assert.equal(down.status, 503)
  assert.deepEqual(down.body, { success: false, error: NEO4J_UNAVAILABLE, fileName: 'backup_x.json' })

  backupService.runBackup.mock.mockImplementation(async () => ({ success: false, error: 'read failed' }))
  const failed = await post('/run', {})
  assert.equal(failed.status, 500)
  assert.equal(failed.body.error, 'read failed')

  backupService.runBackup.mock.mockImplementation(async () => ({ success: true, fileName: 'backup_y.json' }))
  assert.equal((await post('/run', {})).status, 200)
})

test('restoring a missing backup file answers 404 with the reason', async (t) => {
  t.mock.method(console, 'error', () => {})
  const post = await startApp(t)
  const res = await post('/restore', { fileName: 'backup_missing.json' })
  assert.equal(res.status, 404)
  assert.deepEqual(res.body, { success: false, error: 'Backup file not found: backup_missing.json' })
})

test('a restore answers 503 when Neo4j is down, and 200 with its errors when only some items failed', async (t) => {
  const post = await startApp(t)
  const backupService = getBackupService()
  t.mock.method(backupService, 'restoreBackup', async () => ({ success: false, error: NEO4J_UNAVAILABLE, errors: [NEO4J_UNAVAILABLE] }))
  const down = await post('/restore/upload', { metadata: {} })
  assert.equal(down.status, 503)
  assert.equal(down.body.error, NEO4J_UNAVAILABLE)

  const partial = { success: false, stats: { memories: 1 }, errors: ['memory m2: bad embedding'] }
  backupService.restoreBackup.mock.mockImplementation(async () => partial)
  const res = await post('/restore/upload', { metadata: {} })
  assert.equal(res.status, 200)
  assert.deepEqual(res.body, partial)
})
