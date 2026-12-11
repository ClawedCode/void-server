// client/src/utils/storage.js: Web Storage behind one guard. Values are JSON under a `void:` prefix
// with a version; anything unreadable, unwritable or from another version falls back.
const test = require('node:test')
const assert = require('node:assert/strict')

const load = () => import('../../client/src/utils/storage.js')

const memoryStorage = (data = {}) => ({
  data,
  getItem: k => (Object.hasOwn(data, k) ? data[k] : null),
  setItem: (k, v) => { data[k] = String(v) },
  removeItem: k => { delete data[k] }
})

const throwingStorage = (error = new Error('SecurityError')) => ({
  getItem: () => { throw error },
  setItem: () => { throw error },
  removeItem: () => { throw error }
})

test('values round-trip as namespaced, versioned JSON', async () => {
  const { createStorage, STORAGE_PREFIX } = await load()
  const area = memoryStorage()
  const store = createStorage(() => area)
  assert.equal(STORAGE_PREFIX, 'void:')
  assert.equal(store.set('ui:tab', { id: 'audit', n: 2 }), true)
  assert.deepEqual(JSON.parse(area.data['void:ui:tab']), { v: 1, value: { id: 'audit', n: 2 } })
  assert.deepEqual(store.get('ui:tab', null), { id: 'audit', n: 2 })
  assert.equal(store.remove('ui:tab'), true)
  assert.equal(store.get('ui:tab', 'fallback'), 'fallback')
})

test('missing, malformed and other-version values return the fallback', async () => {
  const { createStorage } = await load()
  const area = memoryStorage({
    'void:bad': '{oops',
    'void:bare': '"just a string"',
    'void:old': JSON.stringify({ v: 1, value: 'old shape' })
  })
  const store = createStorage(() => area)
  assert.equal(store.get('none', 7), 7)
  assert.equal(store.get('bad', 7), 7)
  assert.equal(store.get('bare', 7), 7, 'a value without the envelope is not trusted')
  assert.equal(store.get('old', 'new default', { version: 2 }), 'new default')
  store.set('old', 'new shape', { version: 2 })
  assert.equal(store.get('old', null, { version: 2 }), 'new shape')
})

test('storage that throws (blocked, private mode, quota) gives fallbacks and false, never an exception', async () => {
  const { createStorage } = await load()
  const quota = Object.assign(new Error('quota'), { name: 'QuotaExceededError' })
  for (const area of [throwingStorage(), throwingStorage(quota)]) {
    const store = createStorage(() => area)
    assert.equal(store.get('k', 'fb'), 'fb')
    assert.equal(store.set('k', 1), false)
    assert.equal(store.remove('k'), false)
    assert.equal(store.raw.get('k'), null)
    assert.equal(store.raw.set('k', 'v'), false)
  }
  // Reading window.localStorage itself can throw (site data blocked)
  const blocked = createStorage(() => { throw new Error('SecurityError') })
  assert.equal(blocked.get('k', 'fb'), 'fb')
  assert.equal(blocked.set('k', 1), false)
  // No storage at all (Node, old embeds)
  const none = createStorage(() => undefined)
  assert.equal(none.get('k', 'fb'), 'fb')
  assert.equal(none.set('k', 1), false)
})

test('values that cannot be serialized are not stored', async () => {
  const { createStorage } = await load()
  const area = memoryStorage()
  const store = createStorage(() => area)
  const cyclic = {}
  cyclic.self = cyclic
  assert.equal(store.set('c', cyclic), false)
  assert.deepEqual(area.data, {})
})

test('raw access reads and writes un-prefixed strings for keys that predate the wrapper', async () => {
  const { createStorage } = await load()
  const area = memoryStorage({ sidebarOpen: 'false' })
  const store = createStorage(() => area)
  assert.equal(store.raw.get('sidebarOpen'), 'false')
  assert.equal(store.raw.set('sidebarOpen', 'true'), true)
  assert.equal(area.data.sidebarOpen, 'true')
  assert.equal(store.raw.remove('sidebarOpen'), true)
  assert.equal(store.raw.get('sidebarOpen'), null)
})

test('the default stores read the global areas lazily, at each call', async (t) => {
  const { local, session } = await load()
  // Node may define its own Web Storage globals; swap in ours and put them back afterwards
  const saved = ['localStorage', 'sessionStorage'].map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)])
  t.after(() => {
    for (const [name, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor)
      else delete globalThis[name]
    }
  })
  const define = (name, value) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
  define('localStorage', undefined)
  define('sessionStorage', undefined)
  assert.equal(local.get('anything', 'fb'), 'fb')
  assert.equal(session.set('anything', 1), false)
  define('sessionStorage', memoryStorage())
  assert.equal(session.set('x', 1), true)
  assert.equal(session.get('x', null), 1)
  assert.equal(local.get('x', null), null, 'the two areas are separate')
})

test('parseJson returns the fallback for anything unparseable', async () => {
  const { parseJson } = await load()
  assert.deepEqual(parseJson('[1]', null), [1])
  assert.equal(parseJson('{oops', 'fb'), 'fb')
  assert.equal(parseJson(null, 'fb'), 'fb')
})
