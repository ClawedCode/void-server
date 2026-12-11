const test = require('node:test')
const assert = require('node:assert/strict')
const { coalesce } = require('../../server/lib/coalesce')

const deferred = () => {
  let resolve, reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

test('concurrent calls with the same key share one run', async () => {
  const gate = deferred()
  let runs = 0
  const load = coalesce(id => id, async (id) => { runs++; await gate.promise; return `value:${id}` })
  const a = load('x')
  const b = load('x')
  assert.equal(a, b)
  gate.resolve()
  assert.deepEqual(await Promise.all([a, b]), ['value:x', 'value:x'])
  assert.equal(runs, 1)
})

test('different keys run separately', async () => {
  let runs = 0
  const load = coalesce(id => id, async (id) => { runs++; return id })
  assert.deepEqual(await Promise.all([load('a'), load('b'), load('a')]), ['a', 'b', 'a'])
  assert.equal(runs, 2)
})

test('the key is cleared once the run settles, so the next call runs again', async () => {
  let runs = 0
  const load = coalesce(() => 'k', async () => ++runs)
  assert.equal(await load(), 1)
  assert.equal(await load(), 2)
})

test('a rejection reaches every waiting caller and is not kept', async () => {
  const gate = deferred()
  let runs = 0
  const load = coalesce(() => 'k', async () => { runs++; await gate.promise; if (runs === 1) throw new Error('down'); return 'up' })
  const a = load()
  const b = load()
  gate.resolve()
  await assert.rejects(a, /down/)
  await assert.rejects(b, /down/)
  assert.equal(await load(), 'up')
})

test('a synchronous throw becomes a rejection', async () => {
  const load = coalesce(() => 'k', () => { throw new Error('sync') })
  await assert.rejects(load(), /sync/)
})

test('arguments are passed to the function', async () => {
  const load = coalesce((a) => a, (a, b) => Promise.resolve(a + b))
  assert.equal(await load(2, 3), 5)
})
