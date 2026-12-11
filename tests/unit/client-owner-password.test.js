const test = require('node:test')
const assert = require('node:assert/strict')

const loadOwner = () => import('../../client/src/utils/owner.js')

const setup = (t, { stored, fetchImpl }) => {
  const store = new Map(stored ? [['void-owner-key', stored]] : [])
  const calls = []
  const events = []
  const saved = { fetch: globalThis.fetch, localStorage: globalThis.localStorage, window: globalThis.window }
  globalThis.localStorage = {
    getItem: k => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: k => store.delete(k)
  }
  const target = new EventTarget()
  target.addEventListener('void:owner-changed', () => events.push('owner-changed'))
  globalThis.window = target
  globalThis.fetch = async (path, opts) => { calls.push({ path, opts }); return fetchImpl(path, opts) }
  t.after(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete globalThis[k]
      else globalThis[k] = v
    }
  })
  return { calls, store, events }
}

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

test('loginWithPassword stores the session token and announces the change', async (t) => {
  const { calls, store, events } = setup(t, { fetchImpl: () => json(200, { success: true, token: 'tok123' }) })
  const { loginWithPassword } = await loadOwner()
  assert.deepEqual(await loginWithPassword('pw-pw-pw-pw'), { result: 'unlocked' })
  assert.equal(calls[0].path, '/api/owner/login')
  assert.deepEqual(JSON.parse(calls[0].opts.body), { password: 'pw-pw-pw-pw' })
  assert.equal(store.get('void-owner-key'), 'tok123')
  assert.deepEqual(events, ['owner-changed'])
})

test('loginWithPassword maps failures without touching the stored credential', async (t) => {
  const cases = [
    [json(401, { error: 'Incorrect password' }), 'invalid'],
    [json(429, {}), 'rate-limited'],
    [json(409, {}), 'no-password'],
    [json(500, {}), 'error']
  ]
  for (const [response, expected] of cases) {
    const { store } = setup(t, { stored: 'old', fetchImpl: () => response })
    const { loginWithPassword } = await loadOwner()
    assert.equal((await loginWithPassword('pw-pw-pw-pw')).result, expected)
    assert.equal(store.get('void-owner-key'), 'old')
  }
  setup(t, { fetchImpl: () => Promise.reject(new Error('down')) })
  const { loginWithPassword } = await loadOwner()
  assert.equal((await loginWithPassword('pw-pw-pw-pw')).result, 'unreachable')
})

test('fetchOwnerStatus returns the server status with the stored credential', async (t) => {
  const { calls } = setup(t, { stored: 'k', fetchImpl: () => json(200, { owner: true, passwordSet: true }) })
  const { fetchOwnerStatus } = await loadOwner()
  assert.deepEqual(await fetchOwnerStatus(), { owner: true, passwordSet: true })
  assert.equal(new Headers(calls[0].opts.headers).get('Authorization'), 'Bearer k')
})

test('fetchOwnerStatus resolves null when the server is unreachable', async (t) => {
  setup(t, { fetchImpl: () => Promise.reject(new Error('down')) })
  const { fetchOwnerStatus } = await loadOwner()
  assert.equal(await fetchOwnerStatus(), null)
})

test('signOut ends the session on the server and clears the stored credential', async (t) => {
  const { calls, store } = setup(t, { stored: 'tok', fetchImpl: () => json(200, { success: true }) })
  const { signOut } = await loadOwner()
  await signOut()
  assert.equal(calls[0].path, '/api/owner/logout')
  assert.equal(calls[0].opts.method, 'POST')
  assert.equal(store.has('void-owner-key'), false)
})
