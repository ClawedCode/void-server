// pinBuffer asks the IPFS API for a CID v1 raw-leaves sha2-256 add only when cidV1Raw is set (a record's id is that
// CID; the hash is named rather than left to the node's default).
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')

test('pinBuffer requests add?pin=true, plus cid-version=1&raw-leaves=true&hash=sha2-256 with cidV1Raw', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ipfs-pin-buffer-'))
  const requested = []
  const server = http.createServer((req, res) => {
    requested.push(req.url)
    req.resume()
    req.on('end', () => res.end(JSON.stringify({ Hash: 'bafkreitest', Name: 'x' })))
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const saved = { data: process.env.VOID_DATA_DIR, api: process.env.IPFS_API_URL }
  process.env.VOID_DATA_DIR = dir
  process.env.IPFS_API_URL = `http://127.0.0.1:${server.address().port}`
  t.after(() => {
    server.close()
    process.env.VOID_DATA_DIR = saved.data
    process.env.IPFS_API_URL = saved.api
    fs.rmSync(dir, { recursive: true, force: true })
  })
  const ipfs = require('../../server/services/ipfs-service')

  await ipfs.pinBuffer(Buffer.from('plain'), { name: 'a' })
  await ipfs.pinBuffer(Buffer.from('record'), { name: 'b' }, { cidV1Raw: true })
  assert.deepEqual(requested, ['/api/v0/add?pin=true', '/api/v0/add?pin=true&cid-version=1&raw-leaves=true&hash=sha2-256'])
})
