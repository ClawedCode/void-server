const test = require('node:test')
const assert = require('node:assert/strict')

const load = () => import('../../client/src/utils/fetch-auth.js')

// Installs the interceptor over a recording fetch; restores globals afterwards.
// `autoKey` is what GET /api/owner/key hands out (a loopback browser); without it that route refuses.
const setup = (t, { stored, status = 200, autoKey } = {}) => {
  const store = new Map(stored ? [['void-owner-key', stored]] : [])
  const calls = []
  const events = []
  const saved = { fetch: globalThis.fetch, localStorage: globalThis.localStorage, window: globalThis.window, location: globalThis.location }
  globalThis.localStorage = { getItem: k => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, v), removeItem: k => store.delete(k) }
  const target = new EventTarget()
  target.addEventListener('void:owner-required', () => events.push('owner-required'))
  globalThis.window = target
  globalThis.location = new URL('http://localhost:4420/settings')
  globalThis.fetch = async (input, init) => {
    calls.push({ input, init })
    if (input === '/api/owner/key') return autoKey ? Response.json({ key: autoKey }) : new Response('{}', { status: 403 })
    return new Response('{}', { status })
  }
  t.after(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete globalThis[k]
      else globalThis[k] = v
    }
  })
  return { calls, events }
}

const authOf = (call) => {
  const headers = new Headers(call.init?.headers ?? (call.input instanceof Request ? call.input.headers : undefined))
  return headers.get('Authorization')
}

test('adds the stored credential to same-origin API and wallet requests', async (t) => {
  const { calls } = setup(t, { stored: 'k1' })
  const { installFetchAuth } = await load()
  const f = installFetchAuth()
  await f('/api/memories')
  await f('/wallet/api/wallet/groups', { method: 'POST', headers: { 'X-Test': '1' } })
  await f('http://localhost:4420/api/chat')
  assert.equal(authOf(calls[0]), 'Bearer k1')
  assert.equal(authOf(calls[1]), 'Bearer k1')
  assert.equal(new Headers(calls[1].init.headers).get('X-Test'), '1')
  assert.equal(authOf(calls[2]), 'Bearer k1')
})

test('leaves other origins, non-API paths and explicit Authorization headers alone', async (t) => {
  const { calls } = setup(t, { stored: 'k1' })
  const { installFetchAuth } = await load()
  const f = installFetchAuth()
  await f('https://api.github.com/repos/x')
  await f('/assets/logo.png')
  await f('/api/x', { headers: { Authorization: 'Bearer other' } })
  assert.equal(authOf(calls[0]), null)
  assert.equal(authOf(calls[1]), null)
  assert.equal(authOf(calls[2]), 'Bearer other')
})

test('without a credential, the first API calls wait for one auto-unlock and then carry the key', async (t) => {
  const { calls, events } = setup(t, { autoKey: 'auto1' })
  const { installFetchAuth } = await load()
  const f = installFetchAuth()
  await Promise.all([f('/api/plugins'), f('/api/features'), f('/api/memories')])
  assert.deepEqual(calls.map(c => c.input), ['/api/owner/key', '/api/plugins', '/api/features', '/api/memories'])
  assert.deepEqual(calls.slice(1).map(authOf), ['Bearer auto1', 'Bearer auto1', 'Bearer auto1'])
  assert.deepEqual(events, [])
})

test('a browser the server will not auto-unlock asks once, then sends nothing extra', async (t) => {
  const { calls, events } = setup(t, { status: 401 })
  const { installFetchAuth } = await load()
  const f = installFetchAuth()
  await f('/api/memories')
  await f('/api/chat')
  assert.deepEqual(calls.map(c => c.input), ['/api/owner/key', '/api/memories', '/api/chat'])
  assert.equal(authOf(calls[1]), null)
  assert.deepEqual(events, ['owner-required', 'owner-required'])
})

test('a 401 from an API call asks for owner sign-in; sign-in endpoints do not', async (t) => {
  const { events } = setup(t, { stored: 'old', status: 401 })
  const { installFetchAuth } = await load()
  const f = installFetchAuth()
  await f('/api/memories')
  assert.deepEqual(events, ['owner-required'])
  await f('/api/owner/login', { method: 'POST' })
  await f('/api/owner/status')
  assert.deepEqual(events, ['owner-required'])
})

test('installing twice does not wrap twice', async (t) => {
  const { calls } = setup(t, { stored: 'k1' })
  const { installFetchAuth } = await load()
  installFetchAuth()
  const f = installFetchAuth()
  await f('/api/x')
  assert.equal(calls.length, 1)
})
