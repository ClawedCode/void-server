// Record import: fetch a record and what it depends on from a fake IPFS, verify, then pin and store.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const nacl = require('tweetnacl')
const bs58Pkg = require('bs58')
const bs58 = bs58Pkg.default || bs58Pkg

const { buildRecord, cidOf } = require('../../server/services/federation/records/record-format')
const { createRecordStore, ORIGIN } = require('../../server/services/federation/records/record-store')
const { createRecordImporter } = require('../../server/services/federation/records/record-import')

const keys = nacl.sign.keyPair.fromSeed(Buffer.alloc(32, 3))
const author = bs58.encode(keys.publicKey)
const sign = (m) => bs58.encode(nacl.sign.detached(Buffer.from(m, 'utf-8'), keys.secretKey))
const snapshot = (text) => ({ text, context: '', category: 'emergence', tags: ['a'], importance: 0.5, stage: 1, timestamp: '2026-12-10T00:00:00.000Z' })
let tick = 0
const make = (fields) => buildRecord({ author, createdAt: new Date(Date.UTC(2026, 11, 11, 0, 0, tick++)).toISOString(), prev: null, root: null, target: null, memory: null, note: null, ...fields }, sign)
const publish = (text = 'one') => make({ kind: 'publish', memory: snapshot(text) })
const patch = (root, target, text) => make({ kind: 'patch', root, target, prev: target, memory: snapshot(text) })

function setup(records = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'record-import-'))
  const store = createRecordStore({ dir })
  const blocks = new Map(records.map((r) => [r.cid, r.bytes]))
  const calls = { get: [], pin: [] }
  const behaviour = { getError: null }
  const ipfs = {
    getBlock: async (cid) => {
      calls.get.push(cid)
      if (behaviour.getError) throw behaviour.getError
      if (!blocks.has(cid)) throw new Error('not found')
      return blocks.get(cid)
    },
    pinCid: async (cid) => { calls.pin.push(cid) }
  }
  const importer = createRecordImporter({ store, ipfs })
  return { dir, store, blocks, calls, behaviour, importer, ipfs }
}

const cleanup = (ctx) => fs.rmSync(ctx.dir, { recursive: true, force: true })
const rejectsWith = (promise, status, message) => assert.rejects(promise, (e) => e.status === status && (message === undefined || e.message === message))

test('a publish imports', async (t) => {
  const p = publish()
  const ctx = setup([p])
  t.after(() => cleanup(ctx))
  const result = await ctx.importer.fetchWithDependencies(p.cid)
  assert.deepEqual(result.added, [p.cid])
  assert.equal(result.root, p.cid)
  assert.equal(result.cid, p.cid)
  assert.equal(result.record.kind, 'publish')
  assert.equal((await ctx.store.get(p.cid)).origin, ORIGIN.CID_IMPORT)
  assert.deepEqual(ctx.calls.pin, [p.cid])
})

test('a patch imports with its root and target, dependencies first', async (t) => {
  const p = publish()
  const a = patch(p.cid, p.cid, 'two')
  const b = patch(p.cid, a.cid, 'three')
  const ctx = setup([p, a, b])
  t.after(() => cleanup(ctx))
  const result = await ctx.importer.fetchWithDependencies(b.cid)
  assert.equal(result.root, p.cid)
  assert.deepEqual(result.added, [p.cid, a.cid, b.cid])
  assert.deepEqual(ctx.calls.pin, [p.cid, a.cid, b.cid])
  for (const r of [p, a, b]) assert.equal(await ctx.store.has(r.cid), true)
})

test('importing again fetches nothing and adds nothing', async (t) => {
  const p = publish()
  const a = patch(p.cid, p.cid, 'two')
  const ctx = setup([p, a])
  t.after(() => cleanup(ctx))
  await ctx.importer.fetchWithDependencies(a.cid)
  ctx.calls.get.length = 0
  ctx.calls.pin.length = 0
  const result = await ctx.importer.fetchWithDependencies(a.cid)
  assert.deepEqual(result.added, [])
  assert.equal(result.root, p.cid)
  assert.deepEqual(ctx.calls.get, [])
  assert.deepEqual(ctx.calls.pin, [])
})

test('a held patch still has its missing dependencies fetched', async (t) => {
  const p = publish()
  const a = patch(p.cid, p.cid, 'two')
  const ctx = setup([p, a])
  t.after(() => cleanup(ctx))
  await ctx.store.add({ cid: a.cid, bytes: a.bytes, origin: ORIGIN.CID_IMPORT })
  const result = await ctx.importer.fetchWithDependencies(a.cid)
  assert.deepEqual(result.added, [p.cid])
  assert.deepEqual(ctx.calls.get, [p.cid])
})

test('bytes that are not a record are 400 and nothing is stored or pinned', async (t) => {
  const junk = Buffer.from('hello')
  const cid = cidOf(junk)
  const ctx = setup()
  ctx.blocks.set(cid, junk)
  t.after(() => cleanup(ctx))
  await rejectsWith(ctx.importer.fetchWithDependencies(cid), 400, `Not a valid record: ${cid}`)
  assert.equal(await ctx.store.has(cid), false)
  assert.deepEqual(ctx.calls.pin, [])
})

test('a block over the cap is 400, any other fetch failure is 502, nothing stored', async (t) => {
  const p = publish()
  const ctx = setup([p])
  t.after(() => cleanup(ctx))
  ctx.behaviour.getError = Object.assign(new Error('big'), { code: 'TOO_LARGE' })
  await rejectsWith(ctx.importer.fetchWithDependencies(p.cid), 400)
  ctx.behaviour.getError = new Error('timeout')
  await rejectsWith(ctx.importer.fetchWithDependencies(p.cid), 502, `Could not fetch ${p.cid} from IPFS`)
  assert.equal(await ctx.store.has(p.cid), false)
  assert.deepEqual(ctx.calls.pin, [])
})

test('a patch whose target block is missing is 502 and the patch is not stored', async (t) => {
  const p = publish()
  const a = patch(p.cid, p.cid, 'two')
  const b = patch(p.cid, a.cid, 'three')
  const ctx = setup([p, b])
  t.after(() => cleanup(ctx))
  await rejectsWith(ctx.importer.fetchWithDependencies(b.cid), 502, `Could not fetch ${a.cid} from IPFS`)
  assert.equal(await ctx.store.has(b.cid), false)
  assert.equal(await ctx.store.has(p.cid), false)
  assert.deepEqual(ctx.calls.pin, [])
})

test('a CID that is not a record CID is 400 with no fetch', async (t) => {
  const ctx = setup()
  t.after(() => cleanup(ctx))
  for (const bad of ['QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG', 'not-a-cid']) {
    await rejectsWith(ctx.importer.fetchWithDependencies(bad), 400, 'Not a record CID')
  }
  assert.deepEqual(ctx.calls.get, [])
})

test('a chain of 51 patches is 400 and nothing is stored', async (t) => {
  const p = publish()
  const all = [p]
  for (let i = 0; i < 51; i++) all.push(patch(p.cid, all[all.length - 1].cid, `v${i}`))
  const ctx = setup(all)
  t.after(() => cleanup(ctx))
  await rejectsWith(ctx.importer.fetchWithDependencies(all[all.length - 1].cid), 400, 'This record depends on too many others')
  assert.deepEqual(await ctx.store.list(), [])
  assert.deepEqual(ctx.calls.pin, [])
})

test('an annotate whose root is a patch is 400', async (t) => {
  const p = publish()
  const a = patch(p.cid, p.cid, 'two')
  const n = make({ kind: 'annotate', root: a.cid, target: a.cid, note: 'hi' })
  const ctx = setup([p, a, n])
  t.after(() => cleanup(ctx))
  await rejectsWith(ctx.importer.fetchWithDependencies(n.cid), 400)
  assert.deepEqual(await ctx.store.list(), [])
})

test('a target that belongs to another root is 400', async (t) => {
  const p = publish('one')
  const q = publish('other')
  const a = patch(q.cid, q.cid, 'two')
  const bad = patch(p.cid, a.cid, 'three')
  const ctx = setup([p, q, a, bad])
  t.after(() => cleanup(ctx))
  await rejectsWith(ctx.importer.fetchWithDependencies(bad.cid), 400)
  assert.deepEqual(await ctx.store.list(), [])
})

test('a pin failure is 502', async (t) => {
  const p = publish()
  const ctx = setup([p])
  t.after(() => cleanup(ctx))
  ctx.ipfs.pinCid = async () => { throw new Error('down') }
  await rejectsWith(ctx.importer.fetchWithDependencies(p.cid), 502)
  assert.equal(await ctx.store.has(p.cid), false)
})
