// Record service: publish a shared memory as a signed own record, with every outside dependency faked.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const nacl = require('tweetnacl')
const bs58Pkg = require('bs58')
const bs58 = bs58Pkg.default || bs58Pkg

const { snapshotOf, snapshotHash, cidDigest } = require('../../server/services/federation/records/record-format')
const { createRecordStore } = require('../../server/services/federation/records/record-store')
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

function setup() {
  const store = createRecordStore({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'record-service-')) })
  const memories = new Map([['m1', fakeMemory('m1', 'The loom holds.')], ['m2', fakeMemory('m2', 'A second thought.')]])
  const pointers = new Map()
  const keys = { [author]: secretKey, [otherAuthor]: other.secretKey }
  const wallet = { author: () => author, sign: (a, m) => bs58.encode(nacl.sign.detached(Buffer.from(m, 'utf-8'), keys[a])) }
  const addCalls = []
  const ipfs = { addRecord: async (bytes, cid) => (addCalls.push(cid), cid) }
  const graph = {
    getMemory: async (id) => memories.get(id) || null,
    setRecordPointers: async (id, p) => { pointers.set(id, p) }
  }
  const features = { isEnabled: () => true }
  const service = createRecordService({ store, wallet, ipfs, graph, features, now: () => new Date('2026-12-11T00:00:00.000Z') })
  return { store, memories, pointers, wallet, ipfs, graph, features, service, addCalls }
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
  assert.deepEqual(pointers.get('m1'), { root: cid, head: cid, author, hash: snapshotHash(record.memory) })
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

test('the second record of an author links to the first', async () => {
  const { service } = setup()
  const first = await service.publishMemory('m1')
  const second = await service.publishMemory('m2')
  assert.equal(second.record.prev, first.cid)
})

test('publishing a memory that already has a record returns it and writes nothing', async () => {
  const { service, store, memories, addCalls } = setup()
  const first = await service.publishMemory('m1')
  memories.get('m1').record = { root: first.cid, head: first.cid, author }
  const again = await service.publishMemory('m1')
  assert.equal(again.cid, first.cid)
  assert.equal(again.reused, true)
  assert.equal((await store.list()).length, 1)
  assert.equal(addCalls.length, 1)
})

test('republishing an edited memory keeps the pointer hash of the stored record', async () => {
  const { service, store, memories, pointers } = setup()
  const first = await service.publishMemory('m1')
  memories.get('m1').content.text = 'Edited since publishing.'
  memories.get('m1').record = { root: first.cid, head: first.cid, author }
  const again = await service.publishMemory('m1')
  assert.equal(again.reused, true)
  assert.equal((await store.list()).length, 1)
  assert.equal(pointers.get('m1').hash, snapshotHash(first.record.memory))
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
  assert.equal(pointers.get('m1').root, retry.cid)
  assert.equal(pointers.get('m1').author, author)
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
  assert.deepEqual(pointers.get('m1'), { root: retry.cid, head: retry.cid, author: otherAuthor, hash: pointers.get('m1').hash })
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
