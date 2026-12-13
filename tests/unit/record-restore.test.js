// After a snapshot restore: the record store reloads and own records are pinned again on the IPFS node.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const nacl = require('tweetnacl')
const bs58Pkg = require('bs58')
const bs58 = bs58Pkg.default || bs58Pkg

const { buildRecord } = require('../../server/services/federation/records/record-format')
const { createRecordStore, ORIGIN, peerOrigin } = require('../../server/services/federation/records/record-store')
const { createRecordRestore } = require('../../server/services/federation/records/record-restore')

const { publicKey, secretKey } = nacl.sign.keyPair.fromSeed(Buffer.alloc(32, 7))
const author = bs58.encode(publicKey)
const sign = (m) => bs58.encode(nacl.sign.detached(Buffer.from(m, 'utf-8'), secretKey))
const record = (text, over = {}) => buildRecord({
  kind: 'publish',
  author,
  createdAt: '2026-12-11T00:00:00.000Z',
  prev: null,
  root: null,
  target: null,
  memory: { text, context: '', category: 'emergence', tags: [], importance: 0.5, stage: 1, timestamp: '2026-12-10T00:00:00.000Z' },
  note: null,
  ...over
}, sign)

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'record-restore-'))

function setup({ online = true, ipfsOn = true } = {}) {
  const dir = tmp()
  const store = createRecordStore({ dir })
  const added = []
  const ipfs = {
    online: async () => online,
    addRecord: async (bytes, cid) => (added.push(cid), cid)
  }
  const features = { isEnabled: (name) => name !== 'ipfs' || ipfsOn }
  return { dir, store, ipfs, added, restore: createRecordRestore({ store, ipfs, features }) }
}

// Puts a record on disk the way a restore does: its object file and its log line, behind the store's back
const restoreOnDisk = async (dir, rec, origin) => {
  const other = tmp()
  await createRecordStore({ dir: other }).add({ ...rec, origin })
  fs.mkdirSync(path.join(dir, 'objects'), { recursive: true })
  fs.copyFileSync(path.join(other, 'objects', `${rec.cid}.json`), path.join(dir, 'objects', `${rec.cid}.json`))
  fs.appendFileSync(path.join(dir, 'log.jsonl'), fs.readFileSync(path.join(other, 'log.jsonl')))
}

test('afterRestore reloads the store and pins every own record again, and only own ones', async () => {
  const ctx = setup()
  const kept = record('Kept.')
  await ctx.store.add({ ...kept, origin: ORIGIN.OWN })
  assert.equal(await ctx.store.has(kept.cid), true) // the store has loaded and holds its index
  const restored = record('Restored.', { createdAt: '2026-12-11T00:00:01.000Z', prev: kept.cid })
  const imported = record('Imported.', { createdAt: '2026-12-11T00:00:02.000Z' })
  const mirrored = record('Mirrored.', { createdAt: '2026-12-11T00:00:03.000Z' })
  await restoreOnDisk(ctx.dir, restored, ORIGIN.OWN)
  await restoreOnDisk(ctx.dir, imported, ORIGIN.CID_IMPORT)
  await restoreOnDisk(ctx.dir, mirrored, peerOrigin('peer-1'))

  assert.deepEqual(await ctx.restore.afterRestore(), { own: 2, repinned: 2, failed: 0, skipped: null })
  assert.deepEqual(ctx.added.sort(), [kept.cid, restored.cid].sort())
  assert.equal(await ctx.store.isOwn(restored.cid), true, 'the restored record is in the index')
  assert.equal(await ctx.store.headOf(author), mirrored.cid)
})

test('afterRestore counts an own record whose object is missing or that IPFS refuses or names otherwise', async () => {
  const ctx = setup()
  const [a, b, c] = ['A.', 'B.', 'C.'].map((text, i) => record(text, { createdAt: `2026-12-11T00:00:0${i}.000Z` }))
  for (const r of [a, b, c]) await ctx.store.add({ ...r, origin: ORIGIN.OWN })
  fs.unlinkSync(path.join(ctx.dir, 'objects', `${a.cid}.json`))
  ctx.ipfs.addRecord = async (bytes, cid) => {
    if (cid === b.cid) throw new Error('node refused')
    return cid === c.cid ? 'bafkreisomethingelse' : cid
  }
  assert.deepEqual(await ctx.restore.afterRestore(), { own: 3, repinned: 0, failed: 3, skipped: null })
})

test('afterRestore still reloads but pins nothing when the IPFS feature is off or the node does not answer', async () => {
  for (const [options, reason] of [[{ ipfsOn: false }, 'The IPFS feature is off'], [{ online: false }, 'The IPFS node did not answer']]) {
    const ctx = setup(options)
    const rec = record('Own.')
    await restoreOnDisk(ctx.dir, rec, ORIGIN.OWN)
    assert.deepEqual(await ctx.restore.afterRestore(), { own: 1, repinned: 0, failed: 0, skipped: reason })
    assert.deepEqual(ctx.added, [])
  }
})

test('afterRestore with no own records asks nothing of IPFS', async () => {
  const ctx = setup()
  ctx.ipfs.online = async () => assert.fail('the node is not asked')
  assert.deepEqual(await ctx.restore.afterRestore(), { own: 0, repinned: 0, failed: 0, skipped: null })
})
