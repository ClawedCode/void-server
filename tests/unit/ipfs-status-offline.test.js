// GET /api/ipfs/status with the daemon unreachable: the IPFS page has an Offline state, so the status
// reports daemonOnline: false instead of rejecting (which, before async route errors were forwarded,
// stopped the whole server).
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

test('getStatus reports the daemon offline when the IPFS API refuses connections', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ipfs-status-'))
  const saved = { data: process.env.VOID_DATA_DIR, api: process.env.IPFS_API_URL }
  process.env.VOID_DATA_DIR = dir
  process.env.IPFS_API_URL = 'http://127.0.0.1:9'
  t.after(() => {
    process.env.VOID_DATA_DIR = saved.data
    process.env.IPFS_API_URL = saved.api
    fs.rmSync(dir, { recursive: true, force: true })
  })
  const ipfs = require('../../server/services/ipfs-service')

  const status = await ipfs.getStatus()
  assert.equal(status.daemonOnline, false)
  assert.equal(status.peerId, null)
  assert.equal(status.nat, null)
  assert.equal(status.metrics.totalPins, 0)
})

test('GET /api/ipfs/daemon/check answers online: false when the daemon is unreachable', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ipfs-check-'))
  const saved = { data: process.env.VOID_DATA_DIR, api: process.env.IPFS_API_URL }
  process.env.VOID_DATA_DIR = dir
  process.env.IPFS_API_URL = 'http://127.0.0.1:9'
  t.after(() => {
    process.env.VOID_DATA_DIR = saved.data
    process.env.IPFS_API_URL = saved.api
    fs.rmSync(dir, { recursive: true, force: true })
  })
  const express = require('express')
  const http = require('node:http')
  const app = express()
  app.use('/api/ipfs', require('../../server/routes/ipfs'))
  const server = http.createServer(app)
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())

  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/ipfs/daemon/check`)
  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), { success: true, online: false })
})
