const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { HttpError, assertSafeId, readJson, writeJsonAtomic, writeFileAtomic, withLock, isLocked, updateJson } = require('../server/lib/json-store')
const core = require('./support/core-lib')

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'mud-json-store-'))

test('writeJsonAtomic survives concurrent writes', async () => {
  const file = path.join(tmpDir(), 'data.json')
  const writes = Array.from({ length: 25 }, (_, n) => writeJsonAtomic(file, { n, pad: 'x'.repeat(5000) }))
  await Promise.all(writes)
  const data = await readJson(file)
  assert.equal(data.n, 24)
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['data.json'])
})

test('readJson returns the fallback only when the file is missing', async () => {
  const dir = tmpDir()
  assert.deepEqual(await readJson(path.join(dir, 'nope.json'), { a: 1 }), { a: 1 })
  fs.writeFileSync(path.join(dir, 'bad.json'), '{')
  await assert.rejects(readJson(path.join(dir, 'bad.json'), {}), SyntaxError)
})

test('updateJson serializes read-modify-write', async () => {
  const file = path.join(tmpDir(), 'counter.json')
  await Promise.all(Array.from({ length: 20 }, () =>
    updateJson(file, { count: 0 }, (data) => [{ count: data.count + 1 }, null])))
  assert.equal((await readJson(file)).count, 20)
})

test('updateJson writes the next data and resolves with the result', async () => {
  const file = path.join(tmpDir(), 'list.json')
  assert.equal(await updateJson(file, [], (list) => [[...list, 'a'], list.length + 1]), 1)
  assert.equal(fs.readFileSync(file, 'utf8'), '[\n  "a"\n]\n')
})

test('updateJson shares the core update lock for the same file', async () => {
  const file = path.join(tmpDir(), 'shared.json')
  const order = []
  const held = core.withLock(`update:${path.resolve(file)}`, async () => { await new Promise(r => setTimeout(r, 20)); order.push('held') })
  const updated = updateJson(file, {}, () => { order.push('update'); return [{}, null] })
  await Promise.all([held, updated])
  assert.deepEqual(order, ['held', 'update'])
})

test('writeFileAtomic writes bytes', async () => {
  const file = path.join(tmpDir(), 'card.png')
  await writeFileAtomic(file, Buffer.from([1, 2, 3]))
  assert.deepEqual(fs.readFileSync(file), Buffer.from([1, 2, 3]))
})

test('HttpError and assertSafeId are the core ones', () => {
  const err = new HttpError(404, 'gone')
  assert.ok(err instanceof core.HttpError)
  assert.equal(err.status, 404)
  assert.throws(() => assertSafeId('../x', 'game id'), { status: 400, message: 'Invalid game id' })
})

test('withLock queues callers in order', async () => {
  const order = []
  const slow = withLock('k', async () => { await new Promise(r => setTimeout(r, 20)); order.push('a') })
  const fast = withLock('k', async () => { order.push('b') })
  await Promise.all([slow, fast])
  assert.deepEqual(order, ['a', 'b'])
})

test('withLock exclusive rejects a concurrent second caller with 409', async () => {
  const first = withLock('game-1', () => new Promise(r => setTimeout(r, 30)), { exclusive: true })
  await assert.rejects(withLock('game-1', () => {}, { exclusive: true }), { status: 409, message: 'Game is busy' })
  assert.equal(isLocked('game-1'), true)
  await first
  assert.equal(isLocked('game-1'), false)
  await withLock('game-1', () => {}, { exclusive: true })
})

test('a failed holder does not wedge the lock', async () => {
  await assert.rejects(withLock('k2', () => { throw new Error('boom') }), /boom/)
  assert.equal(await withLock('k2', () => 'ok'), 'ok')
})
