const test = require('node:test')
const assert = require('node:assert/strict')
const { createTtlCache } = require('../../server/lib/ttl-cache')

const clock = (start = 1000) => {
  let t = start
  return { now: () => t, advance: (ms) => { t += ms } }
}

const deferred = () => {
  let resolve
  const promise = new Promise((res) => { resolve = res })
  return { promise, resolve }
}

// A loader that counts its calls and returns `${key}:${call number}`.
const counter = () => {
  let n = 0
  return (key) => async () => `${key}:${++n}`
}

test('a value is served until its ttl passes', async () => {
  const c = clock()
  const cache = createTtlCache({ now: c.now })
  const load = counter()
  assert.equal(await cache.getOrSet('a', 100, load('a')), 'a:1')
  c.advance(99)
  assert.equal(await cache.getOrSet('a', 100, load('a')), 'a:1')
  c.advance(1)
  assert.equal(await cache.getOrSet('a', 100, load('a')), 'a:2')
})

test('a ttl of zero or less stores nothing', async () => {
  const cache = createTtlCache()
  const load = counter()
  await cache.getOrSet('a', 0, load('a'))
  assert.equal(await cache.getOrSet('a', -1, load('a')), 'a:2')
})

test('maxSize drops the oldest entries', async () => {
  const cache = createTtlCache({ maxSize: 2 })
  const load = counter()
  for (const key of ['a', 'b', 'c']) await cache.getOrSet(key, 1000, load(key))
  assert.equal(await cache.getOrSet('b', 1000, load('b')), 'b:2')
  assert.equal(await cache.getOrSet('c', 1000, load('c')), 'c:3')
  assert.equal(await cache.getOrSet('a', 1000, load('a')), 'a:4') // 'a' was dropped, and reloading it drops 'b'
  assert.equal(await cache.getOrSet('c', 1000, load('c')), 'c:3')
  assert.equal(await cache.getOrSet('b', 1000, load('b')), 'b:5')
})

test('delete and clear remove entries', async () => {
  const cache = createTtlCache()
  const load = counter()
  await cache.getOrSet('a', 1000, load('a'))
  await cache.getOrSet('b', 1000, load('b'))
  cache.delete('a')
  assert.equal(await cache.getOrSet('a', 1000, load('a')), 'a:3')
  assert.equal(await cache.getOrSet('b', 1000, load('b')), 'b:2')
  cache.clear()
  assert.equal(await cache.getOrSet('b', 1000, load('b')), 'b:4')
})

test('getOrSet loads once, then serves the cached value until it expires', async () => {
  const c = clock()
  const cache = createTtlCache({ now: c.now })
  let loads = 0
  const load = async () => ++loads
  assert.equal(await cache.getOrSet('k', 100, load), 1)
  assert.equal(await cache.getOrSet('k', 100, load), 1)
  c.advance(100)
  assert.equal(await cache.getOrSet('k', 100, load), 2)
})

test('getOrSet shares one load between concurrent callers', async () => {
  const cache = createTtlCache()
  const gate = deferred()
  let loads = 0
  const load = async () => { loads++; await gate.promise; return 'v' }
  const a = cache.getOrSet('k', 100, load)
  const b = cache.getOrSet('k', 100, load)
  gate.resolve()
  assert.deepEqual(await Promise.all([a, b]), ['v', 'v'])
  assert.equal(loads, 1)
})

test('a failed load is not cached', async () => {
  const cache = createTtlCache()
  let n = 0
  const load = async () => { n++; if (n === 1) throw new Error('offline'); return 'ok' }
  await assert.rejects(cache.getOrSet('k', 100, load), /offline/)
  assert.equal(await cache.getOrSet('k', 100, load), 'ok')
})

test('a ttl function decides per value how long to keep it (0: not at all)', async () => {
  const cache = createTtlCache()
  const ttl = (value) => (value === null ? 0 : 100)
  let n = 0
  const load = async () => (++n === 1 ? null : 'found')
  assert.equal(await cache.getOrSet('k', ttl, load), null)
  assert.equal(await cache.getOrSet('k', ttl, load), 'found')
  assert.equal(await cache.getOrSet('k', ttl, load), 'found')
  assert.equal(n, 2)
})

test('a load still running when its key is deleted does not store its result', async () => {
  const cache = createTtlCache()
  const gate = deferred()
  const stale = cache.getOrSet('k', 100, async () => { await gate.promise; return 'stale' })
  cache.delete('k')
  const fresh = cache.getOrSet('k', 100, async () => 'fresh')
  gate.resolve()
  assert.equal(await stale, 'stale')
  assert.equal(await fresh, 'fresh')
  assert.equal(await cache.getOrSet('k', 100, async () => 'reloaded'), 'fresh')
})
