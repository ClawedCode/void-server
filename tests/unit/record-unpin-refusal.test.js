// A published record is permanent: the unpin routes and unpinMemory refuse an own record's CID in any spelling,
// and pinMemory refuses a memory that already has a record. The own record sits in a real record store in a temp
// data directory; the IPFS calls past the guard are mocked, so nothing here needs IPFS, Neo4j or a wallet.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'record-unpin-refusal-'))
process.env.VOID_DATA_DIR = dataDir

const http = require('http')
const express = require('express')
const nacl = require('tweetnacl')
const bs58Pkg = require('bs58')
const bs58 = bs58Pkg.default || bs58Pkg
const { listen } = require('./helpers/http-server')
const { errorHandler } = require('../../server/middleware/error-handler')
const ipfsService = require('../../server/services/ipfs-service')
const { buildRecord, cidOf } = require('../../server/services/federation/records/record-format')
const { getRecordStore } = require('../../server/services/federation/records/record-store')
const memoryIpfs = require('../../server/services/federation/memory-ipfs-service')
const { getNeo4jService } = require('../../server/services/neo4j-service')
const ipfsRoutes = require('../../server/routes/ipfs')

const { publicKey, secretKey } = nacl.sign.keyPair.fromSeed(Buffer.alloc(32, 7))
const own = buildRecord({
  kind: 'publish',
  author: bs58.encode(publicKey),
  createdAt: '2026-12-11T00:00:00.000Z',
  prev: null,
  root: null,
  target: null,
  memory: { text: 'The loom holds.', context: '', category: 'emergence', tags: [], importance: 0.5, stage: 1, timestamp: '2026-12-10T00:00:00.000Z' },
  note: null
}, (m) => bs58.encode(nacl.sign.detached(Buffer.from(m, 'utf-8'), secretKey)))
const OWN = own.cid
const OWN_UPPER = `B${OWN.slice(1).toUpperCase()}`
const OTHER = cidOf(Buffer.from('not a record'))
const REFUSAL = 'This CID is a published record and cannot be unpinned. Published records are permanent.'

test.before(() => getRecordStore().add({ ...own, origin: 'own' }))
test.after(() => fs.rmSync(dataDir, { recursive: true, force: true }))

const start = async (t) => {
  const calls = {
    checkDaemon: t.mock.method(ipfsService, 'checkDaemon', async () => ({ online: true })),
    unpin: t.mock.method(ipfsService, 'unpin', async () => ({ cid: OTHER })),
    unpinFromPinata: t.mock.method(ipfsService, 'unpinFromPinata', async () => ({ success: true }))
  }
  t.mock.method(console, 'log', () => {})
  t.mock.method(console, 'error', () => {})
  const app = express()
  app.use(express.json())
  app.use('/api/ipfs', ipfsRoutes)
  app.use(errorHandler)
  const { port } = await listen(app, t)
  const del = (route) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method: 'DELETE', path: `/api/ipfs${route}` }, res => {
      let data = ''
      res.on('data', chunk => { data += chunk })
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(data) }))
    })
    req.on('error', reject)
    req.end()
  })
  return { del, calls }
}

test('DELETE /pin/:cid refuses an own record, in any spelling, and does not call the node', async (t) => {
  const { del, calls } = await start(t)
  for (const cid of [OWN, OWN_UPPER]) {
    const res = await del(`/pin/${cid}`)
    assert.equal(res.status, 409)
    assert.equal(res.body.success, false)
    assert.equal(res.body.error, REFUSAL)
  }
  assert.equal(calls.checkDaemon.mock.callCount(), 0)
  assert.equal(calls.unpin.mock.callCount(), 0)
})

test('DELETE /pin/:cid answers 400 for anything that is not one CID token', async (t) => {
  const { del, calls } = await start(t)
  for (const route of [`/pin/${OWN}%26recursive=true`, `/pin/%2Fipfs%2F${OWN}`, `/pin/${OTHER}%26recursive=true`]) {
    const res = await del(route)
    assert.equal(res.status, 400, route)
    assert.equal(res.body.error, 'Not a CID')
  }
  assert.equal(calls.unpin.mock.callCount(), 0)
})

test('DELETE /pin/:cid still unpins anything else', async (t) => {
  const { del, calls } = await start(t)
  const res = await del(`/pin/${OTHER}`)
  assert.equal(res.status, 200)
  assert.equal(res.body.success, true)
  assert.equal(calls.unpin.mock.callCount(), 1)
  assert.deepEqual(calls.unpin.mock.calls[0].arguments, [OTHER])
})

test('DELETE /pinata/pin/:cid refuses an own record, in any spelling', async (t) => {
  const { del, calls } = await start(t)
  for (const cid of [OWN, OWN_UPPER]) {
    const res = await del(`/pinata/pin/${cid}`)
    assert.equal(res.status, 409)
    assert.equal(res.body.error, REFUSAL)
  }
  const bad = await del(`/pinata/pin/${OWN}%26x`)
  assert.equal(bad.status, 400)
  assert.equal(bad.body.error, 'Not a CID')
  assert.equal(calls.unpinFromPinata.mock.callCount(), 0)
})

test('DELETE /pinata/pin/:cid still unpins anything else', async (t) => {
  const { del, calls } = await start(t)
  const res = await del(`/pinata/pin/${OTHER}`)
  assert.equal(res.status, 200)
  assert.equal(calls.unpinFromPinata.mock.callCount(), 1)
})

const graphWith = (t, cid) => {
  t.mock.method(getNeo4jService(), 'isAvailable', async () => true)
  t.mock.method(getNeo4jService(), 'read', async () => [{ cid }])
}

test('unpinMemory refuses a memory whose ipfsCid is an own record, in any spelling', async (t) => {
  const unpin = t.mock.method(ipfsService, 'unpin', async () => ({}))
  t.mock.method(getNeo4jService(), 'write', async () => { throw new Error('graph must not be written') })
  for (const cid of [OWN, OWN_UPPER]) {
    graphWith(t, cid)
    assert.deepEqual(await memoryIpfs.unpinMemory('m1'), { success: false, error: REFUSAL })
  }
  assert.equal(unpin.mock.callCount(), 0)
})

test('unpinMemory still unpins a memory pinned under another CID', async (t) => {
  const unpin = t.mock.method(ipfsService, 'unpin', async () => ({}))
  graphWith(t, OTHER)
  t.mock.method(getNeo4jService(), 'write', async () => [])
  assert.deepEqual(await memoryIpfs.unpinMemory('m1'), { success: true, memoryId: 'm1', cid: OTHER })
  assert.equal(unpin.mock.callCount(), 1)
})

test('pinMemory refuses a memory that has a record', async () => {
  assert.deepEqual(
    await memoryIpfs.pinMemory({ id: 'm1', scope: 'shared', recordRoot: 'bafkreix' }),
    { success: false, error: 'This memory is already published as a record.' }
  )
})
