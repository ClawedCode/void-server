// A published record is permanent: the unpin routes and unpinMemory refuse an own record's CID, and
// pinMemory refuses a memory that already has a record. Nothing here needs IPFS, Neo4j or a wallet.
const test = require('node:test')
const assert = require('node:assert/strict')
const http = require('http')
const express = require('express')
const { listen } = require('./helpers/http-server')
const { errorHandler } = require('../../server/middleware/error-handler')
const ipfsService = require('../../server/services/ipfs-service')
const { getRecordService } = require('../../server/services/federation/records/record-service')
const memoryIpfs = require('../../server/services/federation/memory-ipfs-service')
const { getNeo4jService } = require('../../server/services/neo4j-service')
const ipfsRoutes = require('../../server/routes/ipfs')

const OWN = 'bafkreiown'
const OTHER = 'bafkreiother'
const REFUSAL = 'This CID is a published record and cannot be unpinned. Published records are permanent.'

const start = async (t) => {
  const records = getRecordService()
  t.mock.method(records, 'isOwnRecord', async (cid) => cid === OWN)
  const calls = {
    checkDaemon: t.mock.method(ipfsService, 'checkDaemon', async () => ({ online: true })),
    unpin: t.mock.method(ipfsService, 'unpin', async () => ({ cid: OTHER })),
    unpinFromPinata: t.mock.method(ipfsService, 'unpinFromPinata', async () => ({ success: true }))
  }
  t.mock.method(console, 'log', () => {})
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

test('DELETE /pin/:cid refuses an own record and does not call the node', async (t) => {
  const { del, calls } = await start(t)
  const res = await del(`/pin/${OWN}`)
  assert.equal(res.status, 409)
  assert.equal(res.body.success, false)
  assert.equal(res.body.error, REFUSAL)
  assert.match(res.body.error, /published record/)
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

test('DELETE /pinata/pin/:cid refuses an own record', async (t) => {
  const { del, calls } = await start(t)
  const res = await del(`/pinata/pin/${OWN}`)
  assert.equal(res.status, 409)
  assert.equal(res.body.error, REFUSAL)
  assert.equal(calls.unpinFromPinata.mock.callCount(), 0)
})

test('DELETE /pinata/pin/:cid still unpins anything else', async (t) => {
  const { del, calls } = await start(t)
  const res = await del(`/pinata/pin/${OTHER}`)
  assert.equal(res.status, 200)
  assert.equal(calls.unpinFromPinata.mock.callCount(), 1)
})

test('unpinMemory refuses a memory whose ipfsCid is an own record', async (t) => {
  t.mock.method(getRecordService(), 'isOwnRecord', async (cid) => cid === OWN)
  const unpin = t.mock.method(ipfsService, 'unpin', async () => ({}))
  const write = async () => { throw new Error('graph must not be written') }
  t.mock.method(getNeo4jService(), 'isAvailable', async () => true)
  t.mock.method(getNeo4jService(), 'read', async () => [{ cid: OWN }])
  t.mock.method(getNeo4jService(), 'write', write)
  assert.deepEqual(await memoryIpfs.unpinMemory('m1'), { success: false, error: REFUSAL })
  assert.equal(unpin.mock.callCount(), 0)
})

test('unpinMemory still unpins a memory pinned under another CID', async (t) => {
  t.mock.method(getRecordService(), 'isOwnRecord', async (cid) => cid === OWN)
  const unpin = t.mock.method(ipfsService, 'unpin', async () => ({}))
  t.mock.method(getNeo4jService(), 'isAvailable', async () => true)
  t.mock.method(getNeo4jService(), 'read', async () => [{ cid: OTHER }])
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
