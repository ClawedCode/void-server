// Request body limits through the real middleware chain (owner gate, app-wide JSON parser, routes,
// error handler, in server/index.js's order): each listed route takes a body just under its limit and refuses one just over it
// with 413. Also the IPFS upload (raw bytes for every content type, temp file always removed) and
// the directory pin (data dir only, symlinks included).
const os = require('os')
const fs = require('fs')
const path = require('path')
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'body-limits-'))
const DATA = path.join(ROOT, 'data')
fs.mkdirSync(DATA)
process.env.VOID_DATA_DIR = DATA
process.env.FEDERATION_RATE_LIMIT_MAX = '1000'

const test = require('node:test')
const assert = require('node:assert/strict')
const http = require('http')
const express = require('express')
require('../../server/lib/async-routes') // as server/index.js: async route errors reach the error handler
const { loadOrCreateKey, getKey } = require('../../server/services/owner-key-service')
const { ownerGate } = require('../../server/middleware/owner-gate')
const { errorHandler } = require('../../server/middleware/error-handler')
const { createJsonBodyParser, FEDERATION_MAX_BODY_SIZE, FEDERATION_MAX_MEMORY_IMPORT_SIZE } = require('../../server/middleware/body-parser')
const federationRoutes = require('../../server/routes/federation')
const backupRoutes = require('../../server/routes/backup')
const ipfsRoutes = require('../../server/routes/ipfs')
const ipfsService = require('../../server/services/ipfs-service')

loadOrCreateKey(fs.mkdtempSync(path.join(os.tmpdir(), 'body-limits-key-')))

const KB = 1024
const MB = 1024 * 1024

const startApp = async (t) => {
  const app = express()
  app.use(ownerGate)
  app.use(createJsonBodyParser(express, { getPlugins: () => [] }))
  app.use('/api/federation', federationRoutes)
  app.use('/api/backup', backupRoutes)
  app.use('/api/ipfs', ipfsRoutes)
  app.use(errorHandler)
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  t.after(() => new Promise(resolve => server.close(resolve)))
  const { port } = server.address()
  return (route, body, { type = 'application/json', owner = true } = {}) => new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port,
      method: 'POST',
      path: route,
      headers: {
        'content-type': type,
        'content-length': Buffer.byteLength(body),
        ...(owner ? { authorization: `Bearer ${getKey()}` } : {})
      }
    }, res => {
      let data = ''
      res.on('data', chunk => { data += chunk })
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(data) }))
    })
    // A refused upload may close the socket before the whole body is written
    req.on('error', err => (err.code === 'EPIPE' || err.code === 'ECONNRESET' ? null : reject(err)))
    req.end(body)
  })
}

// A JSON object of exactly `bytes` bytes: {"pad":"xxx..."} (no fields the routes look for)
const jsonOfSize = (bytes) => JSON.stringify({ pad: 'x'.repeat(bytes - '{"pad":""}'.length) })

const assertLimit = async (post, route, limit, refusedStatus) => {
  const under = await post(route, jsonOfSize(limit - KB))
  assert.equal(under.status, refusedStatus, `${route} under the limit reaches the handler`)
  const over = await post(route, jsonOfSize(limit + KB))
  assert.equal(over.status, 413, `${route} over the limit`)
}

test('federation imports and messages take bodies up to their documented limits', async (t) => {
  const post = await startApp(t)
  assert.equal(FEDERATION_MAX_MEMORY_IMPORT_SIZE, 10 * MB)
  assert.equal(FEDERATION_MAX_BODY_SIZE, 5 * MB)

  // Above the 100 kB default: reaches the handler, which wants exportData
  const mid = await post('/api/federation/memories/import', jsonOfSize(150 * KB))
  assert.equal(mid.status, 400)
  assert.match(mid.body.error, /exportData/)

  await assertLimit(post, '/api/federation/memories/import', FEDERATION_MAX_MEMORY_IMPORT_SIZE, 400)
  await assertLimit(post, '/api/federation/audio/import', FEDERATION_MAX_BODY_SIZE, 400)
})

test('server/index.js mounts the owner, degraded and feature gates before the JSON parser', () => {
  const source = fs.readFileSync(path.join(__dirname, '../../server/index.js'), 'utf8')
  const parser = source.indexOf('app.use(createJsonBodyParser(')
  assert.ok(parser > 0)
  for (const gate of ['app.use(ownerGate)', 'app.use(createDegradedGate(', 'app.use(createFeatureGate(']) {
    const at = source.indexOf(gate)
    assert.ok(at > 0 && at < parser, `${gate} runs before the parser`)
  }
})

test('a stranger\'s oversized, malformed body is refused by the owner gate without being parsed', async (t) => {
  const post = await startApp(t)
  // Over the 16 MB imagegen cap and not JSON: parsing would answer 413 or 400
  const junk = `{${'x'.repeat(17 * MB)}`
  for (const route of ['/api/imagegen/generate', '/api/backup/restore/upload', '/api/ipfs/pin/directory']) {
    const res = await post(route, junk, { owner: false })
    assert.equal(res.status, 401, route)
  }
  // The owner's malformed body is parsed and refused by the parser
  assert.equal((await post('/api/ipfs/pin/directory', '{not json')).status, 400)
})

test('other federation routes keep the 100 kB default', async (t) => {
  const post = await startApp(t)
  const over = await post('/api/federation/verify/challenge', jsonOfSize(100 * KB + KB))
  assert.equal(over.status, 413)
})

test('backup restore upload takes a 64 MB export, after the owner check', async (t) => {
  const post = await startApp(t)
  // Parsed (no metadata -> 400), then refused over 64 MB
  await assertLimit(post, '/api/backup/restore/upload', 64 * MB, 400)
  const stranger = await post('/api/backup/restore/upload', jsonOfSize(2 * MB), { owner: false })
  assert.equal(stranger.status, 401)
})

test('IPFS pin/file gets raw bytes for a JSON upload and always removes its temp file', async (t) => {
  const post = await startApp(t)
  const original = { checkDaemon: ipfsService.checkDaemon, pinFile: ipfsService.pinFile }
  t.after(() => Object.assign(ipfsService, original))
  ipfsService.checkDaemon = async () => ({ online: true })
  const seen = []
  ipfsService.pinFile = async (filePath, opts) => {
    seen.push({ filePath, bytes: fs.readFileSync(filePath, 'utf8'), opts })
    return { cid: 'bafy-test', name: opts.name }
  }

  const json = JSON.stringify({ hello: 'world', big: 'y'.repeat(200 * KB) })
  const ok = await post('/api/ipfs/pin/file?filename=notes.json', json)
  assert.equal(ok.status, 200)
  assert.equal(ok.body.pin.cid, 'bafy-test')
  assert.equal(seen[0].bytes, json)
  assert.equal(seen[0].opts.name, 'notes.json')
  assert.equal(fs.existsSync(seen[0].filePath), false)

  ipfsService.pinFile = async (filePath) => {
    seen.push({ filePath })
    throw new Error('pin failed')
  }
  const failed = await post('/api/ipfs/pin/file?filename=x.bin', 'raw', { type: 'application/octet-stream' })
  assert.equal(failed.status, 500)
  assert.equal(fs.existsSync(seen[1].filePath), false)
})

test('IPFS pin/directory accepts only directories inside the data dir', async (t) => {
  const post = await startApp(t)
  const original = { checkDaemon: ipfsService.checkDaemon, pinDirectory: ipfsService.pinDirectory }
  t.after(() => Object.assign(ipfsService, original))
  ipfsService.checkDaemon = async () => ({ online: true })
  const pinned = []
  ipfsService.pinDirectory = async (dir) => { pinned.push(dir); return { cid: 'bafy-dir' } }

  const inside = path.join(DATA, 'site')
  const sibling = path.join(ROOT, 'data-old')
  fs.mkdirSync(inside)
  fs.mkdirSync(sibling)
  fs.symlinkSync(sibling, path.join(DATA, 'escape'))
  fs.writeFileSync(path.join(DATA, 'file.txt'), 'x')
  const pin = (dirPath) => post('/api/ipfs/pin/directory', JSON.stringify({ path: dirPath }))

  assert.equal((await pin(sibling)).status, 400)
  assert.equal((await pin(path.join(DATA, 'escape'))).status, 400)
  assert.equal((await pin('../data-old')).status, 400)
  assert.equal((await pin(path.join(DATA, 'file.txt'))).status, 400)
  assert.equal((await pin(path.join(DATA, 'missing'))).status, 404)
  assert.equal((await pin('')).status, 400)
  assert.deepEqual(pinned, [])

  const ok = await pin('site')
  assert.equal(ok.status, 200)
  assert.deepEqual(pinned, [fs.realpathSync(inside)])
})
