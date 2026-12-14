const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')
const { readJson, readJsonSync, writeJsonAtomic, writeJsonAtomicSync, writeFileAtomic, updateJson } = require('../../server/lib/atomic-json')
const { tmpDir } = require('./helpers/tmp-dir')

const tmp = () => tmpDir('atomic-json-')
const leftovers = (dir) => fs.readdirSync(dir).filter(f => f.endsWith('.tmp'))

test('writeJsonAtomic writes pretty JSON with a trailing newline, creating directories', async () => {
  const dir = tmp()
  const file = path.join(dir, 'nested', 'a.json')
  await writeJsonAtomic(file, { a: 1 })
  assert.equal(fs.readFileSync(file, 'utf8'), '{\n  "a": 1\n}\n')
  assert.deepEqual(leftovers(path.dirname(file)), [])
})

test('the mode option applies to new and replaced files', async () => {
  const dir = tmp()
  const file = path.join(dir, 'secret.json')
  fs.writeFileSync(file, '{}', { mode: 0o644 })
  await writeJsonAtomic(file, { s: 1 }, { mode: 0o600 })
  assert.equal(fs.statSync(file).mode & 0o777, 0o600)
  writeJsonAtomicSync(path.join(dir, 'sync.json'), { s: 2 }, { mode: 0o600 })
  assert.equal(fs.statSync(path.join(dir, 'sync.json')).mode & 0o777, 0o600)
})

test('readJson returns the fallback only for a missing file', async () => {
  const dir = tmp()
  assert.deepEqual(await readJson(path.join(dir, 'missing.json'), { d: true }), { d: true })
  assert.deepEqual(readJsonSync(path.join(dir, 'missing.json'), []), [])
  fs.writeFileSync(path.join(dir, 'bad.json'), '{not json')
  await assert.rejects(readJson(path.join(dir, 'bad.json'), {}), SyntaxError)
  assert.throws(() => readJsonSync(path.join(dir, 'bad.json'), {}), SyntaxError)
  await assert.rejects(readJson(path.join(dir, 'missing.json')), { code: 'ENOENT' })
})

test('concurrent writes to one file never interleave and the last write wins', async () => {
  const dir = tmp()
  const file = path.join(dir, 'race.json')
  await Promise.all(Array.from({ length: 25 }, (_, i) => writeJsonAtomic(file, { i, pad: 'x'.repeat(5000) })))
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).i, 24)
  assert.deepEqual(leftovers(dir), [])
})

test('updateJson serializes read-modify-write so no increment is lost', async () => {
  const dir = tmp()
  const file = path.join(dir, 'counter.json')
  await Promise.all(Array.from({ length: 30 }, () => updateJson(file, { n: 0 }, (cur) => ({ n: cur.n + 1 }))))
  assert.equal(readJsonSync(file).n, 30)
})

test('a failed write leaves the previous file intact', async () => {
  const dir = tmp()
  const file = path.join(dir, 'keep.json')
  await writeJsonAtomic(file, { ok: true })
  const circular = {}
  circular.self = circular
  await assert.rejects(writeJsonAtomic(file, circular), TypeError)
  assert.deepEqual(readJsonSync(file), { ok: true })
  assert.deepEqual(leftovers(dir), [])
})

test('writeFileAtomic writes bytes unchanged through a temp file, creating directories', async () => {
  const dir = tmp()
  const file = path.join(dir, 'nested', 'blob.bin')
  const bytes = Buffer.from([0, 1, 2, 255, 254])
  await writeFileAtomic(file, bytes)
  assert.ok(fs.readFileSync(file).equals(bytes))
  await writeFileAtomic(file, Buffer.from('second'))
  assert.equal(fs.readFileSync(file, 'utf8'), 'second')
  assert.deepEqual(leftovers(path.join(dir, 'nested')), [])
})

test('a write that fails at the rename removes its temp file', async () => {
  const dir = tmp()
  // A non-empty directory where the file should go: the temp file is written, the rename fails
  const target = path.join(dir, 'taken')
  fs.mkdirSync(path.join(target, 'inside'), { recursive: true })
  await assert.rejects(writeFileAtomic(target, Buffer.from('bytes')))
  await assert.rejects(writeJsonAtomic(target, { a: 1 }))
  assert.deepEqual(leftovers(dir), [])
})
