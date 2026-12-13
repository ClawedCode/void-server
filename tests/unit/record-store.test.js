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

test('headOf follows the order records were added; findOwnRootsBySnapshot matches own publish records only', async () => {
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
  assert.deepEqual(await store.findOwnRootsBySnapshot(snapshotHash(first.record.memory)), [first.cid])
  assert.deepEqual(await store.findOwnRootsBySnapshot(snapshotHash(second.record.memory)), [second.cid])
  assert.deepEqual(await store.findOwnRootsBySnapshot(snapshotHash(foreign.record.memory)), [])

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

test('findOwnRootsBySnapshot skips an own object that is missing or does not verify; get stays strict', async () => {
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
    assert.deepEqual(await s.findOwnRootsBySnapshot(snapshotHash(kept.record.memory)), [kept.cid])
    assert.deepEqual(await s.findOwnRootsBySnapshot(snapshotHash(gone.record.memory)), [])
    assert.deepEqual(await s.findOwnRootsBySnapshot(snapshotHash(damaged.record.memory)), [])
    await assert.rejects(s.get(gone.cid), { code: 'ENOENT' })
  }
})

const objectReads = (mock) => mock.mock.calls.filter((c) => String(c.arguments[0]).includes(`${path.sep}objects${path.sep}`)).map((c) => path.basename(String(c.arguments[0]), '.json'))

test('findOwnRootsBySnapshot reads each own publish object at most once', async (t) => {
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
    assert.deepEqual(await fresh.findOwnRootsBySnapshot(snapshotHash(a.record.memory)), [a.cid])
    assert.deepEqual(await fresh.findOwnRootsBySnapshot(snapshotHash(b.record.memory)), [b.cid])
  }
  assert.deepEqual(objectReads(read).sort(), [a.cid, b.cid].sort())

  const c = buildRecord(sample({ createdAt: '2026-12-11T00:00:02.000Z', memory: { ...sample().memory, text: 'Third.' } }), sign)
  read.mock.resetCalls()
  await fresh.add({ ...c, origin: 'own' })
  assert.deepEqual(await fresh.findOwnRootsBySnapshot(snapshotHash(c.record.memory)), [c.cid])
  assert.deepEqual(await fresh.findOwnRootsBySnapshot(snapshotHash(a.record.memory)), [a.cid])
  assert.equal(objectReads(read).includes(a.cid), false)
  assert.equal(objectReads(read).includes(b.cid), false)
  assert.equal(objectReads(read).filter((id) => id === c.cid).length <= 1, true)
})

test('findOwnRootsBySnapshot lists every own publish record of one snapshot, before and after the first scan', async () => {
  const { snapshotHash } = require('../../server/services/federation/records/record-format')
  const dir = tmp()
  const store = createRecordStore({ dir })
  const a = buildRecord(sample(), sign)
  const b = buildRecord(sample({ createdAt: '2026-12-11T00:00:01.000Z', prev: a.cid }), sign)
  const c = buildRecord(sample({ createdAt: '2026-12-11T00:00:02.000Z', prev: b.cid }), sign)
  for (const r of [a, b]) await store.add({ ...r, origin: 'own' })
  const hash = snapshotHash(a.record.memory)
  assert.deepEqual(await store.findOwnRootsBySnapshot(hash), [a.cid, b.cid])
  await store.add({ ...c, origin: 'own' })
  assert.deepEqual(await store.findOwnRootsBySnapshot(hash), [a.cid, b.cid, c.cid])
  assert.deepEqual(await createRecordStore({ dir }).findOwnRootsBySnapshot(hash), [a.cid, b.cid, c.cid])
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

test('a failed log append removes the object file it wrote, and never one that was already there', async (t) => {
  const dir = tmp()
  const store = createRecordStore({ dir })
  const first = buildRecord(sample(), sign)
  const second = buildRecord(sample({ createdAt: '2026-12-11T00:00:01.000Z', memory: { ...sample().memory, text: 'Second.' } }), sign)
  const file = (cid) => path.join(dir, 'objects', `${cid}.json`)
  t.mock.method(fs.promises, 'appendFile', async () => { throw new Error('disk full') }, { times: 1 })
  await assert.rejects(store.add({ ...first, origin: 'own' }), /disk full/)
  assert.equal(fs.existsSync(file(first.cid)), false)
  assert.equal(await store.has(first.cid), false)

  // A file already on disk without a log line (copied in by hand) stays when the append fails
  fs.writeFileSync(file(second.cid), second.bytes)
  t.mock.method(fs.promises, 'appendFile', async () => { throw new Error('disk full') }, { times: 1 })
  await assert.rejects(store.add({ ...second, origin: 'own' }), /disk full/)
  assert.equal(fs.existsSync(file(second.cid)), true)
  assert.deepEqual(await store.add({ ...first, origin: 'own' }), { added: true })
  assert.deepEqual(await store.usage({ author }), { count: 1, bytes: first.bytes.length })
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

const peerRecord = (text, over = {}) => buildRecord(sample({ memory: { ...sample().memory, text }, ...over }), sign)
const codeOf = (fn) => fn().then(() => null, (err) => err.code)

test('drop removes a peer record, marks it dropped and a reload agrees', async () => {
  const dir = tmp()
  const store = createRecordStore({ dir })
  const rec = peerRecord('Mirrored.')
  await store.add({ ...rec, origin: peerOrigin('peer-1') })
  assert.equal(await store.wasDropped(rec.cid), false)
  assert.deepEqual(await store.drop(rec.cid), { dropped: true, bytes: rec.bytes.length })
  assert.equal(fs.existsSync(path.join(dir, 'objects', `${rec.cid}.json`)), false)
  assert.equal(await store.has(rec.cid), false)
  assert.equal(await store.wasDropped(rec.cid), true)
  assert.equal(await store.headOf(author), null)
  const line = readLog(dir).at(-1)
  assert.deepEqual(Object.keys(line).sort(), ['at', 'author', 'cid', 'event', 'kind', 'origin', 'root', 'target'])
  assert.equal(line.event, 'dropped')
  const again = createRecordStore({ dir })
  assert.equal(await again.has(rec.cid), false)
  assert.equal(await again.wasDropped(rec.cid), true)
  assert.deepEqual(await again.list(), [])
})

test('drop refuses own and cid-import records and leaves the file', async () => {
  const dir = tmp()
  const store = createRecordStore({ dir })
  const own = peerRecord('Mine.')
  const imported = peerRecord('Imported.', { createdAt: '2026-12-11T00:00:01.000Z' })
  await store.add({ ...own, origin: 'own' })
  await store.add({ ...imported, origin: ORIGIN.CID_IMPORT })
  assert.equal(await codeOf(() => store.drop(own.cid)), 'RECORD_NOT_DROPPABLE')
  assert.equal(await codeOf(() => store.drop(imported.cid)), 'RECORD_NOT_DROPPABLE')
  assert.equal(fs.existsSync(path.join(dir, 'objects', `${own.cid}.json`)), true)
  assert.equal(fs.existsSync(path.join(dir, 'objects', `${imported.cid}.json`)), true)
  assert.equal(await store.has(own.cid), true)
})

test('drop of a cid that is not held throws RECORD_NOT_HELD', async () => {
  const store = createRecordStore({ dir: tmp() })
  assert.equal(await codeOf(() => store.drop('bafkreinothing')), 'RECORD_NOT_HELD')
})

test('add after drop holds the record again and clears the mark, also after a reload', async () => {
  const dir = tmp()
  const store = createRecordStore({ dir })
  const rec = peerRecord('Back again.')
  await store.add({ ...rec, origin: peerOrigin('peer-1') })
  await store.drop(rec.cid)
  assert.deepEqual(await store.add({ ...rec, origin: peerOrigin('peer-1') }), { added: true })
  assert.equal(await store.has(rec.cid), true)
  assert.equal(await store.wasDropped(rec.cid), false)
  assert.equal((await store.get(rec.cid)).bytes.equals(rec.bytes), true)
  assert.equal(await store.headOf(author), rec.cid)
  const again = createRecordStore({ dir })
  assert.equal(await again.has(rec.cid), true)
  assert.equal(await again.wasDropped(rec.cid), false)
})

test('a dropped line written before its received line but with the later time still loads as dropped', async () => {
  const dir = tmp()
  const rec = peerRecord('Reordered.')
  const base = { cid: rec.cid, kind: 'publish', author, root: null, target: null, origin: 'peer:peer-1' }
  fs.mkdirSync(path.join(dir, 'objects'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'log.jsonl'), [
    JSON.stringify({ ...base, at: '2026-12-11T02:00:00.000Z', event: 'dropped' }),
    JSON.stringify({ ...base, at: '2026-12-11T01:00:00.000Z', event: 'received' })
  ].join('\n') + '\n')
  const store = createRecordStore({ dir })
  assert.equal(await store.has(rec.cid), false)
  assert.equal(await store.wasDropped(rec.cid), true)
})

test('usage sums object file sizes by origin prefix and falls after a drop', async () => {
  const dir = tmp()
  const store = createRecordStore({ dir })
  const a = peerRecord('One.')
  const b = peerRecord('Two, a little longer.', { createdAt: '2026-12-11T00:00:01.000Z' })
  const own = peerRecord('Mine.', { createdAt: '2026-12-11T00:00:02.000Z' })
  assert.deepEqual(await store.usage({ originPrefix: 'peer:' }), { count: 0, bytes: 0 })
  await store.add({ ...a, origin: peerOrigin('peer-1') })
  await store.add({ ...b, origin: peerOrigin('peer-2') })
  await store.add({ ...own, origin: 'own' })
  const again = createRecordStore({ dir })
  assert.deepEqual(await again.usage({ originPrefix: 'peer:' }), { count: 2, bytes: a.bytes.length + b.bytes.length })
  assert.deepEqual(await store.usage({ originPrefix: 'peer:' }), { count: 2, bytes: a.bytes.length + b.bytes.length })
  assert.deepEqual(await store.usage({ originPrefix: 'peer:peer-2' }), { count: 1, bytes: b.bytes.length })
  await store.drop(a.cid)
  assert.deepEqual(await store.usage({ originPrefix: 'peer:' }), { count: 1, bytes: b.bytes.length })
  assert.deepEqual((await store.list({ originPrefix: 'peer:' })).map((e) => e.cid), [b.cid])
  fs.unlinkSync(path.join(dir, 'objects', `${b.cid}.json`))
  assert.deepEqual(await createRecordStore({ dir }).usage({ originPrefix: 'peer:' }), { count: 1, bytes: 0 })
})

test('usageByAuthor gives each author\'s count and bytes of the matching records', async () => {
  const dir = tmp()
  const store = createRecordStore({ dir })
  const a = peerRecord('One.')
  const b = peerRecord('Two, a little longer.', { createdAt: '2026-12-11T00:00:01.000Z' })
  const own = peerRecord('Mine.', { createdAt: '2026-12-11T00:00:02.000Z' })
  assert.deepEqual(await store.usageByAuthor({ originPrefix: 'peer:' }), new Map())
  await store.add({ ...a, origin: peerOrigin('peer-1') })
  await store.add({ ...b, origin: peerOrigin('peer-2') })
  await store.add({ ...own, origin: 'own' })
  const { author } = JSON.parse(a.bytes.toString('utf8'))
  assert.deepEqual(await store.usageByAuthor({ originPrefix: 'peer:' }), new Map([[author, { count: 2, bytes: a.bytes.length + b.bytes.length }]]))
  assert.deepEqual(await store.usageByAuthor({ originPrefix: 'peer:' }), new Map([[author, await store.usage({ originPrefix: 'peer:', author })]]))
})

test('ownHeads returns the tail of each own author chain with its count', async () => {
  const dir = tmp()
  const store = createRecordStore({ dir })
  assert.deepEqual(await store.ownHeads(), [])
  const first = peerRecord('One.')
  const second = peerRecord('Two.', { createdAt: '2026-12-11T00:00:01.000Z', prev: first.cid })
  const third = peerRecord('Three.', { createdAt: '2026-12-11T00:00:02.000Z', prev: second.cid })
  for (const r of [first, second, third]) await store.add({ ...r, origin: 'own' })
  await store.add({ ...peerRecord('Foreign.', { createdAt: '2026-12-11T00:00:03.000Z' }), origin: peerOrigin('peer-1') })
  assert.deepEqual(await store.ownHeads(), [{ author, head: third.cid, count: 3 }])

  const other = nacl.sign.keyPair.fromSeed(Buffer.alloc(32, 9))
  const otherAuthor = bs58.encode(other.publicKey)
  const otherSign = (m) => bs58.encode(nacl.sign.detached(Buffer.from(m, 'utf-8'), other.secretKey))
  const theirs = buildRecord(sample({ author: otherAuthor }), otherSign)
  await store.add({ ...theirs, origin: 'own' })
  const heads = (await createRecordStore({ dir }).ownHeads()).sort((a, b) => a.count - b.count)
  assert.deepEqual(heads, [{ author: otherAuthor, head: theirs.cid, count: 1 }, { author, head: third.cid, count: 3 }])
})

test('usage follows an object file that went missing and was restored by add', async () => {
  const dir = tmp()
  const rec = peerRecord('Restored.')
  await createRecordStore({ dir }).add({ ...rec, origin: peerOrigin('peer-1') })
  fs.unlinkSync(path.join(dir, 'objects', `${rec.cid}.json`))
  const store = createRecordStore({ dir }) // a fresh store has no cached size, so usage caches the missing file as 0
  assert.deepEqual(await store.usage({ originPrefix: 'peer:' }), { count: 1, bytes: 0 })
  assert.deepEqual(await store.add({ ...rec, origin: peerOrigin('peer-1') }), { added: false, restored: true })
  assert.deepEqual(await store.usage({ originPrefix: 'peer:' }), { count: 1, bytes: rec.bytes.length })
})

test('a log line with no origin is not listed by origin prefix, and list and usage do not throw', async () => {
  const dir = tmp()
  const kept = peerRecord('Kept.')
  const bare = peerRecord('No origin.', { createdAt: '2026-12-11T00:00:01.000Z' })
  await createRecordStore({ dir }).add({ ...kept, origin: peerOrigin('peer-1') })
  fs.appendFileSync(path.join(dir, 'log.jsonl'), `${JSON.stringify({ at: '2026-12-11T03:00:00.000Z', event: 'received', cid: bare.cid, kind: 'publish', author, root: null, target: null })}\n`)
  const store = createRecordStore({ dir })
  assert.deepEqual((await store.list({ originPrefix: 'peer:' })).map((e) => e.cid), [kept.cid])
  assert.deepEqual(await store.usage({ originPrefix: 'peer:' }), { count: 1, bytes: kept.bytes.length })
  assert.equal((await store.list()).length, 2)
})

// ---- the end of an author's chain, the digest lookup and reload ----------------------------------------------

const chainOf = (...texts) => texts.reduce((made, text, i) => [...made, peerRecord(text, { createdAt: `2026-12-11T00:00:0${i}.000Z`, prev: made.at(-1)?.cid ?? null })], [])

test('headOf follows prev links: a record that arrived out of order does not move the head', async () => {
  const dir = tmp()
  const store = createRecordStore({ dir })
  const [first, second, third] = chainOf('One.', 'Two.', 'Three.')
  // The end of the chain arrives before the record in the middle
  await store.add({ ...first, origin: ORIGIN.CID_IMPORT })
  await store.add({ ...third, origin: ORIGIN.CID_IMPORT })
  await store.add({ ...second, origin: ORIGIN.CID_IMPORT })
  assert.equal(await store.headOf(author), third.cid)
  assert.equal(await createRecordStore({ dir }).headOf(author), third.cid, 'and after a reload')
})

test('headOf counts every origin, and with a gap in the chain takes the latest createdAt', async () => {
  const store = createRecordStore({ dir: tmp() })
  const [first, second, third] = chainOf('One.', 'Two.', 'Three.')
  await store.add({ ...third, origin: peerOrigin('peer-1') })
  await store.add({ ...first, origin: ORIGIN.OWN })
  // second is not held: first and third both end a chain; third is the later one
  assert.equal(await store.headOf(author), third.cid)
  assert.equal(second.record.prev, first.cid)
})

test('headOf skips an object it cannot read, and with none readable answers the latest arrival', async () => {
  const dir = tmp()
  const [first, second] = chainOf('One.', 'Two.')
  const writer = createRecordStore({ dir })
  await writer.add({ ...first, origin: ORIGIN.OWN })
  await writer.add({ ...second, origin: ORIGIN.OWN })
  fs.unlinkSync(path.join(dir, 'objects', `${second.cid}.json`))
  assert.equal(await createRecordStore({ dir }).headOf(author), first.cid)
  fs.unlinkSync(path.join(dir, 'objects', `${first.cid}.json`))
  assert.equal(await createRecordStore({ dir }).headOf(author), second.cid)
})

test('ownHeads takes the latest createdAt when two own records end a chain', async () => {
  const store = createRecordStore({ dir: tmp() })
  const later = peerRecord('Later.', { createdAt: '2026-12-11T00:00:05.000Z' })
  const earlier = peerRecord('Earlier.', { createdAt: '2026-12-11T00:00:01.000Z' })
  await store.add({ ...later, origin: ORIGIN.OWN })
  await store.add({ ...earlier, origin: ORIGIN.OWN })
  assert.deepEqual(await store.ownHeads(), [{ author, head: later.cid, count: 2 }])
})

test('entryByDigest finds a held record of any origin by its digest, and forgets a dropped one', async () => {
  const { cidDigest } = require('../../server/services/federation/records/record-format')
  const dir = tmp()
  const store = createRecordStore({ dir })
  const imported = peerRecord('Imported.')
  const mirrored = peerRecord('Mirrored.', { createdAt: '2026-12-11T00:00:01.000Z' })
  await store.add({ ...imported, origin: ORIGIN.CID_IMPORT })
  await store.add({ ...mirrored, origin: peerOrigin('peer-1') })
  assert.equal((await store.entryByDigest(cidDigest(imported.cid))).origin, ORIGIN.CID_IMPORT)
  assert.equal((await createRecordStore({ dir }).entryByDigest(cidDigest(mirrored.cid))).cid, mirrored.cid)
  assert.equal(await store.entryByDigest('00'.repeat(32)), null)
  await store.drop(mirrored.cid)
  assert.equal(await store.entryByDigest(cidDigest(mirrored.cid)), null)
})

test('reload reads the files again: records a restore put on disk are held, and the index is rebuilt', async () => {
  const dir = tmp()
  const elsewhere = tmp()
  const [first, second] = chainOf('One.', 'Two.')
  const store = createRecordStore({ dir })
  await store.add({ ...first, origin: ORIGIN.OWN })
  // Another copy of the store (a snapshot) gained a record this one does not have
  fs.cpSync(dir, elsewhere, { recursive: true })
  await createRecordStore({ dir: elsewhere }).add({ ...second, origin: ORIGIN.OWN })
  fs.copyFileSync(path.join(elsewhere, 'objects', `${second.cid}.json`), path.join(dir, 'objects', `${second.cid}.json`))
  fs.appendFileSync(path.join(dir, 'log.jsonl'), readLog(elsewhere).slice(1).map((l) => `${JSON.stringify(l)}\n`).join(''))

  assert.equal(await store.has(second.cid), false, 'the index is stale until reload')
  await store.reload()
  assert.equal(await store.has(second.cid), true)
  assert.equal(await store.isOwn(second.cid), true)
  assert.equal(await store.headOf(author), second.cid)
  assert.deepEqual(await store.ownHeads(), [{ author, head: second.cid, count: 2 }])
})

test('reload waits for an add in progress', async () => {
  const dir = tmp()
  const store = createRecordStore({ dir })
  const [first] = chainOf('One.')
  const adding = store.add({ ...first, origin: ORIGIN.OWN })
  await store.reload()
  await adding
  assert.equal(await store.has(first.cid), true)
  assert.equal(readLog(dir).length, 1)
})
