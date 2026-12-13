// getBlock and pinCid against a stub IPFS daemon: the request each sends, what each resolves, and how each fails.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')

const CID = 'bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy'

// One stub daemon for the file; each test sets how it answers
let answer = (req, res) => res.end()
const requests = []
const server = http.createServer((req, res) => {
  requests.push({ method: req.method, url: req.url })
  req.resume()
  req.on('end', () => answer(req, res))
})
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ipfs-block-pin-'))
const saved = { data: process.env.VOID_DATA_DIR, api: process.env.IPFS_API_URL }
let ipfs

test.before(async () => {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  process.env.VOID_DATA_DIR = dir
  process.env.IPFS_API_URL = `http://127.0.0.1:${server.address().port}`
  ipfs = require('../../server/services/ipfs-service')
})

test.after(() => {
  server.close()
  process.env.VOID_DATA_DIR = saved.data
  process.env.IPFS_API_URL = saved.api
  fs.rmSync(dir, { recursive: true, force: true })
})

test.beforeEach(() => {
  requests.length = 0
})

const registry = () => JSON.parse(fs.readFileSync(path.join(dir, 'ipfs', 'pins.json'), 'utf8')).pins

test('getBlock posts block/get for the CID and resolves the raw bytes', async () => {
  const bytes = Buffer.from([0, 1, 2, 255, 10, 13])
  answer = (req, res) => res.end(bytes)
  const got = await ipfs.getBlock(CID)
  assert.ok(Buffer.isBuffer(got))
  assert.ok(got.equals(bytes))
  assert.deepEqual(requests, [{ method: 'POST', url: `/api/v0/block/get?arg=${CID}` }])
})

test('getBlock encodes the CID into the query, so nothing can be appended to it', async () => {
  answer = (req, res) => res.end('x')
  await ipfs.getBlock(`${CID}&offline=true`)
  assert.equal(requests[0].url, `/api/v0/block/get?arg=${CID}%26offline%3Dtrue`)
})

test('getBlock rejects TOO_LARGE once more than maxBytes arrive, and accepts exactly maxBytes', async () => {
  answer = (req, res) => res.end(Buffer.alloc(100, 1))
  assert.equal((await ipfs.getBlock(CID, { maxBytes: 100 })).length, 100)
  await assert.rejects(ipfs.getBlock(CID, { maxBytes: 99 }), (err) => err.code === 'TOO_LARGE')
})

test('getBlock rejects with the status when the daemon answers an error', async () => {
  answer = (req, res) => {
    res.statusCode = 500
    res.end('{"Message":"block not found"}')
  }
  await assert.rejects(ipfs.getBlock(CID), /IPFS API error: 500/)
})

test('getBlock rejects with a timeout when the daemon does not answer in time', async () => {
  answer = () => {} // never answers
  await assert.rejects(ipfs.getBlock(CID, { timeout: 100 }), /IPFS API timeout/)
})

test('pinCid posts pin/add for the CID and notes it in the registry as a record, once', async () => {
  answer = (req, res) => res.end(JSON.stringify({ Pins: [CID] }))
  await ipfs.pinCid(CID, { name: 'a record', size: 321 })
  await ipfs.pinCid(CID, { name: 'a record', size: 321 })
  assert.deepEqual(requests, [
    { method: 'POST', url: `/api/v0/pin/add?arg=${CID}` },
    { method: 'POST', url: `/api/v0/pin/add?arg=${CID}` }
  ])
  const pins = registry().filter((p) => p.cid === CID)
  assert.equal(pins.length, 1)
  assert.equal(pins[0].name, 'a record')
  assert.equal(pins[0].type, 'record')
  assert.equal(pins[0].size, 321)
  assert.equal(pins[0].source, 'void-record-import')
  assert.match(pins[0].gatewayUrl, new RegExp(`/${CID}$`))
})

test('pinCid rejects and notes nothing when the daemon refuses the pin', async () => {
  const other = 'bafkreiabcdefghijklmnopqrstuvwxyz234567abcdefghijklmnopqrstu'
  answer = (req, res) => {
    res.statusCode = 500
    res.end('{"Message":"pin failed"}')
  }
  await assert.rejects(ipfs.pinCid(other), /IPFS API error: 500/)
  assert.equal(registry().some((p) => p.cid === other), false)
})

test('addRecordBlock adds a CID v1 raw block, resolves the node\'s CID and writes no registry entry', async () => {
  const cid = 'bafkreiaddrecordblockaddrecordblockaddrecordblockaddrecordbl'
  answer = (req, res) => res.end(JSON.stringify({ Hash: cid, Name: `record-${cid}` }))
  assert.equal(await ipfs.addRecordBlock(Buffer.from('{"record":1}'), cid), cid)
  assert.deepEqual(requests, [{ method: 'POST', url: '/api/v0/add?pin=true&cid-version=1&raw-leaves=true&hash=sha2-256' }])
  assert.equal(registry().some((p) => p.cid === cid), false)
})

test('addRecordBlock gives up after its timeout', async () => {
  answer = () => {} // never answers
  await assert.rejects(ipfs.addRecordBlock(Buffer.from('x'), CID, { timeout: 100 }), /IPFS API timeout/)
})

test('addPinsToRegistry notes new pins newest first with one write and skips ones already noted', async () => {
  const pins = await Promise.all(['bafkreibulkone', 'bafkreibulktwo', CID].map((cid, i) => ipfs.recordPin(cid, i + 1)))
  assert.equal(await ipfs.addPinsToRegistry([...pins, pins[0]]), 2, CID + ' is already noted')
  const all = registry()
  assert.deepEqual(all.slice(0, 2).map((p) => p.cid), ['bafkreibulktwo', 'bafkreibulkone'])
  assert.equal(all.filter((p) => p.cid === CID).length, 1)
  assert.equal(all[0].source, 'void-record')
  assert.equal(all[0].type, 'record')
  assert.equal(await ipfs.addPinsToRegistry(pins), 0)
})
