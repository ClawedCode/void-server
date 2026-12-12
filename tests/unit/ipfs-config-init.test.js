// First boot: several callers load the IPFS config at once (status, the routes, the dashboard) while
// data/ipfs.json is still being created from the template. None may see a half-written file.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ipfs-init-'))
process.env.VOID_DATA_DIR = dir
const ipfs = require('../../server/services/ipfs-service')

test('concurrent loadConfig calls on a fresh data dir all read a complete config', async (t) => {
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const results = await Promise.allSettled(Array.from({ length: 50 }, () => ipfs.loadConfig()))
  const failed = results.filter(r => r.status === 'rejected').map(r => r.reason.message)
  assert.deepEqual(failed, [])
  for (const r of results) assert.equal(typeof r.value.apiUrl, 'string')
})
