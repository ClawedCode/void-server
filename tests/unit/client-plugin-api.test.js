const test = require('node:test')
const assert = require('node:assert/strict')

const load = () => import('../../client/src/utils/pluginApi.js')

// fetch stub: records each call and answers with reply(path, opts)
const setup = (t, reply) => {
  const calls = []
  const saved = { fetch: globalThis.fetch, localStorage: globalThis.localStorage, window: globalThis.window, location: globalThis.location }
  // A signed-in browser, so the interceptor sends each request as it is
  globalThis.localStorage = { getItem: () => 'owner-key', setItem: () => {}, removeItem: () => {} }
  globalThis.window = new EventTarget()
  // apiFetch goes through the fetch interceptor, which resolves request paths against the page origin
  globalThis.location = new URL('http://localhost:4420/')
  globalThis.fetch = async (path, opts) => { calls.push({ path, opts }); return reply(path, opts) }
  t.after(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete globalThis[k]
      else globalThis[k] = v
    }
  })
  return calls
}

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

test('pluginApiPath follows the mount path the way the server mounts ctx.apiPath', async () => {
  const { pluginApiPath } = await load()
  assert.equal(pluginApiPath('/mud'), '/api/mud')
  assert.equal(pluginApiPath('/dungeon'), '/api/dungeon')
})

test('a renamed mount path moves every request of the plugin with it', async (t) => {
  const calls = setup(t, () => json(200, { ok: true }))
  const { createPluginApi, pluginApiPath } = await load()
  for (const mountPath of ['/mud', '/dungeon']) {
    const api = createPluginApi(pluginApiPath(mountPath), { notify: () => {} })
    assert.equal(api.apiPath, `/api${mountPath}`)
    assert.equal(api.url('/games/g1'), `/api${mountPath}/games/g1`)
    assert.deepEqual(await api.request('/players'), { ok: true })
    assert.deepEqual(await api.json('/games', { method: 'POST', body: { a: 1 } }), { ok: true })
    assert.equal((await api.fetch('/games/g1/renders/turn-1.png')).status, 200)
  }
  assert.deepEqual(calls.map(c => c.path), [
    '/api/mud/players', '/api/mud/games', '/api/mud/games/g1/renders/turn-1.png',
    '/api/dungeon/players', '/api/dungeon/games', '/api/dungeon/games/g1/renders/turn-1.png'
  ])
  assert.equal(calls[1].opts.body, '{"a":1}')
})

test('request shows a failure through notify, prefixed when asked, and resolves null', async (t) => {
  setup(t, () => json(409, { error: 'Game is busy' }))
  const { createPluginApi } = await load()
  const notes = []
  const api = createPluginApi('/api/mud', { notify: message => notes.push(message) })
  assert.equal(await api.request('/games/g1'), null)
  assert.equal(await api.request('/games/g1', { method: 'DELETE', failure: 'Delete failed' }), null)
  assert.equal(await api.request('/games/g1', { quiet: true }), null)
  assert.deepEqual(notes, ['Game is busy', 'Delete failed: Game is busy'])
})

test('request reports an unreachable server, but not an aborted request', async (t) => {
  setup(t, (path, opts) => (opts.signal?.aborted
    ? Promise.reject(new DOMException('The operation was aborted.', 'AbortError'))
    : Promise.reject(new TypeError('Failed to fetch'))))
  const { createPluginApi } = await load()
  const notes = []
  const api = createPluginApi('/api/x', { notify: message => notes.push(message) })
  const controller = new AbortController()
  controller.abort()
  assert.equal(await api.request('/status', { signal: controller.signal }), null)
  assert.equal(await api.request('/status'), null)
  assert.deepEqual(notes, ['Failed to fetch'])
})

test('json rejects with the server message, status and reply body', async (t) => {
  setup(t, () => json(422, { error: 'Bad HTML', reasons: ['no canvas'], line: 3 }))
  const { createPluginApi } = await load()
  const api = createPluginApi('/api/animation', { notify: () => assert.fail('json never notifies') })
  await assert.rejects(() => api.json('/preview', { method: 'POST', body: {} }), err => {
    assert.equal(err.message, 'Bad HTML')
    assert.equal(err.status, 422)
    assert.deepEqual(err.data.reasons, ['no canvas'])
    return true
  })
})
