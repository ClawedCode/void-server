const test = require('node:test')
const assert = require('node:assert/strict')

const loadApi = () => import('../../client/src/utils/api.js')
const loadOwner = () => import('../../client/src/utils/owner.js')
const loadFetchAuth = () => import('../../client/src/utils/fetch-auth.js')
const loadPluginApi = () => import('../../client/src/utils/pluginApi.js')

const setup = (t, { stored, fetchImpl }) => {
  const store = new Map(stored ? [['void-owner-key', stored]] : [])
  const events = new EventTarget()
  const calls = []
  const saved = { fetch: globalThis.fetch, localStorage: globalThis.localStorage, window: globalThis.window, location: globalThis.location }
  globalThis.localStorage = {
    getItem: k => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: k => store.delete(k)
  }
  globalThis.window = events
  globalThis.location = new URL('http://localhost:4420/settings')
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
  // The interceptor asks for the loopback auto-unlock first; this stub hands out no key
  assert.deepEqual(calls.map(c => c.path), ['/api/owner/key', '/api/x'])
  assert.equal(new Headers(calls[1].opts.headers).has('Authorization'), false)
})

const authOf = call => new Headers(call.opts.headers).get('Authorization')

test('apiJson and plugin API requests carry the owner key', async (t) => {
  const { calls } = setup(t, { stored: 'abc123', fetchImpl: () => json(200, {}) })
  const { apiJson } = await loadApi()
  const { createPluginApi, pluginApiPath } = await loadPluginApi()
  const plugin = createPluginApi(pluginApiPath('/mud'), { notify () {} })
  await apiJson('/api/x', { method: 'POST', body: { a: 1 } })
  await plugin.json('/rooms')
  await plugin.fetch('/map.png')
  assert.deepEqual(calls.map(c => c.path), ['/api/x', '/api/mud/rooms', '/api/mud/map.png'])
  for (const call of calls) assert.equal(authOf(call), 'Bearer abc123', call.path)
})

// main.jsx installs the interceptor at startup; apiFetch must not add a second header or prompt.
for (const installed of [false, true]) {
  test(`a 401 opens the unlock prompt exactly once (interceptor ${installed ? 'already installed' : 'not yet installed'})`, async (t) => {
    const { events, calls } = setup(t, { stored: 'stale', fetchImpl: () => json(401, { error: 'Owner key required' }) })
    if (installed) (await loadFetchAuth()).installFetchAuth()
    const { apiFetch, apiJson } = await loadApi()
    let fired = 0
    events.addEventListener('void:owner-required', () => { fired++ })

    const res = await apiFetch('/api/x')
    assert.equal(res.status, 401)
    assert.equal(fired, 1)

    await assert.rejects(() => apiJson('/api/x'), { status: 401 })
    assert.equal(fired, 2)
    assert.equal(calls.length, 2)
    assert.equal(authOf(calls[0]), 'Bearer stale')
  })
}

test('a 401 from a sign-in route does not open the unlock prompt', async (t) => {
  const { events } = setup(t, { fetchImpl: () => json(401, { error: 'Wrong password' }) })
  const { apiFetch, apiJson } = await loadApi()
  let fired = 0
  events.addEventListener('void:owner-required', () => { fired++ })
  await apiFetch('/api/owner/status')
  await assert.rejects(() => apiJson('/api/owner/login', { method: 'POST', body: { password: 'x' } }), { status: 401 })
  assert.equal(fired, 0)
})

test('apiJson throws server error message', async (t) => {
  setup(t, { fetchImpl: () => json(409, { success: false, error: 'Game is busy' }) })
  const { apiJson } = await loadApi()
  await assert.rejects(() => apiJson('/api/x'), { message: 'Game is busy' })
})

test('apiJson attaches the status and body to the thrown error', async (t) => {
  setup(t, { fetchImpl: () => json(409, { success: false, error: 'Not ready', code: 'PRESET_NOT_READY' }) })
  const { apiJson } = await loadApi()
  await assert.rejects(() => apiJson('/api/x'), err => {
    assert.equal(err.status, 409)
    assert.equal(err.data.code, 'PRESET_NOT_READY')
    return true
  })
})

test('apiJson treats a 200 success:false body as a failure only with requireSuccess', async (t) => {
  const { calls } = setup(t, { stored: 'abc123', fetchImpl: () => json(200, { success: false, error: 'Node offline' }) })
  const { apiJson } = await loadApi()
  assert.deepEqual(await apiJson('/api/x'), { success: false, error: 'Node offline' })
  await assert.rejects(() => apiJson('/api/x', { requireSuccess: true }), { message: 'Node offline', status: 200 })
  assert.equal('requireSuccess' in calls[1].opts, false)
})

test('apiJson with requireSuccess falls back to the body message, then a generic one', async (t) => {
  let body = { success: false, message: 'Connection refused' }
  setup(t, { fetchImpl: () => json(200, body) })
  const { apiJson } = await loadApi()
  await assert.rejects(() => apiJson('/api/x', { requireSuccess: true }), { message: 'Connection refused' })
  body = { success: false }
  await assert.rejects(() => apiJson('/api/x', { requireSuccess: true }), { message: 'Request failed' })
})

test('apiJson stringifies object bodies and returns parsed JSON', async (t) => {
  const { calls } = setup(t, { stored: 'abc123', fetchImpl: () => json(200, { ok: 1 }) })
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

test('verifyOwnerKey stores a valid key and clears only on an explicit rejection', async (t) => {
  let reply = json(200, { valid: true })
  const { store, calls } = setup(t, { stored: 'old', fetchImpl: () => reply })
  const { verifyOwnerKey } = await loadOwner()

  assert.deepEqual(await verifyOwnerKey('new'), { result: 'unlocked' })
  assert.equal(store.get('void-owner-key'), 'new')
  assert.deepEqual(JSON.parse(calls[0].opts.body), { key: 'new' })

  for (const [res, expected] of [
    [json(500, { error: 'boom' }), { result: 'error', status: 500 }],
    [json(403, { error: 'forbidden' }), { result: 'error', status: 403 }],
    [json(429, { error: 'slow down' }), { result: 'rate-limited', status: 429 }],
    [new Response('not json', { status: 200 }), { result: 'error', status: 200 }]
  ]) {
    reply = res
    assert.deepEqual(await verifyOwnerKey('typo'), expected)
    assert.equal(store.get('void-owner-key'), 'new', JSON.stringify(expected))
  }

  reply = json(200, { valid: false })
  assert.deepEqual(await verifyOwnerKey('typo'), { result: 'invalid' })
  assert.equal(store.has('void-owner-key'), false)

  store.set('void-owner-key', 'new')
  reply = json(401, { error: 'Owner key required' })
  assert.deepEqual(await verifyOwnerKey('typo'), { result: 'invalid' })
  assert.equal(store.has('void-owner-key'), false)
})

test('verifyOwnerKey reports an unreachable server and keeps the key', async (t) => {
  const { store } = setup(t, { stored: 'kept', fetchImpl: () => Promise.reject(new Error('offline')) })
  const { verifyOwnerKey } = await loadOwner()
  assert.deepEqual(await verifyOwnerKey('x'), { result: 'unreachable' })
  assert.equal(store.get('void-owner-key'), 'kept')
})
