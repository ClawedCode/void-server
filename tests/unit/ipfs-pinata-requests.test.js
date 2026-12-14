// Requests to Pinata from the IPFS service: the path is sent with its query, and GET /api/ipfs/pinata/pins answers
// the pinned files. Pinata is a stub HTTP server on loopback; https.request is pointed at it, so the real Pinata API
// is never called.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ipfs-pinata-requests-'))
process.env.VOID_DATA_DIR = dataDir
const JWT = 'stub-jwt'
const writeConfig = (pinata) => fs.writeFileSync(path.join(dataDir, 'ipfs.json'), JSON.stringify({ enabled: true, apiUrl: 'http://127.0.0.1:9', pinata }), { mode: 0o600 })
writeConfig({ enabled: true, jwt: JWT, gateway: 'https://gateway.pinata.cloud/ipfs' })

const http = require('node:http')
const https = require('node:https')
const express = require('express')
const { listen } = require('./helpers/http-server')
const { errorHandler } = require('../../server/middleware/error-handler')
const ipfsService = require('../../server/services/ipfs-service')
const ipfsRoutes = require('../../server/routes/ipfs')

test.after(() => fs.rmSync(dataDir, { recursive: true, force: true }))

const ROWS = [{ ipfs_pin_hash: 'bafkreiaaa', size: 10 }, { ipfs_pin_hash: 'bafkreibbb', size: 20 }]

// A stub of Pinata's pin list: `count` is the total it reports, `fail` a status to answer instead, `raw` a body that
// is not JSON, `drop` closes the connection without an answer. Every https request goes to it.
const startPinata = async (t, { fail = null, count = ROWS.length, raw = null, drop = false } = {}) => {
  const calls = []
  const app = express()
  app.use((req, res) => {
    calls.push({ method: req.method, path: req.path, query: { ...req.query }, auth: req.get('authorization') })
    if (drop) return req.socket.destroy()
    if (fail) return res.status(fail).json({ error: 'stub failure' })
    if (raw) return res.type('text/html').send(raw)
    res.json({ count, rows: ROWS })
  })
  const { port } = await listen(app, t)
  t.mock.method(https, 'request', (options, callback) => http.request({ ...options, hostname: '127.0.0.1', port }, callback))
  t.mock.method(console, 'log', () => {})
  t.mock.method(console, 'error', () => {})
  return { calls }
}

const startApi = async (t) => {
  const app = express()
  app.use(express.json())
  app.use('/api/ipfs', ipfsRoutes)
  app.use(errorHandler)
  const { url } = await listen(app, t)
  return async (route) => {
    const res = await fetch(`${url}/api/ipfs${route}`)
    return { status: res.status, body: await res.json() }
  }
}

test('listPinataFiles asks for the pinned files with its query intact', async (t) => {
  const { calls } = await startPinata(t)
  const list = await ipfsService.listPinataFiles()
  assert.deepEqual(list, { pins: ROWS, total: 2, truncated: false })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].path, '/data/pinList')
  assert.deepEqual(calls[0].query, { status: 'pinned', pageLimit: '1000', includeCount: 'true' })
  assert.equal(calls[0].auth, `Bearer ${JWT}`)
})

test('GET /api/ipfs/pinata/pins answers the pinned files', async (t) => {
  await startPinata(t)
  const get = await startApi(t)
  const res = await get('/pinata/pins')
  assert.equal(res.status, 200)
  assert.deepEqual(res.body, { success: true, count: 2, total: 2, truncated: false, pins: ROWS })
})

test('a Pinata error reaches the client as a 502 with its status, not as a 400 with a list', async (t) => {
  await startPinata(t, { fail: 401 })
  const get = await startApi(t)
  const res = await get('/pinata/pins')
  assert.equal(res.status, 502)
  assert.equal(res.body.success, false)
  assert.match(res.body.error, /401/)
})

test('without a JWT the request is refused before anything is sent', async (t) => {
  const { calls } = await startPinata(t)
  writeConfig({ enabled: true, jwt: '' })
  t.after(() => writeConfig({ enabled: true, jwt: JWT }))
  await assert.rejects(ipfsService.listPinataFiles(), /Pinata JWT not configured/)
  assert.equal(calls.length, 0)
})

test('a list cut at the limit says how many Pinata holds and that it is truncated', async (t) => {
  await startPinata(t, { count: 1500 })
  const get = await startApi(t)
  const res = await get('/pinata/pins')
  assert.equal(res.status, 200)
  assert.equal(res.body.count, 2)
  assert.equal(res.body.total, 1500)
  assert.equal(res.body.truncated, true)
})

test('a 2xx answer that is not JSON rejects with 502 instead of throwing', async (t) => {
  await startPinata(t, { raw: '<html>maintenance</html>' })
  await assert.rejects(ipfsService.listPinataFiles(), (err) => err.status === 502 && /not JSON/.test(err.message))
  const get = await startApi(t)
  const res = await get('/pinata/pins')
  assert.equal(res.status, 502)
  assert.match(res.body.error, /not JSON/)
})

test('a connection closed without an answer rejects with 502', async (t) => {
  await startPinata(t, { drop: true })
  await assert.rejects(ipfsService.listPinataFiles(), (err) => err.status === 502 && /request failed/.test(err.message))
})
