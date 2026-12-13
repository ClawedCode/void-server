// Record service: publish, patch, withdraw, annotate and read the history of own records, with every outside
// dependency faked.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const nacl = require('tweetnacl')
const bs58Pkg = require('bs58')
const bs58 = bs58Pkg.default || bs58Pkg

const { snapshotOf, snapshotHash, contentHash, cidDigest, cidOf, buildRecord } = require('../../server/services/federation/records/record-format')
const { createRecordStore, ORIGIN, peerOrigin } = require('../../server/services/federation/records/record-store')
const { createRecordService } = require('../../server/services/federation/records/record-service')

const { publicKey, secretKey } = nacl.sign.keyPair.fromSeed(Buffer.alloc(32, 7))
const author = bs58.encode(publicKey)
const other = nacl.sign.keyPair.fromSeed(Buffer.alloc(32, 9))
const otherAuthor = bs58.encode(other.publicKey)

const fakeMemory = (id, text) => ({
  id,
  content: { text, context: '', impact: '', significance: 'normal' },
  category: 'emergence',
  stage: 1,
  importance: 0.5,
  timestamp: '2026-12-10T00:00:00.123456789Z',
  tags: ['b', 'a'],
  scope: 'shared',
  record: null
})

// The record pointers a publish or a patch writes for `snapshot`
const pointersFor = (root, head, who, snapshot, withdrawnAt = null) => ({ root, head, author: who, hash: snapshotHash(snapshot), contentHash: contentHash(snapshot), withdrawnAt })

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'record-service-'))
  const store = createRecordStore({ dir })
  const memories = new Map([['m1', fakeMemory('m1', 'The loom holds.')], ['m2', fakeMemory('m2', 'A second thought.')]])
  const pointers = new Map()
  const keys = { [author]: secretKey, [otherAuthor]: other.secretKey }
  const signCalls = []
  const held = new Set([author])
  const wallet = { author: () => author, holds: (a) => held.has(a), sign: (a, m) => (signCalls.push(a), bs58.encode(nacl.sign.detached(Buffer.from(m, 'utf-8'), keys[a]))) }
  const addCalls = []
  const removeCalls = []
  // What the fake node pins; by default it serves none of it back, like a node that lost the blocks (a test that
  // needs the node to hold them sets getBlock to serveBlocks)
  const blocks = new Map()
  const serveBlocks = async (cid) => {
    if (!blocks.has(cid)) throw new Error('block not found')
    return blocks.get(cid)
  }
  const ipfs = {
    addRecord: async (bytes, cid) => (addCalls.push(cid), blocks.set(cid, bytes), cid),
    getBlock: async () => { throw new Error('block not found') },
    removeRecord: async (cid) => { removeCalls.push(cid) },
    listPins: async () => []
  }
  const withdrawnCalls = []
  const keptCalls = []
  // Like the real graph: the pointers show up on the memory as `record`
  const graph = {
    getMemory: async (id) => memories.get(id) || null,
    setRecordPointers: async (id, p) => {
      pointers.set(id, p)
      const memory = memories.get(id)
      if (memory) memory.record = { root: p.root, head: p.head, author: p.author, hash: p.hash, withdrawnAt: p.withdrawnAt }
    },
    markWithdrawn: async (root, at) => {
      withdrawnCalls.push([root, at])
      for (const memory of memories.values()) if (memory.record?.root === root) memory.record.withdrawnAt = at
    },
    rootInUse: async (root, exceptId) => [...memories.values()].some((m) => m.id !== exceptId && m.record?.root === root),
    setKept: async (id, at) => { keptCalls.push([id, at]) },
    memoryOfRoot: async (root) => [...memories.values()].find((m) => m.record?.root === root)?.id ?? null,
    memoriesOfRoots: async (roots) => new Map([...memories.values()].filter((m) => roots.includes(m.record?.root)).map((m) => [m.record.root, m.id])),
    // Like the real one: creates the memory, or keeps one a failed restore left with that id, with the snapshot's fields
    restoreMemory: async (id, snapshot) => {
      const kept = memories.get(id)
      memories.set(id, { id, content: { text: snapshot.text, context: snapshot.context, impact: '', significance: 'normal' }, category: snapshot.category, stage: snapshot.stage, importance: snapshot.importance, timestamp: snapshot.timestamp, tags: snapshot.tags, scope: 'shared', record: kept?.record ?? null })
    }
  }
  const features = { isEnabled: () => true }
  // One second later on every call, so records sort by time
  let tick = 0
  const now = () => new Date(Date.UTC(2026, 11, 11, 0, 0, tick++))
  const service = createRecordService({ store, wallet, ipfs, graph, features, now })
  return { dir, store, memories, pointers, wallet, held, ipfs, graph, features, service, addCalls, removeCalls, blocks, serveBlocks, withdrawnCalls, signCalls, keptCalls }
}

test('publishing writes one verified own record and points the memory at it', async () => {
  const { service, store, memories, pointers } = setup()
  const { cid, record, reused } = await service.publishMemory('m1')
  assert.equal(reused, false)
  assert.equal(record.kind, 'publish')
  assert.equal(record.prev, null)
  assert.equal(record.author, author)
  assert.equal(record.createdAt, '2026-12-11T00:00:00.000Z')
  assert.deepEqual(record.memory, snapshotOf(memories.get('m1')))
  assert.equal(await store.isOwn(cid), true)
  assert.deepEqual(pointers.get('m1'), pointersFor(cid, cid, author, record.memory))
  assert.deepEqual((await service.listOwn()).map((e) => e.cid), [cid])
  assert.equal(await service.isOwnRecord(cid), true)
})

test('isOwnRecord matches an own record in any CID spelling, and nothing that is not a CID', async () => {
  const { service } = setup()
  const { cid } = await service.publishMemory('m1')
  // CIDv1 raw bytes of the record (cidDigest itself is tested in record-format.test.js)
  const bytes = Buffer.from(`01551220${cidDigest(cid)}`, 'hex')
  assert.equal(await service.isOwnRecord(cid), true)
  assert.equal(await service.isOwnRecord(`B${cid.slice(1).toUpperCase()}`), true)
  assert.equal(await service.isOwnRecord(`f${bytes.toString('hex')}`), true)
  assert.equal(await service.isOwnRecord(`z${bs58.encode(bytes)}`), true)
  assert.equal(await service.isOwnRecord(bs58.encode(bytes.subarray(2))), true) // CIDv0 of the same digest
  for (const token of [`${cid}&recursive=true`, `/ipfs/${cid}`, 'not-a-cid', '', undefined]) {
    assert.equal(await service.isOwnRecord(token), false, String(token))
  }
  const { cid: otherCid } = await setup().service.publishMemory('m2')
  assert.equal(await service.isOwnRecord(otherCid), false)
})

test('isOwnRecord counts a record imported by CID once its author is a wallet on this server, in any spelling', async () => {
  const { service, store, held } = setup()
  const otherSign = (m) => bs58.encode(nacl.sign.detached(Buffer.from(m, 'utf-8'), other.secretKey))
  const memory = snapshotOf(fakeMemory('x', 'Imported before the wallet came.'))
  const imported = buildRecord({ kind: 'publish', author: otherAuthor, createdAt: '2026-12-11T00:00:00.000Z', prev: null, root: null, target: null, memory, note: null }, otherSign)
  const mirrored = buildRecord({ kind: 'publish', author: otherAuthor, createdAt: '2026-12-11T00:00:01.000Z', prev: null, root: null, target: null, memory: { ...memory, text: 'Mirrored.' }, note: null }, otherSign)
  await store.add({ ...imported, origin: ORIGIN.CID_IMPORT })
  await store.add({ ...mirrored, origin: peerOrigin('peer-1') })
  assert.equal(await service.isOwnRecord(imported.cid), false, 'not while the author is someone else')
  held.add(otherAuthor)
  assert.equal(await service.isOwnRecord(imported.cid), true)
  assert.equal(await service.isOwnRecord(`B${imported.cid.slice(1).toUpperCase()}`), true)
  assert.equal(await service.isOwnRecord(bs58.encode(Buffer.from(`1220${cidDigest(imported.cid)}`, 'hex'))), true)
  assert.equal(await service.isOwnRecord(mirrored.cid), false, 'a mirrored record stays droppable')
})

test('the second record of an author links to the first', async () => {
  const { service } = setup()
  const first = await service.publishMemory('m1')
  const second = await service.publishMemory('m2')
  assert.equal(second.record.prev, first.cid)
})

test('publishing a memory that already has a record returns it and writes nothing', async () => {
  const { service, store, memories, pointers, addCalls } = setup()
  const first = await service.publishMemory('m1')
  memories.get('m1').record = { root: first.cid, head: first.cid, author }
  pointers.clear()
  const again = await service.publishMemory('m1')
  assert.equal(again.cid, first.cid)
  assert.equal(again.reused, true)
  assert.equal((await store.list()).length, 1)
  assert.equal(addCalls.length, 1)
  assert.deepEqual(pointers.get('m1'), pointersFor(first.cid, first.cid, author, first.record.memory))
})

test('publishing a patched memory again keeps the pointers on the current version', async () => {
  const { service, memories, pointers } = setup()
  const first = await service.publishMemory('m1')
  memories.get('m1').content.text = 'Corrected.'
  const patch = await service.patchMemory('m1')
  const again = await service.publishMemory('m1')
  assert.equal(again.cid, first.cid)
  assert.equal(again.reused, true)
  assert.deepEqual(pointers.get('m1'), pointersFor(first.cid, patch.cid, author, patch.record.memory))
})

test('republishing an edited memory keeps the pointer hash of the stored record', async () => {
  const { service, store, memories, pointers } = setup()
  const first = await service.publishMemory('m1')
  memories.get('m1').content.text = 'Edited since publishing.'
  memories.get('m1').record = { root: first.cid, head: first.cid, author }
  const again = await service.publishMemory('m1')
  assert.equal(again.reused, true)
  assert.equal((await store.list()).length, 1)
  assert.deepEqual(pointers.get('m1'), pointersFor(first.cid, first.cid, author, first.record.memory))
  assert.notEqual(pointers.get('m1').hash, snapshotHash(snapshotOf(memories.get('m1'))))
})

test('a retry after the graph write failed reuses the stored record', async () => {
  const { service, store, graph, pointers, addCalls } = setup()
  graph.setRecordPointers = async () => { throw new Error('neo4j down') }
  await assert.rejects(service.publishMemory('m1'))
  graph.setRecordPointers = async (id, p) => { pointers.set(id, p) }
  const retry = await service.publishMemory('m1')
  assert.equal(retry.reused, true)
  assert.equal((await store.list()).length, 1)
  assert.deepEqual(pointers.get('m1'), pointersFor(retry.cid, retry.cid, author, retry.record.memory))
  assert.equal(addCalls.length, 1)
})

test('a retry with another wallet publishes a new record signed by it', async () => {
  const { service, store, graph, pointers, wallet, addCalls } = setup()
  graph.setRecordPointers = async () => { throw new Error('neo4j down') }
  await assert.rejects(service.publishMemory('m1'))
  graph.setRecordPointers = async (id, p) => { pointers.set(id, p) }
  wallet.author = () => otherAuthor
  const retry = await service.publishMemory('m1')
  assert.equal(retry.reused, false)
  assert.equal(retry.record.author, otherAuthor)
  assert.deepEqual(pointers.get('m1'), pointersFor(retry.cid, retry.cid, otherAuthor, retry.record.memory))
  assert.equal((await store.list()).length, 2)
  assert.equal(addCalls.length, 2)
})

test('two publishes of one memory at once produce one record', async () => {
  const { service, store, addCalls } = setup()
  const [a, b] = await Promise.all([service.publishMemory('m1'), service.publishMemory('m1')])
  assert.equal(a.cid, b.cid)
  assert.equal((await store.list()).length, 1)
  assert.equal(addCalls.length, 1)
})

test('refusals write nothing', async () => {
  const { service, store, pointers, memories, wallet, features, ipfs } = setup()
  const original = { author: wallet.author, isEnabled: features.isEnabled, addRecord: ipfs.addRecord }
  const refused = async (change, status, pattern) => {
    change()
    await assert.rejects(service.publishMemory('m1'), (e) => e.status === status && pattern.test(e.message))
    assert.equal((await store.list()).length, 0)
    assert.equal(pointers.size, 0)
    wallet.author = original.author
    features.isEnabled = original.isEnabled
    ipfs.addRecord = original.addRecord
    memories.set('m1', fakeMemory('m1', 'The loom holds.'))
  }
  await refused(() => { memories.delete('m1') }, 404, /not found/i)
  await refused(() => { memories.get('m1').scope = 'space:x' }, 400, /shared/)
  await refused(() => { memories.get('m1').content.text = 'x'.repeat(4001) }, 400, /text/)
  await refused(() => { wallet.author = () => null }, 409, /wallet/i)
  await refused(() => { features.isEnabled = (id) => id !== 'ipfs' }, 409, /IPFS/)
  await refused(() => { ipfs.addRecord = async () => { throw new Error('ECONNREFUSED') } }, 502, /IPFS/)
  await refused(() => { ipfs.addRecord = async () => 'bafkreiother' }, 502, /different CID/)
})

test('availability names what is missing', () => {
  const { service, wallet, features } = setup()
  assert.deepEqual(service.availability(), { available: true, reason: null, author })
  wallet.author = () => null
  const noWallet = service.availability()
  assert.equal(noWallet.available, false)
  assert.match(noWallet.reason, /wallet/i)
  assert.equal(noWallet.author, null)
  wallet.author = () => author
  features.isEnabled = (id) => id !== 'federation'
  assert.match(service.availability().reason, /federation/i)
  features.isEnabled = (id) => id !== 'wallet'
  wallet.author = () => { throw new Error('the wallet must not be asked while the feature is off') }
  assert.deepEqual(service.availability(), { available: false, reason: 'The wallet feature is off, so records cannot be signed.', author: null })
})

// A refusal with this status and message that adds nothing to the store, IPFS or the graph
const refusesWithoutWriting = async (ctx, call, status, pattern) => {
  const before = { records: (await ctx.store.list()).length, adds: ctx.addCalls.length, pointers: JSON.stringify([...ctx.pointers]), withdrawn: ctx.withdrawnCalls.length, signs: ctx.signCalls.length }
  await assert.rejects(call(), (e) => e.status === status && pattern.test(e.message))
  assert.equal(ctx.signCalls.length, before.signs)
  assert.equal((await ctx.store.list()).length, before.records)
  assert.equal(ctx.addCalls.length, before.adds)
  assert.equal(JSON.stringify([...ctx.pointers]), before.pointers)
  assert.equal(ctx.withdrawnCalls.length, before.withdrawn)
}

test('patching an edited memory publishes a patch of the root and points the memory at it', async () => {
  const { service, memories, pointers, addCalls } = setup()
  const first = await service.publishMemory('m1')
  memories.get('m1').content.text = 'The loom holds, mended.'
  const { cid, record, reused } = await service.patchMemory('m1', { note: 'Fixed a word.' })
  assert.equal(reused, false)
  assert.equal(record.kind, 'patch')
  assert.equal(record.root, first.cid)
  assert.equal(record.target, first.cid)
  assert.equal(record.prev, first.cid)
  assert.equal(record.note, 'Fixed a word.')
  assert.deepEqual(record.memory, snapshotOf(memories.get('m1')))
  assert.deepEqual(pointers.get('m1'), pointersFor(first.cid, cid, author, record.memory))
  assert.equal(addCalls.length, 2)
})

test('a second patch targets the first', async () => {
  const { service, memories, pointers } = setup()
  const first = await service.publishMemory('m1')
  memories.get('m1').content.text = 'Second wording.'
  const one = await service.patchMemory('m1')
  memories.get('m1').content.text = 'Third wording.'
  const two = await service.patchMemory('m1')
  assert.equal(two.record.root, first.cid)
  assert.equal(two.record.target, one.cid)
  assert.equal(two.record.prev, one.cid)
  assert.equal(two.record.note, null)
  assert.equal(pointers.get('m1').head, two.cid)
})

test('patching refuses before writing anything', async () => {
  const ctx = setup()
  const { service, memories } = ctx
  await service.publishMemory('m1')
  await refusesWithoutWriting(ctx, () => service.patchMemory('m1'), 409, /Nothing has changed/)
  memories.get('m1').timestamp = '2026-12-12T09:30:00.000Z'
  await refusesWithoutWriting(ctx, () => service.patchMemory('m1'), 409, /Nothing has changed/)
  await refusesWithoutWriting(ctx, () => service.patchMemory('m2'), 409, /no published record/)
  await refusesWithoutWriting(ctx, () => service.patchMemory('missing'), 404, /not found/i)
  memories.get('m1').content.text = 'Edited.'
  await refusesWithoutWriting(ctx, () => service.patchMemory('m1', { note: 'x'.repeat(2001) }), 400, /note/)
  await refusesWithoutWriting(ctx, () => service.patchMemory('m1', { note: 'half \ud800 a pair' }), 400, /note/)
  await refusesWithoutWriting(ctx, () => service.patchMemory('m1', { note: '' }), 400, /note/)
  memories.get('m1').content.text = 'x'.repeat(4001)
  await refusesWithoutWriting(ctx, () => service.patchMemory('m1'), 400, /text/)
  memories.get('m1').content.text = 'Edited.'
  ctx.features.isEnabled = (id) => id !== 'ipfs'
  await refusesWithoutWriting(ctx, () => service.patchMemory('m1'), 409, /IPFS/)
  ctx.features.isEnabled = () => true
  const patched = await service.patchMemory('m1', { note: 'x'.repeat(2000) })
  assert.equal(patched.record.note.length, 2000)
})

test('a record published with another wallet cannot be patched or withdrawn', async () => {
  const ctx = setup()
  const { service, memories, wallet } = ctx
  const { cid } = await service.publishMemory('m1')
  memories.get('m1').content.text = 'Edited.'
  wallet.author = () => otherAuthor
  await refusesWithoutWriting(ctx, () => service.patchMemory('m1'), 409, /another wallet/)
  await refusesWithoutWriting(ctx, () => service.withdraw(cid), 409, /another wallet/)
})

test('a memory that is no longer shared cannot be patched, but its record can be withdrawn', async () => {
  const ctx = setup()
  const { service, memories, store } = ctx
  const { cid } = await service.publishMemory('m1')
  memories.get('m1').content.text = 'Edited.'
  memories.get('m1').scope = 'space:work'
  await refusesWithoutWriting(ctx, () => service.patchMemory('m1'), 400, /Only shared memories can be patched/)
  const withdrawn = await service.withdraw(cid)
  assert.equal(withdrawn.record.kind, 'invalidate')
  assert.equal(await store.isOwn(withdrawn.cid), true)
})

test('withdrawing publishes one invalidate of the root, marks the memories and converges on a retry', async () => {
  const ctx = setup()
  const { service, store, memories, withdrawnCalls } = ctx
  const first = await service.publishMemory('m1')
  const { cid, record, reused } = await service.withdraw(first.cid, { note: 'Published by mistake.' })
  assert.equal(reused, false)
  assert.equal(record.kind, 'invalidate')
  assert.equal(record.root, first.cid)
  assert.equal(record.target, first.cid)
  assert.equal(record.prev, first.cid)
  assert.equal(record.note, 'Published by mistake.')
  assert.deepEqual(withdrawnCalls, [[first.cid, record.createdAt]])
  assert.equal(memories.get('m1').record.withdrawnAt, record.createdAt)

  const again = await service.withdraw(first.cid, { note: 'Another reason.' })
  assert.equal(again.cid, cid)
  assert.equal(again.reused, true)
  assert.deepEqual(again.record, record)
  assert.deepEqual(withdrawnCalls, [[first.cid, record.createdAt], [first.cid, record.createdAt]])
  assert.equal((await store.list()).filter((e) => e.kind === 'invalidate').length, 1)

  memories.get('m1').content.text = 'Edited after withdrawing.'
  await refusesWithoutWriting(ctx, () => service.patchMemory('m1'), 409, /withdrawn/)
})

test('withdrawing works when the memory is gone from the graph', async () => {
  const { service, memories, withdrawnCalls } = setup()
  const first = await service.publishMemory('m1')
  memories.delete('m1')
  const { record } = await service.withdraw(first.cid)
  assert.equal(record.note, null)
  assert.deepEqual(withdrawnCalls, [[first.cid, record.createdAt]])
})

test('withdrawing refuses before writing anything', async () => {
  const ctx = setup()
  const { service, memories } = ctx
  const first = await service.publishMemory('m1')
  memories.get('m1').content.text = 'Edited.'
  const patch = await service.patchMemory('m1')
  await refusesWithoutWriting(ctx, () => service.withdraw('bafkreiunknown'), 404, /Record not found/)
  await refusesWithoutWriting(ctx, () => service.withdraw(patch.cid), 404, /Record not found/)
  await refusesWithoutWriting(ctx, () => service.withdraw(first.cid, { note: 'x'.repeat(2001) }), 400, /note/)
  ctx.wallet.author = () => null
  await refusesWithoutWriting(ctx, () => service.withdraw(first.cid), 409, /wallet/i)
})

test('a note on the root or on a patch belongs to the root', async () => {
  const ctx = setup()
  const { service, memories, pointers } = ctx
  const first = await service.publishMemory('m1')
  memories.get('m1').content.text = 'Edited.'
  const patch = await service.patchMemory('m1')
  const before = JSON.stringify([...pointers])
  const onRoot = await service.annotate(first.cid, { note: 'Context for the first version.' })
  const onPatch = await service.annotate(patch.cid, { note: 'Context for the correction.' })
  assert.equal(onRoot.record.kind, 'annotate')
  assert.deepEqual([onRoot.record.root, onRoot.record.target], [first.cid, first.cid])
  assert.deepEqual([onPatch.record.root, onPatch.record.target], [first.cid, patch.cid])
  assert.equal(onPatch.record.prev, onRoot.cid)
  assert.equal(JSON.stringify([...pointers]), before)
  await refusesWithoutWriting(ctx, () => service.annotate(first.cid, { note: '' }), 400, /note/)
  const messageOf = (note) => service.annotate(first.cid, { note }).then(() => null, (e) => e.message)
  const emptyMessage = await messageOf('')
  for (const blank of [' ', '\n\t  ']) {
    await refusesWithoutWriting(ctx, () => service.annotate(first.cid, { note: blank }), 400, /note/)
    assert.equal(await messageOf(blank), emptyMessage)
  }
  await refusesWithoutWriting(ctx, () => service.annotate(first.cid, {}), 400, /note/)
  await refusesWithoutWriting(ctx, () => service.annotate(first.cid, { note: 'x'.repeat(2001) }), 400, /note/)
  await refusesWithoutWriting(ctx, () => service.annotate('bafkreiunknown', { note: 'Hello.' }), 404, /Record not found/)
})

test('the history shows every version, the notes and the withdrawal', async () => {
  const { service, memories, wallet, features } = setup()
  const first = await service.publishMemory('m1')
  memories.get('m1').content.text = 'Edited.'
  const patch = await service.patchMemory('m1', { note: 'Reworded.' })
  const note = await service.annotate(patch.cid, { note: 'Why it changed.' })
  const gone = await service.withdraw(first.cid, { note: 'No longer true.' })

  const history = await service.history(first.cid)
  assert.equal(history.root, first.cid)
  assert.equal(history.author, author)
  assert.equal(history.own, true)
  assert.equal(history.head, patch.cid)
  assert.deepEqual(history.withdrawn, { cid: gone.cid, note: 'No longer true.', createdAt: gone.record.createdAt })
  const entry = ({ cid, record }) => ({ cid, kind: record.kind, author: record.author, createdAt: record.createdAt, note: record.note, memory: record.memory, target: record.target })
  assert.deepEqual(history.versions, [{ ...entry(first), status: 'superseded' }, { ...entry(patch), status: 'current' }])
  assert.deepEqual(history.annotations, [entry(note)])
  assert.deepEqual(history.rejected, [])
  assert.deepEqual(history.unavailable, [])

  wallet.author = () => otherAuthor
  assert.equal((await service.history(first.cid)).own, false)
  features.isEnabled = (id) => id !== 'wallet'
  wallet.author = () => { throw new Error('the wallet must not be asked while the feature is off') }
  assert.equal((await service.history(first.cid)).own, false)
})

test('the history names records whose object is missing and still loads', async () => {
  const { service, memories, dir } = setup()
  const first = await service.publishMemory('m1')
  memories.get('m1').content.text = 'Edited.'
  const patch = await service.patchMemory('m1')
  fs.unlinkSync(path.join(dir, 'objects', `${patch.cid}.json`))
  const history = await service.history(first.cid)
  assert.equal(history.head, first.cid)
  assert.deepEqual(history.versions.map((v) => [v.cid, v.status]), [[first.cid, 'current']])
  assert.deepEqual(history.unavailable, [patch.cid])

  fs.unlinkSync(path.join(dir, 'objects', `${first.cid}.json`))
  await assert.rejects(service.history(first.cid), (e) => e.status === 409 && /root record is not available/.test(e.message))
  await assert.rejects(service.history('bafkreiunknown'), (e) => e.status === 404)
  await assert.rejects(service.history(patch.cid), (e) => e.status === 404)
})

test('the history orders two patches of one version by the author chain, through records of other roots', async () => {
  const { service, store } = setup()
  const sign = (m) => bs58.encode(nacl.sign.detached(Buffer.from(m, 'utf-8'), secretKey))
  const root = await service.publishMemory('m1')
  const own = async (fields) => {
    const built = buildRecord({ author, prev: await store.headOf(author), root: null, target: null, memory: null, note: null, ...fields }, sign)
    await store.add({ cid: built.cid, bytes: built.bytes, record: built.record, origin: 'own' })
    return built
  }
  const snapshot = (text) => ({ ...root.record.memory, text })
  // Signed first with a clock ahead, then an unrelated publish, then a second patch of the root with the clock behind
  const ahead = await own({ kind: 'patch', root: root.cid, target: root.cid, createdAt: '2026-12-11T09:00:00.000Z', memory: snapshot('Ahead.') })
  await own({ kind: 'publish', createdAt: '2026-12-11T08:00:00.000Z', memory: snapshot('Unrelated.') })
  const later = await own({ kind: 'patch', root: root.cid, target: root.cid, createdAt: '2026-12-11T07:00:00.000Z', memory: snapshot('Later in the chain.') })
  const history = await service.history(root.cid)
  assert.equal(history.head, later.cid)
  assert.equal(history.versions.find((v) => v.cid === ahead.cid).status, 'superseded')
})

test('the writers share one queue with publishing', async () => {
  const { service, memories, store } = setup()
  const first = await service.publishMemory('m1')
  memories.get('m1').content.text = 'Edited.'
  const [patch, note, gone, again] = await Promise.all([
    service.patchMemory('m1'),
    service.annotate(first.cid, { note: 'One.' }),
    service.withdraw(first.cid),
    service.withdraw(first.cid)
  ])
  assert.equal(note.record.prev, patch.cid)
  assert.equal(gone.record.prev, note.cid)
  assert.equal(again.cid, gone.cid)
  assert.equal(again.reused, true)
  assert.equal((await store.list()).length, 4)
})

// A record signed by `who` and held in the store as received from a peer, or as own
const heldRecord = async (store, who, fields, origin = 'peer:peer-1') => {
  const keys = who === author ? secretKey : other.secretKey
  const sign = (m) => bs58.encode(nacl.sign.detached(Buffer.from(m, 'utf-8'), keys))
  const built = buildRecord({ author: who, prev: null, root: null, target: null, memory: null, note: null, createdAt: '2026-12-11T12:00:00.000Z', ...fields }, sign)
  await store.add({ cid: built.cid, bytes: built.bytes, record: built.record, origin })
  return built
}

test('a patch retried after its pointer write failed points the memory at it and writes nothing new', async () => {
  const ctx = setup()
  const { service, memories, graph, pointers, store, addCalls, signCalls } = ctx
  const first = await service.publishMemory('m1')
  memories.get('m1').content.text = 'Edited.'
  const setPointers = graph.setRecordPointers
  graph.setRecordPointers = async () => { throw new Error('neo4j down') }
  await assert.rejects(service.patchMemory('m1'))
  graph.setRecordPointers = setPointers
  const records = (await store.list()).length
  const adds = addCalls.length
  const signs = signCalls.length

  const retry = await service.patchMemory('m1')
  assert.equal(retry.reused, true)
  assert.equal(retry.record.kind, 'patch')
  assert.equal(retry.record.target, first.cid)
  assert.deepEqual(pointers.get('m1'), pointersFor(first.cid, retry.cid, author, retry.record.memory))
  assert.equal((await store.list()).length, records)
  assert.equal(addCalls.length, adds)
  assert.equal(signCalls.length, signs)
  // Now the pointers are current: nothing has changed
  await refusesWithoutWriting(ctx, () => service.patchMemory('m1'), 409, /Nothing has changed/)
})

test('a patch with nothing changed but a stale content hash re-points the memory at the current version', async () => {
  const ctx = setup()
  const { service, memories, pointers, signCalls } = ctx
  const first = await service.publishMemory('m1')
  // Published before content hashes: the graph reports the memory edited although its content matches the record
  memories.get('m1').record.edited = true
  pointers.clear()
  const signs = signCalls.length
  const again = await service.patchMemory('m1')
  assert.equal(again.reused, true)
  assert.equal(again.cid, first.cid)
  assert.deepEqual(pointers.get('m1'), pointersFor(first.cid, first.cid, author, first.record.memory))
  assert.equal(signCalls.length, signs)
})

test('a note can only be added to the root, an accepted version or the withdrawal', async () => {
  const ctx = setup()
  const { service, memories, store } = ctx
  const first = await service.publishMemory('m1')
  memories.get('m1').content.text = 'Edited.'
  const patch = await service.patchMemory('m1')
  const note = await service.annotate(patch.cid, { note: 'A note.' })
  const foreignPatch = await heldRecord(store, otherAuthor, { kind: 'patch', root: first.cid, target: first.cid, memory: { ...first.record.memory, text: 'Not theirs.' } })
  const refusal = /Only a record in a published history can be annotated/
  await refusesWithoutWriting(ctx, () => service.annotate(note.cid, { note: 'On a note.' }), 400, refusal)
  await refusesWithoutWriting(ctx, () => service.annotate(foreignPatch.cid, { note: 'On a rejected patch.' }), 400, refusal)
  const gone = await service.withdraw(first.cid)
  const onWithdrawal = await service.annotate(gone.cid, { note: 'Why it was withdrawn.' })
  assert.deepEqual([onWithdrawal.record.root, onWithdrawal.record.target], [first.cid, gone.cid])
  assert.deepEqual((await service.history(first.cid)).annotations.map((a) => a.cid), [note.cid, onWithdrawal.cid])
})

test('a note on a record whose root is not available, or whose log entry has no root, is refused', async () => {
  const ctx = setup()
  const { service, memories, store, dir } = ctx
  const first = await service.publishMemory('m1')
  memories.get('m1').content.text = 'Edited.'
  const patch = await service.patchMemory('m1')
  // A held annotation of a root this server does not hold
  const unheldRoot = cidOf(Buffer.from('a root held elsewhere'))
  const stray = await heldRecord(store, otherAuthor, { kind: 'annotate', root: unheldRoot, target: unheldRoot, note: 'Elsewhere.' })
  await refusesWithoutWriting(ctx, () => service.annotate(stray.cid, { note: 'Hi.' }), 409, /root record is not available/)
  // A log line for a patch without a root (hand-edited log): refused, not a 500
  const rootless = cidOf(Buffer.from('a patch logged without its root'))
  fs.appendFileSync(path.join(dir, 'log.jsonl'), `${JSON.stringify({ at: '2026-12-12T00:00:00.000Z', cid: rootless, kind: 'patch', author, root: null, target: first.cid, origin: 'own' })}\n`)
  const reloaded = createRecordService({ store: createRecordStore({ dir }), wallet: ctx.wallet, ipfs: ctx.ipfs, graph: ctx.graph, features: ctx.features })
  await assert.rejects(reloaded.annotate(rootless, { note: 'Hi.' }), (e) => e.status === 409 && /root record is not available/.test(e.message))
  fs.unlinkSync(path.join(dir, 'objects', `${first.cid}.json`))
  await refusesWithoutWriting(ctx, () => service.annotate(patch.cid, { note: 'Hi.' }), 409, /root record is not available/)
})

test('a memory with the same snapshot as a root another memory uses, or a patched root, gets a fresh record', async () => {
  const { service, memories, store } = setup()
  const first = await service.publishMemory('m1')
  memories.get('m2').content.text = 'The loom holds.'
  const second = await service.publishMemory('m2')
  assert.equal(second.reused, false)
  assert.notEqual(second.cid, first.cid)

  memories.get('m1').content.text = 'Edited.'
  await service.patchMemory('m1')
  memories.set('m3', fakeMemory('m3', 'The loom holds.'))
  const third = await service.publishMemory('m3')
  assert.equal(third.reused, false)
  assert.equal((await store.list()).filter((e) => e.kind === 'publish').length, 3)
})

test('a memory with the same snapshot as a withdrawn root, or one with an unavailable record, gets a fresh record', async () => {
  const { service, memories, dir, graph } = setup()
  const setPointers = graph.setRecordPointers
  const first = await service.publishMemory('m1')
  await service.withdraw(first.cid)
  memories.delete('m1')
  memories.get('m2').content.text = 'The loom holds.'
  const second = await service.publishMemory('m2')
  assert.equal(second.reused, false)

  // m3's first publish stores its record but the pointer write fails; then one of the root's records goes missing
  memories.set('m3', fakeMemory('m3', 'A third thought.'))
  graph.setRecordPointers = async () => { throw new Error('neo4j down') }
  await assert.rejects(service.publishMemory('m3'))
  graph.setRecordPointers = setPointers
  const lost = (await service.listOwn()).find((e) => e.kind === 'publish' && e.cid !== first.cid && e.cid !== second.cid)
  await service.annotate(lost.cid, { note: 'Context.' })
  const annotation = (await service.listOwn()).find((e) => e.kind === 'annotate' && e.root === lost.cid)
  fs.unlinkSync(path.join(dir, 'objects', `${annotation.cid}.json`))
  const third = await service.publishMemory('m3')
  assert.equal(third.reused, false)
  assert.notEqual(third.cid, lost.cid)
})

test('a missing patch or withdrawal of the author blocks patching but not withdrawing', async () => {
  const ctx = setup()
  const { service, memories, dir } = ctx
  const first = await service.publishMemory('m1')
  memories.get('m1').content.text = 'Edited.'
  const patch = await service.patchMemory('m1')
  memories.get('m1').content.text = 'Edited again.'
  fs.unlinkSync(path.join(dir, 'objects', `${patch.cid}.json`))
  const refusal = /Some records in this history are not available on this server, so it cannot be changed/
  await refusesWithoutWriting(ctx, () => service.patchMemory('m1'), 409, refusal)
  const withdrawn = await service.withdraw(first.cid)
  assert.equal(withdrawn.reused, false)
  assert.equal(withdrawn.record.kind, 'invalidate')
  assert.deepEqual((await service.history(first.cid)).withdrawn, { cid: withdrawn.cid, note: null, createdAt: withdrawn.record.createdAt })

  // A missing withdrawal: the lineage no longer sees it, so withdrawing again writes a new one, and the history
  // shows that one withdrawal and names the missing file
  const fresh = setup()
  const root = await fresh.service.publishMemory('m1')
  const gone = await fresh.service.withdraw(root.cid)
  fs.unlinkSync(path.join(fresh.dir, 'objects', `${gone.cid}.json`))
  fresh.memories.get('m1').content.text = 'Edited.'
  await refusesWithoutWriting(fresh, () => fresh.service.patchMemory('m1'), 409, refusal)
  const again = await fresh.service.withdraw(root.cid)
  assert.equal(again.reused, false)
  assert.notEqual(again.cid, gone.cid)
  const history = await fresh.service.history(root.cid)
  assert.deepEqual(history.withdrawn, { cid: again.cid, note: null, createdAt: again.record.createdAt })
  assert.deepEqual(history.unavailable, [gone.cid])
  assert.deepEqual(fresh.withdrawnCalls, [[root.cid, gone.record.createdAt], [root.cid, again.record.createdAt]])
})

test('a missing patch by another wallet does not block patching', async () => {
  const { service, memories, store, dir } = setup()
  const first = await service.publishMemory('m1')
  const foreign = await heldRecord(store, otherAuthor, { kind: 'patch', root: first.cid, target: first.cid, memory: { ...first.record.memory, text: 'Not theirs.' } })
  fs.unlinkSync(path.join(dir, 'objects', `${foreign.cid}.json`))
  memories.get('m1').content.text = 'Edited.'
  const patch = await service.patchMemory('m1')
  assert.equal(patch.reused, false)
  assert.equal(patch.record.target, first.cid)
})

test('publishing a withdrawn memory again marks it withdrawn', async () => {
  const { service, memories, withdrawnCalls } = setup()
  const first = await service.publishMemory('m1')
  const gone = await service.withdraw(first.cid)
  memories.get('m1').record.withdrawnAt = null
  withdrawnCalls.length = 0
  const again = await service.publishMemory('m1')
  assert.equal(again.reused, true)
  assert.deepEqual(withdrawnCalls, [[first.cid, gone.record.createdAt]])
  assert.equal(memories.get('m1').record.withdrawnAt, gone.record.createdAt)
})

test('a fresh publish of a memory that points at a withdrawn root no longer held clears its withdrawal', async () => {
  const { service, memories, pointers } = setup()
  const gone = cidOf(Buffer.from('a withdrawn root this server no longer holds'))
  memories.get('m1').record = { root: gone, head: gone, author, hash: 'h', withdrawnAt: '2026-12-01T00:00:00.000Z' }
  const fresh = await service.publishMemory('m1')
  assert.equal(fresh.reused, false)
  assert.notEqual(fresh.cid, gone)
  assert.deepEqual(pointers.get('m1'), pointersFor(fresh.cid, fresh.cid, author, fresh.record.memory))
  assert.equal(memories.get('m1').record.withdrawnAt, null)
})

test('a missing note does not block patching or withdrawing', async () => {
  const { service, memories, dir } = setup()
  const first = await service.publishMemory('m1')
  const note = await service.annotate(first.cid, { note: 'Context.' })
  fs.unlinkSync(path.join(dir, 'objects', `${note.cid}.json`))
  memories.get('m1').content.text = 'Edited.'
  const patch = await service.patchMemory('m1')
  assert.equal(patch.reused, false)
  assert.equal(patch.record.target, first.cid)
  const gone = await service.withdraw(first.cid)
  assert.equal(gone.reused, false)
  assert.equal(gone.record.kind, 'invalidate')
  assert.deepEqual((await service.history(first.cid)).unavailable, [note.cid])
})

test('a memory with the snapshot of a patched root no memory points at gets a fresh record', async () => {
  const { service, memories } = setup()
  const first = await service.publishMemory('m1')
  memories.get('m1').content.text = 'Edited.'
  await service.patchMemory('m1')
  memories.delete('m1')
  memories.set('m3', fakeMemory('m3', 'The loom holds.'))
  const third = await service.publishMemory('m3')
  assert.equal(third.reused, false)
  assert.notEqual(third.cid, first.cid)
})

test('pointImported points a memory at an imported version, with the root author, its hashes and the withdrawal', async () => {
  const { service, store, pointers } = setup()
  const snap = { ...snapshotOf(fakeMemory('x', 'Imported thought.')) }
  const root = await heldRecord(store, otherAuthor, { kind: 'publish', memory: snap, createdAt: '2026-12-11T10:00:00.000Z' }, 'cid-import')
  const fix = await heldRecord(store, otherAuthor, { kind: 'patch', root: root.cid, target: root.cid, prev: root.cid, memory: { ...snap, text: 'Imported, corrected.' }, createdAt: '2026-12-11T11:00:00.000Z' }, 'cid-import')
  await service.pointImported('m1', { root: root.cid, head: fix.cid })
  assert.deepEqual(pointers.get('m1'), pointersFor(root.cid, fix.cid, otherAuthor, fix.record.memory, null))
  await service.pointImported('m2', { root: root.cid, head: root.cid })
  assert.deepEqual(pointers.get('m2'), pointersFor(root.cid, root.cid, otherAuthor, root.record.memory, null))

  const gone = await heldRecord(store, otherAuthor, { kind: 'invalidate', root: root.cid, target: root.cid, prev: fix.cid, createdAt: '2026-12-11T13:00:00.000Z' }, 'cid-import')
  await service.pointImported('m1', { root: root.cid, head: fix.cid })
  assert.equal(pointers.get('m1').withdrawnAt, gone.record.createdAt)

  const unknown = cidOf(Buffer.from('a root this server does not hold'))
  await assert.rejects(service.pointImported('m1', { root: unknown, head: unknown }), (e) => e.status === 409)
  await assert.rejects(service.pointImported('m1', { root: root.cid, head: unknown }), (e) => e.status === 409)
  assert.equal(pointers.get('m1').head, fix.cid)
})

test('keepImported marks a withdrawn imported memory kept and refuses anything else', async () => {
  const { service, memories, keptCalls } = setup()
  const at = '2026-12-11T13:00:00.000Z'
  memories.get('m1').record = { root: 'bafkreiroot', head: 'bafkreiroot', author: otherAuthor, withdrawnAt: at, imported: true, kept: false }
  memories.get('m2').record = { root: 'bafkreiroot', head: 'bafkreiroot', author: otherAuthor, withdrawnAt: null, imported: true, kept: false }
  memories.set('m3', { ...fakeMemory('m3', 'Own.'), record: { root: 'bafkreiown', head: 'bafkreiown', author, withdrawnAt: at, imported: false, kept: false } })
  await assert.rejects(service.keepImported('missing'), (e) => e.status === 404)
  await assert.rejects(service.keepImported('m2'), (e) => e.status === 409)
  await assert.rejects(service.keepImported('m3'), (e) => e.status === 409)
  assert.deepEqual(keptCalls, [])
  const kept = await service.keepImported('m1')
  assert.equal(kept.id, 'm1')
  assert.match(kept.keptAt, /^2026-12-11T/)
  assert.deepEqual(keptCalls, [['m1', kept.keptAt]])
})

test('keepImported on a memory already kept returns its kept time and writes nothing', async () => {
  const { service, memories, keptCalls } = setup()
  const keptAt = '2026-12-11T14:00:00.000Z'
  memories.get('m1').record = { root: 'bafkreiroot', head: 'bafkreiroot', author: otherAuthor, withdrawnAt: '2026-12-11T13:00:00.000Z', imported: true, kept: true, keptAt }
  assert.deepEqual(await service.keepImported('m1'), { id: 'm1', keptAt })
  assert.deepEqual(keptCalls, [])
})

const IMPORTED_REFUSAL = "This memory was imported from another author's record and cannot be published as your own"

test('a memory imported from another author\'s record cannot be published or patched, with or without its pointers', async () => {
  const ctx = setup()
  const { service, store, memories } = ctx
  const snap = snapshotOf(fakeMemory('x', 'The loom holds.'))
  const theirs = await heldRecord(store, otherAuthor, { kind: 'publish', memory: snap, createdAt: '2026-12-11T10:00:00.000Z' }, 'cid-import')
  const imported = memories.get('m1')
  imported.source = 'record'
  imported.record = { root: theirs.cid, head: theirs.cid, author: otherAuthor, withdrawnAt: null, imported: true, kept: false }
  // The pointer write failed after approval: the source is all that marks it imported
  memories.get('m2').source = 'record'
  for (const id of ['m1', 'm2']) {
    await refusesWithoutWriting(ctx, () => service.publishMemory(id), 409, new RegExp(`^${IMPORTED_REFUSAL}$`))
    await refusesWithoutWriting(ctx, () => service.patchMemory(id), 409, new RegExp(`^${IMPORTED_REFUSAL}$`))
  }
  assert.deepEqual(imported.record, { root: theirs.cid, head: theirs.cid, author: otherAuthor, withdrawnAt: null, imported: true, kept: false })
  assert.equal((await store.list({ origin: 'own' })).length, 0)
  // A memory that is not imported keeps the old answer
  memories.set('m3', fakeMemory('m3', 'Never published.'))
  await refusesWithoutWriting(ctx, () => service.patchMemory('m3'), 409, /^This memory has no published record$/)
})

test('lineageOf reads a held root, or null', async () => {
  const { service } = setup()
  const first = await service.publishMemory('m1')
  const loaded = await service.lineageOf(first.cid)
  assert.equal(loaded.lineage.head, first.cid)
  assert.deepEqual(loaded.unavailable, [])
  assert.equal(await service.lineageOf(cidOf(Buffer.from('nothing held'))), null)
})

// Records of each origin in a real temp-dir store, for the two peer-facing reads
const storeWithOrigins = async () => {
  const { store, service, dir } = setup()
  const sign = (m) => bs58.encode(nacl.sign.detached(Buffer.from(m, 'utf-8'), secretKey))
  const make = async (text, origin) => {
    const memory = { text, context: '', category: 'emergence', tags: [], importance: 0.5, stage: 1, timestamp: '2026-12-10T00:00:00.000Z' }
    const built = buildRecord({ kind: 'publish', author, createdAt: '2026-12-11T00:00:00.000Z', prev: null, root: null, target: null, memory, note: null }, sign)
    await store.add({ ...built, origin })
    return built
  }
  const own = await make('own text', ORIGIN.OWN)
  const imported = await make('imported text', ORIGIN.CID_IMPORT)
  const mirrored = await make('mirrored text', peerOrigin('peer-1'))
  return { store, service, dir, own, imported, mirrored }
}

test('ownBytes returns the stored bytes of an own record and null for cid-import, peer-origin and unknown records', async () => {
  const { service, own, imported, mirrored } = await storeWithOrigins()
  assert.deepEqual(await service.ownBytes(own.cid), own.bytes)
  assert.equal(await service.ownBytes(imported.cid), null)
  assert.equal(await service.ownBytes(mirrored.cid), null)
  assert.equal(await service.ownBytes(cidOf(Buffer.from('never stored'))), null)
})

test('ownBytes gives null and logs the CID and the error code for an own record whose file is gone, never its content', async (t) => {
  const { service, dir, own } = await storeWithOrigins()
  const lines = []
  t.mock.method(console, 'error', (line) => lines.push(String(line)))
  await service.ownBytes(own.cid) // loads the index
  fs.rmSync(path.join(dir, 'objects', `${own.cid}.json`))
  assert.equal(await service.ownBytes(own.cid), null)
  assert.equal(lines.length, 1)
  assert.ok(lines[0].includes(own.cid))
  assert.ok(lines[0].includes('ENOENT'))
  assert.ok(!lines[0].includes('own text'))
})

test('ownBytes gives null and logs once for an own record whose file is not valid JSON', async (t) => {
  const { service, dir, own } = await storeWithOrigins()
  const lines = []
  t.mock.method(console, 'error', (line) => lines.push(String(line)))
  fs.writeFileSync(path.join(dir, 'objects', `${own.cid}.json`), 'not json {')
  assert.equal(await service.ownBytes(own.cid), null)
  assert.equal(lines.length, 1)
  assert.ok(lines[0].includes(own.cid))
  assert.ok(lines[0].includes('SyntaxError'))
  assert.ok(!lines[0].includes('not json'))
})

test('ownBytes does not log for a record that is simply not own', async (t) => {
  const { service, imported } = await storeWithOrigins()
  const lines = []
  t.mock.method(console, 'error', (line) => lines.push(String(line)))
  assert.equal(await service.ownBytes(imported.cid), null)
  assert.deepEqual(lines, [])
})

test('ownHeads passes the store heads through', async () => {
  const { store, service, own } = await storeWithOrigins()
  const heads = await service.ownHeads()
  assert.deepEqual(heads, await store.ownHeads())
  assert.deepEqual(heads, [{ author, head: own.cid, count: 1 }])
})

// Another author's record, stored as mirrored from a peer
const signOther = (message) => bs58.encode(nacl.sign.detached(Buffer.from(message, 'utf-8'), other.secretKey))
let otherTick = 0
const mirroredRecord = async (store, fields) => {
  const built = buildRecord({ author: otherAuthor, createdAt: new Date(Date.UTC(2026, 11, 1, 0, 0, otherTick++)).toISOString(), prev: null, root: null, target: null, memory: null, note: null, ...fields }, signOther)
  await store.add({ cid: built.cid, bytes: built.bytes, origin: peerOrigin('void-a') })
  return built
}

test('a record dropped from the mirror shows in its history as unavailable and dropped', async () => {
  const { service, store } = setup()
  const root = await mirroredRecord(store, { kind: 'publish', memory: snapshotOf(fakeMemory('x', 'Theirs.')) })
  const patch = await mirroredRecord(store, { kind: 'patch', root: root.cid, target: root.cid, prev: root.cid, memory: snapshotOf(fakeMemory('x', 'Theirs, corrected.')) })
  const gone = await mirroredRecord(store, { kind: 'invalidate', root: root.cid, target: root.cid, prev: patch.cid })
  assert.equal((await service.history(root.cid)).head, patch.cid)

  await store.drop(patch.cid)
  await store.drop(gone.cid)
  const history = await service.history(root.cid)
  assert.equal(history.head, root.cid)
  assert.equal(history.withdrawn, null)
  assert.deepEqual(history.unavailable.sort(), [patch.cid, gone.cid].sort())
  assert.deepEqual(history.dropped.sort(), [patch.cid, gone.cid].sort())

  await store.drop(root.cid)
  await assert.rejects(service.history(root.cid), (e) => e.status === 404 && /dropped from this server/.test(e.message))
})

test('the dropped records of a root survive a reload of the store log', async () => {
  const { dir, store } = setup()
  const root = await mirroredRecord(store, { kind: 'publish', memory: snapshotOf(fakeMemory('x', 'Theirs.')) })
  const patch = await mirroredRecord(store, { kind: 'patch', root: root.cid, target: root.cid, prev: root.cid, memory: snapshotOf(fakeMemory('x', 'Again.')) })
  await store.drop(patch.cid)
  const reloaded = createRecordStore({ dir })
  assert.deepEqual(await reloaded.listDropped({ root: root.cid }), [{ cid: patch.cid, kind: 'patch', author: otherAuthor, root: root.cid, target: root.cid }])
  assert.deepEqual(await reloaded.listDropped({ root: 'bafkreiother' }), [])
  // Held again: no longer dropped
  await reloaded.add({ cid: patch.cid, bytes: patch.bytes, origin: peerOrigin('void-a') })
  assert.deepEqual(await reloaded.listDropped({ root: root.cid }), [])
})

test('a dropped patch by the root author blocks patching like a missing one', async () => {
  const ctx = setup()
  const { service, store, memories } = ctx
  const first = await service.publishMemory('m1')
  // The same author's patch signed on another machine, mirrored here, then dropped
  const theirs = buildRecord({ kind: 'patch', author, createdAt: '2026-12-11T01:00:00.000Z', prev: first.cid, root: first.cid, target: first.cid, memory: snapshotOf(fakeMemory('x', 'Elsewhere.')), note: null }, (m) => ctx.wallet.sign(author, m))
  await store.add({ cid: theirs.cid, bytes: theirs.bytes, origin: peerOrigin('void-b') })
  await store.drop(theirs.cid)
  memories.get('m1').content.text = 'Edited here.'
  await refusesWithoutWriting(ctx, () => service.patchMemory('m1'), 409, /not available on this server/)
})

test('publishing again gives a withdrawn memory a new root and leaves the old record withdrawn', async () => {
  const ctx = setup()
  const { service, memories, pointers } = ctx
  const first = await service.publishMemory('m1')
  await refusesWithoutWriting(ctx, () => service.republishMemory('m1'), 409, /Only a memory whose record was withdrawn/)
  const gone = await service.withdraw(first.cid)
  memories.get('m1').content.text = 'Said again, better.'

  const again = await service.republishMemory('m1')
  assert.notEqual(again.cid, first.cid)
  assert.equal(again.record.kind, 'publish')
  assert.equal(again.record.prev, gone.cid)
  assert.equal(again.record.memory.text, 'Said again, better.')
  assert.deepEqual(pointers.get('m1'), pointersFor(again.cid, again.cid, author, snapshotOf(memories.get('m1'))))
  assert.equal((await service.history(first.cid)).withdrawn.cid, gone.cid)
  assert.equal((await service.history(again.cid)).withdrawn, null)
})

test('publishing again is refused for an imported, unpublished, unshared or missing memory', async () => {
  const ctx = setup()
  const { service, memories } = ctx
  await refusesWithoutWriting(ctx, () => service.republishMemory('nope'), 404, /Memory not found/)
  await refusesWithoutWriting(ctx, () => service.republishMemory('m2'), 409, /has no published record/)
  const first = await service.publishMemory('m1')
  await service.withdraw(first.cid)
  memories.get('m1').scope = 'private'
  await refusesWithoutWriting(ctx, () => service.republishMemory('m1'), 400, /Only shared memories/)
  memories.set('m3', { ...fakeMemory('m3', 'Theirs.'), source: 'record', record: { root: first.cid, head: first.cid, withdrawnAt: '2026-01-01T00:00:00.000Z' } })
  await refusesWithoutWriting(ctx, () => service.republishMemory('m3'), 409, /imported from another author/)
})

test('restoring an own record whose memory is gone writes a shared memory pointing at the current version', async () => {
  const ctx = setup()
  const { service, memories, pointers } = ctx
  const first = await service.publishMemory('m1')
  memories.get('m1').content.text = 'Corrected.'
  const patch = await service.patchMemory('m1')
  assert.deepEqual(await service.ownRootMemory(first.cid), { memoryId: 'm1' })
  await assert.rejects(service.restore(first.cid), (e) => e.status === 409 && /A memory already points at this record \(m1\)/.test(e.message))

  memories.delete('m1')
  assert.deepEqual(await service.ownRootMemory(first.cid), { memoryId: null })
  const signed = ctx.signCalls.length
  const restored = await service.restore(first.cid)
  assert.equal(ctx.signCalls.length, signed, 'restoring writes no record')
  assert.deepEqual(restored, { id: restored.id, root: first.cid, head: patch.cid })
  const memory = memories.get(restored.id)
  assert.equal(memory.content.text, 'Corrected.')
  assert.equal(memory.scope, 'shared')
  assert.deepEqual(pointers.get(restored.id), pointersFor(first.cid, patch.cid, author, patch.record.memory))
  assert.deepEqual(snapshotOf(memory), patch.record.memory)
})

test('restoring a withdrawn record marks the memory withdrawn; other CIDs are not restored', async () => {
  const { service, memories, pointers, store } = setup()
  const first = await service.publishMemory('m1')
  const gone = await service.withdraw(first.cid)
  memories.delete('m1')
  const restored = await service.restore(first.cid)
  assert.equal(pointers.get(restored.id).withdrawnAt, gone.record.createdAt)

  await assert.rejects(service.restore(gone.cid), (e) => e.status === 404)
  await assert.rejects(service.restore('bafkreiunknown'), (e) => e.status === 404)
  const theirs = await mirroredRecord(store, { kind: 'publish', memory: snapshotOf(fakeMemory('x', 'Theirs.')) })
  await assert.rejects(service.restore(theirs.cid), (e) => e.status === 404)
  assert.equal(await service.ownRootMemory(theirs.cid), null)
})

test('patching from the record alone changes the given fields of the current version', async () => {
  const ctx = setup()
  const { service, memories } = ctx
  const first = await service.publishMemory('m1')
  await assert.rejects(service.patchRecord(first.cid, { fields: { text: 'x' } }), (e) => e.status === 409 && /edit that memory/.test(e.message))
  memories.delete('m1')

  const { cid, record } = await service.patchRecord(first.cid, { fields: { text: 'From the record.', tags: ['z', 'a', 'z'] }, note: 'Reworded.' })
  assert.equal(record.kind, 'patch')
  assert.equal(record.target, first.cid)
  assert.equal(record.root, first.cid)
  assert.equal(record.note, 'Reworded.')
  assert.deepEqual(record.memory, { ...first.record.memory, text: 'From the record.', tags: ['a', 'z'] })
  const history = await service.history(first.cid)
  assert.equal(history.head, cid)

  // The next one targets the patch
  const second = await service.patchRecord(first.cid, { fields: { importance: 0.9 } })
  assert.equal(second.record.target, cid)
  assert.equal(second.record.memory.importance, 0.9)
})

test('patching from the record refuses before writing anything', async () => {
  const ctx = setup()
  const { service, memories, store } = ctx
  const first = await service.publishMemory('m1')
  memories.delete('m1')
  await refusesWithoutWriting(ctx, () => service.patchRecord(first.cid, { fields: {} }), 409, /Nothing has changed/)
  await refusesWithoutWriting(ctx, () => service.patchRecord(first.cid, { fields: { text: first.record.memory.text } }), 409, /Nothing has changed/)
  await refusesWithoutWriting(ctx, () => service.patchRecord(first.cid, {}), 400, /memory must be an object/)
  await refusesWithoutWriting(ctx, () => service.patchRecord(first.cid, { fields: { tags: 'a,b' } }), 400, /tags must be a list/)
  await refusesWithoutWriting(ctx, () => service.patchRecord(first.cid, { fields: { text: '' } }), 400, /text must be/)
  await refusesWithoutWriting(ctx, () => service.patchRecord(first.cid, { fields: { category: 'Not A Label' } }), 400, /category/)
  await refusesWithoutWriting(ctx, () => service.patchRecord('bafkreiunknown', { fields: { text: 'x' } }), 404, /Record not found/)
  const theirs = await mirroredRecord(store, { kind: 'publish', memory: snapshotOf(fakeMemory('x', 'Theirs.')) })
  await refusesWithoutWriting(ctx, () => service.patchRecord(theirs.cid, { fields: { text: 'x' } }), 404, /Record not found/)
  ctx.wallet.author = () => otherAuthor
  await refusesWithoutWriting(ctx, () => service.patchRecord(first.cid, { fields: { text: 'x' } }), 409, /another wallet/)
  ctx.wallet.author = () => author
  await service.withdraw(first.cid)
  await refusesWithoutWriting(ctx, () => service.patchRecord(first.cid, { fields: { text: 'x' } }), 409, /withdrawn/)
})

test('ownRootMemories maps the roots a memory points at, and is null when the graph cannot say', async () => {
  const { service, graph } = setup()
  const first = await service.publishMemory('m1')
  assert.deepEqual(await service.ownRootMemories([first.cid, 'bafkreinone']), new Map([[first.cid, 'm1']]))
  graph.memoriesOfRoots = async () => { throw new Error('graph down') }
  assert.equal(await service.ownRootMemories([first.cid]), null)
  graph.memoryOfRoot = async () => { throw new Error('graph down') }
  assert.deepEqual(await service.ownRootMemory(first.cid), { memoryId: undefined })
})

test('a record IPFS took but the store could not keep is unpinned again, and a retry writes one record', async (t) => {
  const { service, store, pointers, addCalls, removeCalls } = setup()
  const errors = t.mock.method(console, 'error', () => {})
  const add = store.add
  store.add = async () => { throw new Error('disk full') }
  await assert.rejects(service.publishMemory('m1'), /disk full/)
  assert.equal(addCalls.length, 1)
  assert.deepEqual(removeCalls, [addCalls[0]])
  assert.equal(pointers.size, 0)
  assert.equal(errors.mock.callCount(), 0)

  store.add = add
  const retry = await service.publishMemory('m1')
  assert.equal(retry.reused, false)
  assert.deepEqual((await store.list()).map((e) => e.cid), [retry.cid])
  assert.deepEqual(removeCalls, [addCalls[0]])
})

test('a CID IPFS reports that is not the record\'s is unpinned, and a failed unpin is logged with the CID', async (t) => {
  const { service, store, ipfs, removeCalls } = setup()
  const errors = t.mock.method(console, 'error', () => {})
  ipfs.addRecord = async () => 'bafkreiother'
  await assert.rejects(service.publishMemory('m1'), (e) => e.status === 502 && /different CID/.test(e.message))
  assert.deepEqual(removeCalls, ['bafkreiother'])
  assert.equal(errors.mock.callCount(), 0)

  ipfs.removeRecord = async () => { throw new Error('IPFS API timeout') }
  await assert.rejects(service.publishMemory('m1'), (e) => e.status === 502)
  assert.equal(errors.mock.callCount(), 1)
  assert.match(errors.mock.calls[0].arguments[0], /bafkreiother/)
  assert.match(errors.mock.calls[0].arguments[0], /IPFS API timeout/)
  assert.equal((await store.list()).length, 0)
})

test('a failed IPFS add unpins nothing, and a patch, withdrawal or note the store could not keep is unpinned too', async (t) => {
  const { service, store, ipfs, memories, removeCalls, addCalls } = setup()
  t.mock.method(console, 'error', () => {})
  const first = await service.publishMemory('m1')
  const addRecord = ipfs.addRecord
  ipfs.addRecord = async () => { throw new Error('ECONNREFUSED') }
  memories.get('m1').content.text = 'Edited.'
  await assert.rejects(service.patchMemory('m1'), (e) => e.status === 502)
  assert.deepEqual(removeCalls, [])

  ipfs.addRecord = addRecord
  const add = store.add
  store.add = async () => { throw new Error('disk full') }
  await assert.rejects(service.patchMemory('m1'), /disk full/)
  await assert.rejects(service.withdraw(first.cid), /disk full/)
  await assert.rejects(service.annotate(first.cid, { note: 'Context.' }), /disk full/)
  store.add = add
  assert.deepEqual(removeCalls, addCalls.slice(1))
  assert.equal(removeCalls.length, 3)
})

test('a retry after a failed pointer write reuses its own record when another memory uses an earlier record of the same snapshot', async () => {
  const { service, store, memories, graph, pointers } = setup()
  memories.get('m2').content.text = 'The loom holds.'
  const taken = await service.publishMemory('m2')
  const setPointers = graph.setRecordPointers
  graph.setRecordPointers = async () => { throw new Error('neo4j down') }
  await assert.rejects(service.publishMemory('m1'))
  graph.setRecordPointers = setPointers
  const lost = (await store.list()).find((e) => e.cid !== taken.cid)

  const retry = await service.publishMemory('m1')
  assert.equal(retry.reused, true)
  assert.equal(retry.cid, lost.cid)
  assert.equal((await store.list()).length, 2)
  assert.deepEqual(pointers.get('m1'), pointersFor(lost.cid, lost.cid, author, retry.record.memory))
})

test('publishing again refuses when a patch of the author is missing, and keeps the pointer on the newest version', async () => {
  const ctx = setup()
  const { service, memories, pointers, dir } = ctx
  const first = await service.publishMemory('m1')
  memories.get('m1').content.text = 'Edited.'
  const patch = await service.patchMemory('m1')
  fs.unlinkSync(path.join(dir, 'objects', `${patch.cid}.json`))
  await refusesWithoutWriting(ctx, () => service.publishMemory('m1'), 409, /Some records in this history are not available on this server, so it cannot be published again/)
  assert.deepEqual(pointers.get('m1'), pointersFor(first.cid, patch.cid, author, patch.record.memory))
})

test('publishing again refuses when the author\'s withdrawal is missing, and the Withdrawn mark stays', async () => {
  const ctx = setup()
  const { service, memories, dir } = ctx
  const first = await service.publishMemory('m1')
  const gone = await service.withdraw(first.cid)
  fs.unlinkSync(path.join(dir, 'objects', `${gone.cid}.json`))
  await refusesWithoutWriting(ctx, () => service.publishMemory('m1'), 409, /cannot be published again/)
  assert.equal(memories.get('m1').record.withdrawnAt, gone.record.createdAt)
})

test('a missing own record file is fetched again from the local IPFS node and put back', async () => {
  const ctx = setup()
  const { service, memories, pointers, dir, ipfs, serveBlocks, store } = ctx
  ipfs.getBlock = serveBlocks
  const first = await service.publishMemory('m1')
  memories.get('m1').content.text = 'Edited.'
  const patch = await service.patchMemory('m1')
  const gone = await service.withdraw(first.cid)
  for (const cid of [first.cid, patch.cid, gone.cid]) fs.unlinkSync(path.join(dir, 'objects', `${cid}.json`))

  const history = await service.history(first.cid)
  assert.equal(history.head, patch.cid)
  assert.equal(history.withdrawn.cid, gone.cid)
  assert.deepEqual(history.unavailable, [])
  for (const cid of [first.cid, patch.cid, gone.cid]) assert.equal((await store.get(cid)).bytes.equals(ctx.blocks.get(cid)), true)

  // Publishing again keeps the pointer on the newest version and the withdrawal
  fs.unlinkSync(path.join(dir, 'objects', `${patch.cid}.json`))
  fs.unlinkSync(path.join(dir, 'objects', `${gone.cid}.json`))
  const again = await service.publishMemory('m1')
  assert.equal(again.reused, true)
  assert.deepEqual(pointers.get('m1'), pointersFor(first.cid, patch.cid, author, patch.record.memory, gone.record.createdAt))
})

test('a record is not fetched again when the node gives other bytes, the IPFS feature is off, or it is not own', async () => {
  const ctx = setup()
  const { service, memories, dir, ipfs, store, features, blocks, serveBlocks } = ctx
  const first = await service.publishMemory('m1')
  memories.get('m1').content.text = 'Edited.'
  const patch = await service.patchMemory('m1')
  const foreign = await heldRecord(store, otherAuthor, { kind: 'annotate', root: first.cid, target: first.cid, note: 'Theirs.' })
  blocks.set(foreign.cid, foreign.bytes)
  const fetched = []
  ipfs.getBlock = async (cid) => (fetched.push(cid), serveBlocks(cid))
  fs.unlinkSync(path.join(dir, 'objects', `${foreign.cid}.json`))
  fs.unlinkSync(path.join(dir, 'objects', `${patch.cid}.json`))

  features.isEnabled = (id) => id !== 'ipfs'
  assert.deepEqual((await service.lineageOf(first.cid)).unavailable.map((e) => e.cid).sort(), [patch.cid, foreign.cid].sort())
  assert.deepEqual(fetched, [])
  features.isEnabled = () => true

  blocks.set(patch.cid, Buffer.from('{"not":"the record"}'))
  assert.deepEqual((await service.history(first.cid)).unavailable.sort(), [patch.cid, foreign.cid].sort())
  assert.deepEqual(fetched, [patch.cid])
  assert.equal(fs.existsSync(path.join(dir, 'objects', `${patch.cid}.json`)), false)
})

test('a damaged own record file is not replaced by the bytes the node holds', async (t) => {
  const { service, memories, dir, ipfs, serveBlocks } = setup()
  const errors = t.mock.method(console, 'error', () => {})
  ipfs.getBlock = serveBlocks
  const first = await service.publishMemory('m1')
  memories.get('m1').content.text = 'Edited.'
  const patch = await service.patchMemory('m1')
  const file = path.join(dir, 'objects', `${patch.cid}.json`)
  fs.writeFileSync(file, 'damaged')
  assert.deepEqual((await service.history(first.cid)).unavailable, [patch.cid])
  assert.equal(fs.readFileSync(file, 'utf8'), 'damaged')
  assert.equal(errors.mock.callCount(), 1)
  assert.match(errors.mock.calls[0].arguments[0], new RegExp(patch.cid))
})

test('missing own record files are fetched again at most eight at a time', async () => {
  const { service, dir, ipfs, serveBlocks } = setup()
  const first = await service.publishMemory('m1')
  const notes = []
  for (let i = 0; i < 20; i++) notes.push(await service.annotate(first.cid, { note: `Note ${i}.` }))
  for (const note of notes) fs.unlinkSync(path.join(dir, 'objects', `${note.cid}.json`))
  let inFlight = 0
  let most = 0
  ipfs.getBlock = async (cid) => {
    most = Math.max(most, ++inFlight)
    await new Promise((resolve) => setTimeout(resolve, 5))
    inFlight--
    return serveBlocks(cid)
  }
  const history = await service.history(first.cid)
  assert.deepEqual(history.unavailable, [])
  assert.equal(history.annotations.length, 20)
  assert.equal(most, 8)
})

test('publishing fetches no missing file of an earlier record of the same snapshot, and does not reuse it', async () => {
  const { service, store, memories, graph, dir, ipfs, serveBlocks } = setup()
  const setPointers = graph.setRecordPointers
  graph.setRecordPointers = async () => { throw new Error('neo4j down') }
  await assert.rejects(service.publishMemory('m1'))
  graph.setRecordPointers = setPointers
  const [lost] = await store.list()
  const note = await service.annotate(lost.cid, { note: 'Context.' })
  fs.unlinkSync(path.join(dir, 'objects', `${note.cid}.json`))
  const fetched = []
  ipfs.getBlock = async (cid) => (fetched.push(cid), serveBlocks(cid))
  assert.equal(memories.get('m1').record, null)
  const retry = await service.publishMemory('m1')
  assert.equal(retry.reused, false)
  assert.notEqual(retry.cid, lost.cid)
  assert.deepEqual(fetched, [])
})

// A publish by this server's wallet, signed elsewhere and held here with another origin
const heldElsewhere = async (store, memory, origin) => {
  const sign = (m) => bs58.encode(nacl.sign.detached(Buffer.from(m, 'utf-8'), secretKey))
  const root = buildRecord({ kind: 'publish', author, createdAt: '2026-12-10T00:00:00.000Z', prev: null, root: null, target: null, memory: snapshotOf(memory), note: null }, sign)
  await store.add({ ...root, origin })
  memory.record = { root: root.cid, head: root.cid, author }
  return root
}

for (const [label, origin] of [
  ['mirrored from a peer', peerOrigin('laptop')],
  ['imported by CID while the wallet feature was off, or before own records were claimed', ORIGIN.CID_IMPORT]
]) {
  test(`a memory whose own-wallet root is held as ${label} can be patched and withdrawn here`, async (t) => {
    const { service, store, memories, dir } = setup()
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
    const root = await heldElsewhere(store, memories.get('m1'), origin)
    memories.get('m1').content.text = 'Edited on this machine.'
    const patched = await service.patchMemory('m1')
    assert.equal(patched.record.root, root.cid)
    assert.equal(await store.isOwn(root.cid), true, 'claimed as own')
    await assert.rejects(store.drop(root.cid), (e) => e.code === 'RECORD_NOT_DROPPABLE')
    assert.deepEqual((await service.listOwn()).map((e) => e.cid).sort(), [root.cid, patched.cid].sort())
    const withdrawn = await service.withdraw(root.cid)
    assert.equal(withdrawn.record.kind, 'invalidate')
  })
}

test('claimOwnRecords claims every record of a wallet on this server once, and the claim outlasts a reload', async (t) => {
  const { service, store, memories, held, dir } = setup()
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const mine = await heldElsewhere(store, memories.get('m1'), peerOrigin('laptop'))
  const otherSign = (m) => bs58.encode(nacl.sign.detached(Buffer.from(m, 'utf-8'), other.secretKey))
  const theirs = buildRecord({ kind: 'publish', author: otherAuthor, createdAt: '2026-12-10T00:00:01.000Z', prev: null, root: null, target: null, memory: snapshotOf(memories.get('m2')), note: null }, otherSign)
  await store.add({ ...theirs, origin: ORIGIN.CID_IMPORT })
  assert.equal(await service.claimOwnRecords(), 1)
  assert.equal(await service.claimOwnRecords(), 0)
  assert.equal(await store.isOwn(theirs.cid), false)

  // Later the other wallet is added on this server
  held.add(otherAuthor)
  assert.equal(await service.claimOwnRecords(), 1)
  const reloaded = createRecordStore({ dir })
  for (const cid of [mine.cid, theirs.cid]) assert.equal(await reloaded.isOwn(cid), true)
  const entry = (await reloaded.list()).find((e) => e.cid === mine.cid)
  assert.equal(entry.origin, 'own')
  const lines = fs.readFileSync(path.join(dir, 'log.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
  assert.deepEqual(lines.filter((l) => l.event === 'claimed').map((l) => l.cid).sort(), [mine.cid, theirs.cid].sort())
})

test('claimOwnRecords with one cid claims only that record', async (t) => {
  const { service, store, memories, dir } = setup()
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const root = await heldElsewhere(store, memories.get('m1'), peerOrigin('laptop'))
  const sign = (m) => bs58.encode(nacl.sign.detached(Buffer.from(m, 'utf-8'), secretKey))
  const patchRecord = buildRecord({ kind: 'patch', author, createdAt: '2026-12-10T00:00:05.000Z', prev: root.cid, root: root.cid, target: root.cid, memory: snapshotOf(memories.get('m2')), note: null }, sign)
  await store.add({ ...patchRecord, origin: peerOrigin('laptop') })
  assert.equal(await service.claimOwnRecords({ cid: patchRecord.cid }), 1)
  assert.equal(await store.isOwn(patchRecord.cid), true)
  assert.equal(await store.isOwn(root.cid), false)
})

test('a damaged own record file is fetched from IPFS once, and again only after the file is gone', async (t) => {
  const { service, memories, dir, ipfs, serveBlocks } = setup()
  const errors = t.mock.method(console, 'error', () => {})
  const first = await service.publishMemory('m1')
  memories.get('m1').content.text = 'Edited.'
  const patch = await service.patchMemory('m1')
  const fetched = []
  ipfs.getBlock = async (cid) => (fetched.push(cid), serveBlocks(cid))
  const file = path.join(dir, 'objects', `${patch.cid}.json`)
  fs.writeFileSync(file, 'damaged')
  for (let i = 0; i < 3; i++) assert.deepEqual((await service.history(first.cid)).unavailable, [patch.cid])
  assert.deepEqual(fetched, [patch.cid])
  assert.equal(errors.mock.callCount(), 1)

  fs.unlinkSync(file)
  assert.deepEqual((await service.history(first.cid)).unavailable, [])
  assert.deepEqual(fetched, [patch.cid, patch.cid])
})

// A pin registry entry as the IPFS service keeps it
const pinOf = (cid, fields = {}) => ({ cid, name: `record-${cid}`, type: 'record', size: 1, pinnedAt: '2026-12-10T00:00:00.000Z', source: 'void-record', ...fields })
const START = new Date('2026-12-11T00:00:00.000Z')

test('the pin sweep unpins only record pins of its own adds, from before the start, that no stored record refers to', async (t) => {
  const { service, store, ipfs, removeCalls } = setup()
  t.mock.method(console, 'log', () => {})
  const own = await service.publishMemory('m1')
  const mirrored = await heldRecord(store, otherAuthor, { kind: 'publish', memory: snapshotOf(fakeMemory('x', 'Theirs.')) })
  const imported = await heldRecord(store, otherAuthor, { kind: 'publish', memory: snapshotOf(fakeMemory('y', 'Imported.')), createdAt: '2026-12-11T13:00:00.000Z' }, 'cid-import')
  const orphan = cidOf(Buffer.from('a record whose store write never happened'))
  const otherOrphan = cidOf(Buffer.from('another one'))
  const ownV0 = bs58.encode(Buffer.from(`1220${cidDigest(own.cid)}`, 'hex')) // the own record's CID v0 spelling
  ipfs.listPins = async () => [
    pinOf(orphan),
    pinOf(own.cid),
    pinOf(ownV0),
    pinOf(mirrored.cid),
    pinOf(imported.cid, { source: 'void-record-import' }),
    pinOf(cidOf(Buffer.from('a memory pin')), { type: 'memory', source: 'void-record' }),
    pinOf(cidOf(Buffer.from('an upload')), { type: 'file', source: 'upload' }),
    pinOf(cidOf(Buffer.from('a pin of a record import')), { source: 'void-record-import' }),
    pinOf(cidOf(Buffer.from('added during this run')), { pinnedAt: '2026-12-11T00:00:01.000Z' }),
    pinOf(cidOf(Buffer.from('no time')), { pinnedAt: undefined }),
    pinOf('not-a-cid'),
    pinOf(otherOrphan)
  ]
  assert.deepEqual(await service.sweepUnstoredPins({ before: START }), { unpinned: [orphan, otherOrphan], failed: null })
  assert.deepEqual(removeCalls, [orphan, otherOrphan])
})

test('the pin sweep stops at the first failed unpin, skips a record stored meanwhile, and does nothing with IPFS off', async (t) => {
  const { service, store, ipfs, features, removeCalls } = setup()
  const errors = t.mock.method(console, 'error', () => {})
  const a = cidOf(Buffer.from('orphan a'))
  const b = cidOf(Buffer.from('orphan b'))
  const listed = await heldRecord(store, otherAuthor, { kind: 'publish', memory: snapshotOf(fakeMemory('x', 'Theirs.')) })
  const pins = [pinOf(a), pinOf(b)]
  ipfs.listPins = async () => pins
  ipfs.removeRecord = async (cid) => { throw new Error(`IPFS API error: 500 for ${cid}`) }
  assert.deepEqual(await service.sweepUnstoredPins({ before: START }), { unpinned: [], failed: a })
  assert.equal(errors.mock.callCount(), 1)
  assert.match(errors.mock.calls[0].arguments[0], new RegExp(a))

  features.isEnabled = (id) => id !== 'ipfs'
  ipfs.listPins = async () => { throw new Error('must not be read with IPFS off') }
  assert.deepEqual(await service.sweepUnstoredPins({ before: START }), { unpinned: [], failed: null })
  features.isEnabled = () => true

  // The store gains `late` after the listing: the check right before the unpin sees it
  const late = cidOf(Buffer.from('stored late'))
  ipfs.listPins = async () => [pinOf(late), pinOf(listed.cid)]
  const has = store.has
  store.has = async (cid) => cid === late || has(cid)
  ipfs.removeRecord = async (cid) => { removeCalls.push(cid) }
  assert.deepEqual(await service.sweepUnstoredPins({ before: START }), { unpinned: [], failed: null })
  assert.deepEqual(removeCalls, [])
})

test('the pin sweep waits for a write in progress', async (t) => {
  const { service, store, ipfs, addCalls, removeCalls } = setup()
  t.mock.method(console, 'log', () => {})
  let release = null
  const add = store.add
  store.add = async (input) => { await new Promise((resolve) => { release = resolve }); return add(input) }
  const publishing = service.publishMemory('m1')
  while (!release) await new Promise((resolve) => setImmediate(resolve))
  // The record is pinned but not stored yet; even listed as pinned before the start, it is not swept
  ipfs.listPins = async () => [pinOf(addCalls[0])]
  const sweeping = service.sweepUnstoredPins({ before: START })
  release()
  const published = await publishing
  assert.deepEqual(await sweeping, { unpinned: [], failed: null })
  assert.equal(await store.has(published.cid), true)
  assert.deepEqual(removeCalls, [])
})

test('the pin sweep unpins nothing when the record log is missing, even with object files on disk', async (t) => {
  const { service, dir, ipfs, removeCalls } = setup()
  const logs = t.mock.method(console, 'log', () => {})
  const own = await service.publishMemory('m1')
  const orphan = cidOf(Buffer.from('an orphan'))
  ipfs.listPins = async () => [pinOf(own.cid), pinOf(orphan)]
  fs.rmSync(path.join(dir, 'log.jsonl'))
  const reloaded = createRecordService({ store: createRecordStore({ dir }), wallet: setup().wallet, ipfs, graph: setup().graph, features: { isEnabled: () => true } })
  assert.deepEqual(await reloaded.sweepUnstoredPins({ before: START }), { unpinned: [], failed: null })
  assert.deepEqual(removeCalls, [])
  assert.match(logs.mock.calls.map((c) => c.arguments[0]).join('\n'), /sweep skipped/)
})

test('the pin sweep unpins nothing in an empty data directory with a populated pin registry', async (t) => {
  const { service, ipfs, removeCalls } = setup()
  t.mock.method(console, 'log', () => {})
  ipfs.listPins = async () => [pinOf(cidOf(Buffer.from('published elsewhere'))), pinOf(cidOf(Buffer.from('published too')))]
  assert.deepEqual(await service.sweepUnstoredPins({ before: START }), { unpinned: [], failed: null })
  assert.deepEqual(removeCalls, [])
})

test('the pin sweep keeps a pin whose object file is on disk in any spelling, or that another pin names', async (t) => {
  const { service, dir, ipfs, removeCalls } = setup()
  t.mock.method(console, 'log', () => {})
  await service.publishMemory('m1')
  const unlisted = buildRecord({ kind: 'publish', author, createdAt: '2026-12-01T00:00:00.000Z', prev: null, root: null, target: null, memory: snapshotOf(fakeMemory('z', 'On disk only.')), note: null }, (m) => bs58.encode(nacl.sign.detached(Buffer.from(m, 'utf-8'), secretKey)))
  fs.writeFileSync(path.join(dir, 'objects', `${unlisted.cid}.json`), unlisted.bytes)
  const unlistedV0 = bs58.encode(Buffer.from(`1220${cidDigest(unlisted.cid)}`, 'hex'))
  const shared = cidOf(Buffer.from('the same bytes as an upload'))
  const orphan = cidOf(Buffer.from('a real orphan'))
  ipfs.listPins = async () => [pinOf(unlistedV0), pinOf(shared), pinOf(shared, { type: 'file', source: 'upload', name: 'upload.txt' }), pinOf(orphan)]
  assert.deepEqual(await service.sweepUnstoredPins({ before: START }), { unpinned: [orphan], failed: null })
  assert.deepEqual(removeCalls, [orphan])
})

test('a retry of Publish again after the pointer write failed reuses the root it signed', async () => {
  const { service, store, memories, graph, pointers } = setup()
  const first = await service.publishMemory('m1')
  await service.withdraw(first.cid)
  memories.get('m1').content.text = 'Said again.'
  const setPointers = graph.setRecordPointers
  graph.setRecordPointers = async () => { throw new Error('neo4j down') }
  await assert.rejects(service.republishMemory('m1'), /neo4j down/)
  graph.setRecordPointers = setPointers
  const publishes = async () => (await store.list()).filter((e) => e.kind === 'publish').map((e) => e.cid)
  const signed = (await publishes()).filter((cid) => cid !== first.cid)
  assert.equal(signed.length, 1)

  const retry = await service.republishMemory('m1')
  assert.equal(retry.reused, true)
  assert.equal(retry.cid, signed[0])
  assert.deepEqual(await publishes(), [first.cid, signed[0]])
  assert.equal(pointers.get('m1').root, signed[0])
})

test('Publish again of an unchanged memory never reuses the withdrawn root', async () => {
  const { service, memories } = setup()
  const first = await service.publishMemory('m1')
  await service.withdraw(first.cid)
  const again = await service.republishMemory('m1')
  assert.notEqual(again.cid, first.cid)
  assert.equal(again.reused, false)
  assert.equal(memories.get('m1').record.root, again.cid)
})

test('a retry of Restore to graph after a failed write finishes the same memory', async () => {
  const { service, memories, graph, pointers } = setup()
  const first = await service.publishMemory('m1')
  memories.delete('m1')
  const setPointers = graph.setRecordPointers
  graph.setRecordPointers = async () => { throw new Error('neo4j down') }
  await assert.rejects(service.restore(first.cid), /neo4j down/)
  graph.setRecordPointers = setPointers
  assert.equal(memories.size, 2)

  const restored = await service.restore(first.cid)
  assert.equal(restored.id, `mem_rec_${first.cid}`)
  assert.equal(memories.size, 2, 'no second memory')
  assert.equal(pointers.get(restored.id).root, first.cid)
  await assert.rejects(service.restore(first.cid), (e) => e.status === 409)
})

test('Restore to graph refuses a memory with the restored id that is not an earlier restore of this record', async () => {
  const { service, memories, pointers } = setup()
  const first = await service.publishMemory('m1')
  const snapshot = first.record.memory
  memories.delete('m1')
  const id = `mem_rec_${first.cid}`
  const clash = (memory) => memories.set(id, { ...fakeMemory(id, snapshot.text), ...memory })
  for (const memory of [
    { source: 'federation' },
    { content: { text: 'Something else.', context: '', impact: '', significance: 'normal' } },
    { record: { root: 'bafkreiotherroot', head: 'bafkreiotherroot' } }
  ]) {
    clash(memory)
    const before = JSON.stringify(memories.get(id))
    await assert.rejects(service.restore(first.cid), (e) => e.status === 409 && /not an earlier restore of this record/.test(e.message))
    assert.equal(JSON.stringify(memories.get(id)), before, 'left as it was')
    assert.equal(pointers.has(id), false)
  }

  // What a failed restore of this root leaves is taken over
  clash({ source: 'manual', tags: ['auto'] })
  const restored = await service.restore(first.cid)
  assert.equal(restored.id, id)
  assert.deepEqual(memories.get(id).tags, snapshot.tags)
  assert.equal(pointers.get(id).root, first.cid)
})

test('pointImported refuses a version or root dropped from the mirror, so an approval racing a drop is undone', async () => {
  const { service, store, pointers } = setup()
  const root = await mirroredRecord(store, { kind: 'publish', memory: snapshotOf(fakeMemory('x', 'Theirs.')) })
  const fix = await mirroredRecord(store, { kind: 'patch', root: root.cid, target: root.cid, prev: root.cid, memory: snapshotOf(fakeMemory('x', 'Theirs, fixed.')) })
  await store.drop(fix.cid)
  await assert.rejects(service.pointImported('m1', { root: root.cid, head: fix.cid }), (e) => e.status === 409)
  await store.drop(root.cid)
  await assert.rejects(service.pointImported('m1', { root: root.cid, head: root.cid }), (e) => e.status === 409)
  assert.equal(pointers.has('m1'), false)
})
