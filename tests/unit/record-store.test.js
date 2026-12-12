// Record store: append-only objects plus a log, rebuilt on load.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const nacl = require('tweetnacl')
const bs58Pkg = require('bs58')
const bs58 = bs58Pkg.default || bs58Pkg

const { buildRecord } = require('../../server/services/federation/records/record-format')
const { createRecordStore, peerOrigin, ORIGIN } = require('../../server/services/federation/records/record-store')

const { publicKey, secretKey } = nacl.sign.keyPair.fromSeed(Buffer.alloc(32, 7))
const author = bs58.encode(publicKey)
const sign = (m) => bs58.encode(nacl.sign.detached(Buffer.from(m, 'utf-8'), secretKey))

const sample = (over = {}) => ({
  kind: 'publish',
  author,
  createdAt: '2026-12-11T00:00:00.000Z',
  prev: null,
  root: null,
  target: null,
  memory: { text: 'The loom holds.', context: '', category: 'emergence', tags: ['a', 'b'], importance: 0.5, stage: 1, timestamp: '2026-12-10T00:00:00.000Z' },
  note: null,
  ...over
})

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'record-store-'))
const readLog = (dir) => fs.readFileSync(path.join(dir, 'log.jsonl'), 'utf8').trim().split('\n').map(JSON.parse)

test('add writes the object once, appends one log line, and is found again after a reload', async () => {
  const dir = tmp()
  const { record, bytes, cid } = buildRecord(sample(), sign)
  const store = createRecordStore({ dir })
  assert.deepEqual(await store.add({ cid, bytes, record, origin: 'own' }), { added: true })
  assert.deepEqual(await store.add({ cid, bytes, record, origin: 'own' }), { added: false })
  assert.equal(fs.readFileSync(path.join(dir, 'objects', `${cid}.json`)).equals(bytes), true)
  const lines = readLog(dir)
  assert.equal(lines.length, 1)
  assert.deepEqual(Object.keys(lines[0]).sort(), ['at', 'author', 'cid', 'event', 'kind', 'origin', 'root', 'target'])
  assert.equal(lines[0].event, 'created')
  const again = createRecordStore({ dir })
  assert.equal(await again.isOwn(cid), true)
  assert.equal(await again.has(cid), true)
  assert.equal((await again.get(cid)).bytes.equals(bytes), true)
  assert.deepEqual((await again.get(cid)).record, record)
})

test('a record from elsewhere is logged as received and is not own', async () => {
  const dir = tmp()
  const { record, bytes, cid } = buildRecord(sample(), sign)
  const store = createRecordStore({ dir })
  await store.add({ cid, bytes, record, origin: peerOrigin('peer-1') })
  assert.equal(readLog(dir)[0].event, 'received')
  assert.equal(await store.isOwn(cid), false)
  assert.equal((await store.get(cid)).origin, 'peer:peer-1')
  assert.equal(await store.get('bafkreinothing'), null)
})

test('headOf follows the order records were added; findOwnRootBySnapshot matches own publish records only', async () => {
  const dir = tmp()
  const store = createRecordStore({ dir })
  const first = buildRecord(sample(), sign)
  const second = buildRecord(sample({ createdAt: '2026-12-11T00:00:01.000Z', prev: first.cid, memory: { ...sample().memory, text: 'Another.' } }), sign)
  const foreign = buildRecord(sample({ createdAt: '2026-12-11T00:00:02.000Z', memory: { ...sample().memory, text: 'Elsewhere.' } }), sign)
  assert.equal(await store.headOf(author), null)
  await store.add({ ...first, origin: 'own' })
  assert.equal(await store.headOf(author), first.cid)
  await store.add({ ...second, origin: 'own' })
  assert.equal(await store.headOf(author), second.cid)
  await store.add({ ...foreign, origin: peerOrigin('peer-1') })

  const { snapshotHash } = require('../../server/services/federation/records/record-format')
  assert.equal(await store.findOwnRootBySnapshot(snapshotHash(first.record.memory)), first.cid)
  assert.equal(await store.findOwnRootBySnapshot(snapshotHash(second.record.memory)), second.cid)
  assert.equal(await store.findOwnRootBySnapshot(snapshotHash(foreign.record.memory)), null)

  assert.deepEqual((await store.list()).map((e) => e.cid), [first.cid, second.cid, foreign.cid])
  assert.deepEqual((await store.list({ origin: 'own' })).map((e) => e.cid), [first.cid, second.cid])
  assert.deepEqual((await store.list({ origin: peerOrigin('peer-1') })).map((e) => e.cid), [foreign.cid])
  assert.equal((await store.list({ author: 'nobody' })).length, 0)
  assert.deepEqual((await store.list({ root: first.cid })).map((e) => e.cid), [first.cid])
})

test('a log whose lines are out of time order (after a restore merge) loads in time order', async () => {
  const dir = tmp()
  const first = buildRecord(sample(), sign)
  const second = buildRecord(sample({ createdAt: '2026-12-11T00:00:01.000Z', prev: first.cid, memory: { ...sample().memory, text: 'Second.' } }), sign)
  const third = buildRecord(sample({ createdAt: '2026-12-11T00:00:02.000Z', prev: second.cid, memory: { ...sample().memory, text: 'Third.' } }), sign)
  const times = { [first.cid]: '2026-12-11T01:00:00.000Z', [second.cid]: '2026-12-11T02:00:00.000Z', [third.cid]: '2026-12-11T03:00:00.000Z' }
  let at = null
  const writer = createRecordStore({ dir, now: () => new Date(at) })
  // Out of time order, as a restore merge can leave them
  for (const r of [third, first, second]) {
    at = times[r.cid]
    await writer.add({ ...r, origin: 'own' })
  }
  const store = createRecordStore({ dir })
  assert.equal(await store.headOf(author), third.cid)
  assert.deepEqual((await store.list()).map((e) => e.cid), [first.cid, second.cid, third.cid])

  const fourth = buildRecord(sample({ createdAt: '2026-12-11T00:00:03.000Z', prev: third.cid, memory: { ...sample().memory, text: 'Fourth.' } }), sign)
  await store.add({ ...fourth, origin: 'own' })
  assert.equal(await store.headOf(author), fourth.cid)
  assert.deepEqual((await store.list()).map((e) => e.cid), [first.cid, second.cid, third.cid, fourth.cid])
})

test('log lines with the same time keep their file order', async () => {
  const dir = tmp()
  const first = buildRecord(sample(), sign)
  const second = buildRecord(sample({ createdAt: '2026-12-11T00:00:01.000Z', memory: { ...sample().memory, text: 'Second.' } }), sign)
  const writer = createRecordStore({ dir, now: () => new Date('2026-12-11T01:00:00.000Z') })
  await writer.add({ ...first, origin: 'own' })
  await writer.add({ ...second, origin: 'own' })
  const store = createRecordStore({ dir })
  assert.equal(await store.headOf(author), second.cid)
  assert.deepEqual((await store.list()).map((e) => e.cid), [first.cid, second.cid])
})

test('a half-written last log line is skipped', async () => {
  const dir = tmp()
  const { record, bytes, cid } = buildRecord(sample(), sign)
  await createRecordStore({ dir }).add({ cid, bytes, record, origin: 'own' })
  fs.appendFileSync(path.join(dir, 'log.jsonl'), '{"at":"2026')
  const store = createRecordStore({ dir })
  assert.equal((await store.list()).length, 1)
  const next = buildRecord(sample({ createdAt: '2026-12-11T00:00:01.000Z' }), sign)
  await store.add({ ...next, origin: 'own' })
  assert.deepEqual((await createRecordStore({ dir }).list()).map((e) => e.cid), [cid, next.cid])
})

test('an object file with no log line is never overwritten', async () => {
  const dir = tmp()
  const { record, bytes, cid } = buildRecord(sample(), sign)
  fs.mkdirSync(path.join(dir, 'objects'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'objects', `${cid}.json`), 'other bytes')
  const store = createRecordStore({ dir })
  await assert.rejects(store.add({ cid, bytes, record, origin: 'own' }), /already exists/)
  assert.equal(fs.readFileSync(path.join(dir, 'objects', `${cid}.json`), 'utf8'), 'other bytes')
})

test('identical object bytes with no log line are logged without a rewrite', async () => {
  const dir = tmp()
  const { record, bytes, cid } = buildRecord(sample(), sign)
  fs.mkdirSync(path.join(dir, 'objects'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'objects', `${cid}.json`), bytes)
  const store = createRecordStore({ dir })
  assert.deepEqual(await store.add({ cid, bytes, record, origin: 'own' }), { added: true })
  assert.equal(readLog(dir).length, 1)
  assert.equal(await store.isOwn(cid), true)
})

test('a logged record whose object file is missing gets its verified bytes back; the log is not touched', async () => {
  const dir = tmp()
  const { record, bytes, cid } = buildRecord(sample(), sign)
  const store = createRecordStore({ dir })
  await store.add({ cid, bytes, record, origin: 'own' })
  const log = fs.readFileSync(path.join(dir, 'log.jsonl'), 'utf8')
  fs.rmSync(path.join(dir, 'objects', `${cid}.json`))
  for (const s of [store, createRecordStore({ dir })]) {
    fs.rmSync(path.join(dir, 'objects', `${cid}.json`), { force: true })
    assert.deepEqual(await s.add({ cid, bytes, record, origin: ORIGIN.CID_IMPORT }), { added: false, restored: true })
    assert.equal(fs.readFileSync(path.join(dir, 'objects', `${cid}.json`)).equals(bytes), true)
    assert.equal(fs.readFileSync(path.join(dir, 'log.jsonl'), 'utf8'), log)
    assert.equal(await s.isOwn(cid), true, 'the origin stays own')
    assert.deepEqual(await s.add({ cid, bytes, record, origin: 'own' }), { added: false })
  }
})

test('a logged record whose object file holds other bytes is never overwritten', async () => {
  const dir = tmp()
  const { record, bytes, cid } = buildRecord(sample(), sign)
  const store = createRecordStore({ dir })
  await store.add({ cid, bytes, record, origin: 'own' })
  const log = fs.readFileSync(path.join(dir, 'log.jsonl'), 'utf8')
  fs.writeFileSync(path.join(dir, 'objects', `${cid}.json`), 'damaged')
  await assert.rejects(store.add({ cid, bytes, record, origin: ORIGIN.CID_IMPORT }), (e) => /already exists with different content/.test(e.message) && e.code === 'RECORD_OBJECT_CONFLICT')
  assert.equal(fs.readFileSync(path.join(dir, 'objects', `${cid}.json`), 'utf8'), 'damaged')
  assert.equal(fs.readFileSync(path.join(dir, 'log.jsonl'), 'utf8'), log)
})

test('add refuses bytes that do not verify to the given cid', async () => {
  const dir = tmp()
  const { record, cid } = buildRecord(sample(), sign)
  const store = createRecordStore({ dir })
  await assert.rejects(store.add({ cid, bytes: Buffer.from('{}'), record, origin: 'own' }))
  assert.equal(await store.has(cid), false)
})

test('concurrent adds of the same record log it once', async () => {
  const dir = tmp()
  const { record, bytes, cid } = buildRecord(sample(), sign)
  const store = createRecordStore({ dir })
  const results = await Promise.all([1, 2, 3].map(() => store.add({ cid, bytes, record, origin: 'own' })))
  assert.deepEqual(results.map((r) => r.added), [true, false, false])
  assert.equal(readLog(dir).length, 1)
})

test('isOwnDigest knows the digest of every own record, after a reload too, and not of a received one', async () => {
  const { cidDigest } = require('../../server/services/federation/records/record-format')
  const dir = tmp()
  const own = buildRecord(sample(), sign)
  const received = buildRecord(sample({ memory: { ...sample().memory, text: 'Elsewhere.' } }), sign)
  const store = createRecordStore({ dir })
  await store.add({ ...own, origin: 'own' })
  await store.add({ ...received, origin: peerOrigin('peer-1') })
  for (const s of [store, createRecordStore({ dir })]) {
    assert.equal(await s.isOwnDigest(cidDigest(own.cid)), true)
    assert.equal(await s.isOwnDigest(cidDigest(received.cid)), false)
    assert.equal(await s.isOwnDigest('00'.repeat(32)), false)
  }
})

test('findOwnRootBySnapshot skips an own object that is missing or does not verify; get stays strict', async () => {
  const { snapshotHash } = require('../../server/services/federation/records/record-format')
  const dir = tmp()
  const store = createRecordStore({ dir })
  const gone = buildRecord(sample(), sign)
  const damaged = buildRecord(sample({ createdAt: '2026-12-11T00:00:01.000Z', memory: { ...sample().memory, text: 'Damaged.' } }), sign)
  const kept = buildRecord(sample({ createdAt: '2026-12-11T00:00:02.000Z', memory: { ...sample().memory, text: 'Kept.' } }), sign)
  for (const r of [gone, damaged, kept]) await store.add({ ...r, origin: 'own' })
  fs.rmSync(path.join(dir, 'objects', `${gone.cid}.json`))
  fs.writeFileSync(path.join(dir, 'objects', `${damaged.cid}.json`), damaged.bytes.toString().replace('Damaged.', 'Changed!'))

  for (const s of [store, createRecordStore({ dir })]) {
    assert.equal(await s.findOwnRootBySnapshot(snapshotHash(kept.record.memory)), kept.cid)
    assert.equal(await s.findOwnRootBySnapshot(snapshotHash(gone.record.memory)), null)
    assert.equal(await s.findOwnRootBySnapshot(snapshotHash(damaged.record.memory)), null)
    await assert.rejects(s.get(gone.cid), { code: 'ENOENT' })
  }
})

const objectReads = (mock) => mock.mock.calls.filter((c) => String(c.arguments[0]).includes(`${path.sep}objects${path.sep}`)).map((c) => path.basename(String(c.arguments[0]), '.json'))

test('findOwnRootBySnapshot reads each own publish object at most once', async (t) => {
  const { snapshotHash } = require('../../server/services/federation/records/record-format')
  const dir = tmp()
  const store = createRecordStore({ dir })
  const a = buildRecord(sample({ memory: { ...sample().memory, text: 'First.' } }), sign)
  const b = buildRecord(sample({ createdAt: '2026-12-11T00:00:01.000Z', memory: { ...sample().memory, text: 'Second.' } }), sign)
  for (const r of [a, b]) await store.add({ ...r, origin: 'own' })
  // a fresh store has not read any object yet
  const fresh = createRecordStore({ dir })
  const read = t.mock.method(fs.promises, 'readFile')
  for (let i = 0; i < 3; i++) {
    assert.equal(await fresh.findOwnRootBySnapshot(snapshotHash(a.record.memory)), a.cid)
    assert.equal(await fresh.findOwnRootBySnapshot(snapshotHash(b.record.memory)), b.cid)
  }
  assert.deepEqual(objectReads(read).sort(), [a.cid, b.cid].sort())

  const c = buildRecord(sample({ createdAt: '2026-12-11T00:00:02.000Z', memory: { ...sample().memory, text: 'Third.' } }), sign)
  read.mock.resetCalls()
  await fresh.add({ ...c, origin: 'own' })
  assert.equal(await fresh.findOwnRootBySnapshot(snapshotHash(c.record.memory)), c.cid)
  assert.equal(await fresh.findOwnRootBySnapshot(snapshotHash(a.record.memory)), a.cid)
  assert.equal(objectReads(read).includes(a.cid), false)
  assert.equal(objectReads(read).includes(b.cid), false)
  assert.equal(objectReads(read).filter((id) => id === c.cid).length <= 1, true)
})

test('a failed log append does not glue the next line onto a fragment', async (t) => {
  const dir = tmp()
  const store = createRecordStore({ dir })
  const first = buildRecord(sample(), sign)
  const second = buildRecord(sample({ createdAt: '2026-12-11T00:00:01.000Z', memory: { ...sample().memory, text: 'Second.' } }), sign)
  const third = buildRecord(sample({ createdAt: '2026-12-11T00:00:02.000Z', memory: { ...sample().memory, text: 'Third.' } }), sign)
  await store.add({ ...first, origin: 'own' })
  const real = fs.promises.appendFile
  t.mock.method(fs.promises, 'appendFile', async (file, data, opts) => {
    await real(file, String(data).slice(0, 30), opts)
    throw new Error('disk full')
  }, { times: 1 })
  await assert.rejects(store.add({ ...second, origin: 'own' }), /disk full/)
  assert.equal(await store.has(second.cid), false)
  assert.deepEqual(await store.add({ ...third, origin: 'own' }), { added: true })
  const again = createRecordStore({ dir })
  assert.equal(await again.has(first.cid), true)
  assert.equal(await again.has(third.cid), true)
  assert.equal(await again.has(second.cid), false)
})

test('a load that fails can be retried', async (t) => {
  const dir = tmp()
  const store = createRecordStore({ dir })
  t.mock.method(fs.promises, 'mkdir', async () => { throw new Error('transient') }, { times: 1 })
  await assert.rejects(store.load(), /transient/)
  await store.load()
  const rec = buildRecord(sample(), sign)
  assert.deepEqual(await store.add({ ...rec, origin: 'own' }), { added: true })
})

test('add refuses an origin that is not own, cid-import or a peer origin, and writes nothing', async () => {
  const dir = tmp()
  const store = createRecordStore({ dir })
  const { record, bytes, cid } = buildRecord(sample(), sign)
  for (const origin of ['', undefined, 'peer:', 'Own', 'peer:a b', 'peer-1']) {
    await assert.rejects(store.add({ cid, bytes, record, origin }), /origin is not valid/)
  }
  assert.equal(fs.existsSync(path.join(dir, 'objects', `${cid}.json`)), false)
  assert.equal(fs.existsSync(path.join(dir, 'log.jsonl')), false)
})

test('peerOrigin builds a peer origin from a plain server id and refuses anything else', async () => {
  assert.deepEqual({ ...ORIGIN }, { OWN: 'own', CID_IMPORT: 'cid-import' })
  assert.equal(peerOrigin('own'), 'peer:own')
  assert.throws(() => peerOrigin('a b'))
  assert.throws(() => peerOrigin(''))
  assert.throws(() => peerOrigin(5))
  const store = createRecordStore({ dir: tmp() })
  const { record, bytes, cid } = buildRecord(sample(), sign)
  assert.deepEqual(await store.add({ cid, bytes, record, origin: peerOrigin('own') }), { added: true })
  const other = buildRecord(sample({ createdAt: '2026-12-11T00:00:09.000Z' }), sign)
  assert.deepEqual(await store.add({ ...other, origin: ORIGIN.CID_IMPORT }), { added: true })
})
