const test = require('node:test')
const assert = require('node:assert/strict')

const loadApi = () => import('../../client/src/utils/api.js')
const loadOwner = () => import('../../client/src/utils/owner.js')

const setup = (t, { stored, fetchImpl }) => {
  const store = new Map(stored ? [['void-owner-key', stored]] : [])
  const events = new EventTarget()
  const calls = []
  const saved = { fetch: globalThis.fetch, localStorage: globalThis.localStorage, window: globalThis.window }
  globalThis.localStorage = {
    getItem: k => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: k => store.delete(k)
  }
  globalThis.window = events
  globalThis.fetch = async (path, opts) => { calls.push({ path, opts }); return fetchImpl(path, opts) }
  t.after(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete globalThis[k]
      else globalThis[k] = v
    }
  })
  return { calls, events, store }
}

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

test('apiFetch adds bearer header when key stored', async (t) => {
  const { calls } = setup(t, { stored: 'abc123', fetchImpl: () => json(200, {}) })
  const { apiFetch } = await loadApi()
  await apiFetch('/api/x', { method: 'POST', headers: { 'X-Test': '1' } })
  const headers = new Headers(calls[0].opts.headers)
  assert.equal(headers.get('Authorization'), 'Bearer abc123')
  assert.equal(headers.get('X-Test'), '1')
})

test('apiFetch sends no Authorization header without a key', async (t) => {
  const { calls } = setup(t, { fetchImpl: () => json(200, {}) })
  const { apiFetch } = await loadApi()
  await apiFetch('/api/x')
  assert.equal(new Headers(calls[0].opts.headers).has('Authorization'), false)
})

test('apiFetch emits void:owner-required on 401', async (t) => {
  const { events } = setup(t, { stored: 'stale', fetchImpl: () => json(401, { error: 'Owner key required' }) })
  const { apiFetch } = await loadApi()
  let fired = 0
  events.addEventListener('void:owner-required', () => { fired++ })
  const res = await apiFetch('/api/x')
  assert.equal(res.status, 401)
  assert.equal(fired, 1)
})

test('apiJson throws server error message', async (t) => {
  setup(t, { fetchImpl: () => json(409, { success: false, error: 'Game is busy' }) })
  const { apiJson } = await loadApi()
  await assert.rejects(() => apiJson('/api/x'), { message: 'Game is busy' })
})

test('apiJson stringifies object bodies and returns parsed JSON', async (t) => {
  const { calls } = setup(t, { fetchImpl: () => json(200, { ok: 1 }) })
  const { apiJson } = await loadApi()
  const out = await apiJson('/api/x', { method: 'POST', body: { a: 1 } })
  assert.deepEqual(out, { ok: 1 })
  assert.equal(calls[0].opts.body, '{"a":1}')
  assert.equal(new Headers(calls[0].opts.headers).get('Content-Type'), 'application/json')
})

test('ensureOwnerKey stores key; clearOwnerKey emits owner-changed', async (t) => {
  const { events, store } = setup(t, { fetchImpl: () => json(200, { key: 'k1' }) })
  const { ensureOwnerKey, getOwnerKey, clearOwnerKey } = await loadOwner()
  let changed = 0
  events.addEventListener('void:owner-changed', () => { changed++ })
  assert.equal(await ensureOwnerKey(), true)
  assert.equal(getOwnerKey(), 'k1')
  assert.equal(store.get('void-owner-key'), 'k1')
  clearOwnerKey()
  assert.equal(getOwnerKey(), null)
  assert.equal(changed, 2)
})

test('ensureOwnerKey returns false when endpoint is forbidden', async (t) => {
  setup(t, { fetchImpl: () => json(403, { error: 'no' }) })
  const { ensureOwnerKey } = await loadOwner()
  assert.equal(await ensureOwnerKey(), false)
})
