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
  const noted = []
  const logged = []
  const ipfs = {
    online: async () => online,
    addRecord: async (bytes, cid) => (added.push(cid), cid),
    notePins: async (pins) => { noted.push(pins) }
  }
  const features = { isEnabled: (name) => name !== 'ipfs' || ipfsOn }
  return { dir, store, ipfs, added, noted, logged, restore: createRecordRestore({ store, ipfs, features, log: (line) => logged.push(line) }) }
}

// Puts a record on disk the way a restore does: its object file and its log line, behind the store's back
const restoreOnDisk = async (dir, rec, origin) => {
  const other = tmp()
  await createRecordStore({ dir: other }).add({ ...rec, origin })
  fs.mkdirSync(path.join(dir, 'objects'), { recursive: true })
  fs.copyFileSync(path.join(other, 'objects', `${rec.cid}.json`), path.join(dir, 'objects', `${rec.cid}.json`))
  fs.appendFileSync(path.join(dir, 'log.jsonl'), fs.readFileSync(path.join(other, 'log.jsonl')))
}

test('afterRestore reloads the store, answers before the re-pin, then pins every own record again with one registry note', async () => {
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

  let release
  const gate = new Promise((resolve) => { release = resolve })
  ctx.ipfs.online = () => gate.then(() => true)
  assert.deepEqual(await ctx.restore.afterRestore(), { own: 2, repin: 'started' })
  assert.deepEqual(ctx.added, [], 'nothing pinned before the restore answers')
  assert.equal(await ctx.store.isOwn(restored.cid), true, 'the restored record is in the index')
  assert.equal(await ctx.store.headOf(author), mirrored.cid)

  release()
  assert.deepEqual(await ctx.restore.settled(), { repinned: 2, failed: 0, skipped: null })
  assert.deepEqual(ctx.added.sort(), [kept.cid, restored.cid].sort())
  assert.equal(ctx.noted.length, 1, 'one registry write for the whole re-pin')
  assert.deepEqual(ctx.noted[0].map((p) => p.cid).sort(), [kept.cid, restored.cid].sort())
  assert.match(ctx.logged.at(-1), /pinned again: 2 of 2/)
})

test('the re-pin counts an own record whose object is missing or that IPFS refuses or names otherwise', async () => {
  const ctx = setup()
  const [a, b, c, d] = ['A.', 'B.', 'C.', 'D.'].map((text, i) => record(text, { createdAt: `2026-12-11T00:00:0${i}.000Z` }))
  for (const r of [a, b, c, d]) await ctx.store.add({ ...r, origin: ORIGIN.OWN })
  fs.unlinkSync(path.join(ctx.dir, 'objects', `${a.cid}.json`))
  ctx.ipfs.addRecord = async (bytes, cid) => {
    if (cid === b.cid) throw new Error('node refused')
    return cid === c.cid ? 'bafkreisomethingelse' : cid
  }
  await ctx.restore.afterRestore()
  assert.deepEqual(await ctx.restore.settled(), { repinned: 1, failed: 3, skipped: null })
  assert.deepEqual(ctx.noted[0].map((p) => p.cid), [d.cid])
  assert.equal(ctx.noted[0][0].size, d.bytes.length)
})

test('afterRestore still reloads but pins nothing when the IPFS feature is off or the node does not answer', async () => {
  const off = setup({ ipfsOn: false })
  await restoreOnDisk(off.dir, record('Own.'), ORIGIN.OWN)
  assert.deepEqual(await off.restore.afterRestore(), { own: 1, repin: 'skipped', reason: 'The IPFS feature is off' })

  const offline = setup({ online: false })
  await restoreOnDisk(offline.dir, record('Own.'), ORIGIN.OWN)
  assert.deepEqual(await offline.restore.afterRestore(), { own: 1, repin: 'started' })
  assert.deepEqual(await offline.restore.settled(), { repinned: 0, failed: 0, skipped: 'The IPFS node did not answer' })
  for (const ctx of [off, offline]) {
    assert.deepEqual(ctx.added, [])
    assert.deepEqual(ctx.noted, [])
  }
})

test('afterRestore with no own records asks nothing of IPFS', async () => {
  const ctx = setup()
  ctx.ipfs.online = async () => assert.fail('the node is not asked')
  assert.deepEqual(await ctx.restore.afterRestore(), { own: 0, repin: 'none' })
})
