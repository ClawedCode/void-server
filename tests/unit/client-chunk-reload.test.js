// client/src/lib/chunkReload.js: the retry / stale-build / reload-once logic behind lazyWithReload.
const test = require('node:test')
const assert = require('node:assert/strict')

const load = () => import('../../client/src/lib/chunkReload.js')

const memoryStorage = () => {
  const map = new Map()
  return {
    getItem: k => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: k => map.delete(k),
    map
  }
}

const chunkError = () => new TypeError('Failed to fetch dynamically imported module: http://x/assets/Page-abc.js')

// importFn that fails `failures` times with `error`, then resolves to a module
const flaky = (failures, error = chunkError()) => {
  let calls = 0
  const fn = () => {
    calls++
    return calls <= failures ? Promise.reject(error) : Promise.resolve({ default: 'Page' })
  }
  fn.calls = () => calls
  return fn
}

const deps = (overrides = {}) => {
  let reloads = 0
  return {
    storage: memoryStorage(),
    reload: () => { reloads++ },
    reloads: () => reloads,
    isBuildChanged: async () => true,
    sleep: async () => {},
    ...overrides
  }
}

const never = Symbol('pending')
const settleSoon = p => Promise.race([p, new Promise(resolve => setTimeout(() => resolve(never), 20))])

test('isChunkLoadError recognises module fetch failures from each browser engine', async () => {
  const { isChunkLoadError } = await load()
  for (const message of [
    'Failed to fetch dynamically imported module: /assets/a.js',
    'error loading dynamically imported module: /assets/a.js',
    'Importing a module script failed.',
    'Unable to preload CSS for /assets/a.css',
    "Expected a JavaScript-or-Wasm module script but the server responded with a MIME type of \"text/html\"",
    "'text/html' is not a valid JavaScript MIME type."
  ]) assert.equal(isChunkLoadError(new TypeError(message)), true, message)
  assert.equal(isChunkLoadError(Object.assign(new Error('x'), { name: 'ChunkLoadError' })), true)
  assert.equal(isChunkLoadError(new ReferenceError('foo is not defined')), false)
  assert.equal(isChunkLoadError(null), false)
})

test('a successful import loads once and clears the reload guard', async () => {
  const { loadWithReload, RELOAD_GUARD_KEY } = await load()
  const d = deps()
  d.storage.setItem(RELOAD_GUARD_KEY, '1')
  const importFn = flaky(0)
  assert.deepEqual(await loadWithReload(importFn, d), { default: 'Page' })
  assert.equal(importFn.calls(), 1)
  assert.equal(d.storage.getItem(RELOAD_GUARD_KEY), null)
  assert.equal(d.reloads(), 0)
})

test('a failed import is retried once before anything else happens', async () => {
  const { loadWithReload } = await load()
  const d = deps()
  const importFn = flaky(1)
  assert.deepEqual(await loadWithReload(importFn, d), { default: 'Page' })
  assert.equal(importFn.calls(), 2)
  assert.equal(d.reloads(), 0)
})

test('a stale chunk after a new build reloads the page once and stays pending', async () => {
  const { loadWithReload, RELOAD_GUARD_KEY } = await load()
  const d = deps()
  const importFn = flaky(Infinity)
  const result = await settleSoon(loadWithReload(importFn, d))
  assert.equal(result, never, 'keeps the Suspense fallback up while the page reloads')
  assert.equal(importFn.calls(), 2)
  assert.equal(d.reloads(), 1)
  assert.ok(d.storage.getItem(RELOAD_GUARD_KEY), 'guard written before reloading')
})

test('the reload guard stops a second reload in the same session: the error surfaces instead', async () => {
  const { loadWithReload } = await load()
  const d = deps()
  await settleSoon(loadWithReload(flaky(Infinity), d))
  assert.equal(d.reloads(), 1)
  // After the reload the chunk is still broken: no reload loop, the error reaches the boundary
  await assert.rejects(loadWithReload(flaky(Infinity), d), /dynamically imported module/)
  assert.equal(d.reloads(), 1)
})

test('a chunk error without a new build (same build, server down, offline) does not reload', async () => {
  const { loadWithReload } = await load()
  const d = deps({ isBuildChanged: async () => false })
  await assert.rejects(loadWithReload(flaky(Infinity), d), /dynamically imported module/)
  assert.equal(d.reloads(), 0)
})

test('an ordinary error in the module never reloads and skips the build check', async () => {
  const { loadWithReload } = await load()
  let checked = false
  const d = deps({ isBuildChanged: async () => { checked = true; return true } })
  await assert.rejects(loadWithReload(flaky(Infinity, new ReferenceError('boom')), d), /boom/)
  assert.equal(d.reloads(), 0)
  assert.equal(checked, false)
})

test('unavailable storage means no automatic reload (it could not be guarded)', async () => {
  const { loadWithReload } = await load()
  const throwing = { getItem () { throw new Error('denied') }, setItem () { throw new Error('denied') }, removeItem () { throw new Error('denied') } }
  const d = deps({ storage: throwing })
  await assert.rejects(loadWithReload(flaky(Infinity), d), /dynamically imported module/)
  assert.equal(d.reloads(), 0)
  assert.deepEqual(await loadWithReload(flaky(0), d), { default: 'Page' }, 'success still works')
})

test('buildChanged compares the served entry scripts with the running document', async () => {
  const { buildChanged, entryScripts } = await load()
  const html = src => `<!doctype html><head><script type="module" crossorigin src="${src}"></script></head>`
  assert.deepEqual(entryScripts(html('/assets/index-new.js')), ['/assets/index-new.js'])
  const doc = { querySelectorAll: () => [{ getAttribute: () => '/assets/index-old.js' }] }
  const serving = body => async () => ({ ok: true, text: async () => body })
  assert.equal(await buildChanged({ fetchImpl: serving(html('/assets/index-new.js')), doc }), true)
  assert.equal(await buildChanged({ fetchImpl: serving(html('/assets/index-old.js')), doc }), false)
  assert.equal(await buildChanged({ fetchImpl: async () => { throw new TypeError('offline') }, doc }), false)
  assert.equal(await buildChanged({ fetchImpl: async () => ({ ok: false }), doc }), false)
  assert.equal(await buildChanged({ fetchImpl: serving('<html>no scripts</html>'), doc }), false)
})
