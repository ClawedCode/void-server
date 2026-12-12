const test = require('node:test')
const assert = require('node:assert/strict')

const loadSse = () => import('../../client/src/utils/sse.js')

const setup = (t, { stored, fetchImpl }) => {
  const store = new Map(stored ? [['void-owner-key', stored]] : [])
  const calls = []
  const saved = { fetch: globalThis.fetch, localStorage: globalThis.localStorage, window: globalThis.window, location: globalThis.location }
  globalThis.localStorage = { getItem: k => (store.has(k) ? store.get(k) : null), setItem () {}, removeItem () {} }
  globalThis.window = new EventTarget()
  // apiFetch goes through the fetch interceptor, which resolves request paths against the page origin
  globalThis.location = new URL('http://localhost:4420/')
  globalThis.fetch = async (path, opts) => { calls.push({ path, opts }); return fetchImpl(path, opts) }
  t.after(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete globalThis[k]
      else globalThis[k] = v
    }
  })
  return { calls }
}

// A response body that delivers the given chunks, then ends.
const streamOf = (chunks) => new Response(new ReadableStream({
  start (controller) {
    for (const c of chunks) controller.enqueue(new TextEncoder().encode(c))
    controller.close()
  }
}), { status: 200, headers: { 'Content-Type': 'text/event-stream' } })

test('parseSse splits complete events, skips comments and keeps the partial tail', async () => {
  const { parseSse } = await loadSse()
  const { events, rest } = parseSse(': connected\n\ndata: {"a":1}\n\ndata: {"b"')
  assert.deepEqual(events, ['{"a":1}'])
  assert.equal(rest, 'data: {"b"')
})

test('openEventStream sends the owner key and delivers events split across chunks', async (t) => {
  const { calls } = setup(t, { stored: 'k1', fetchImpl: () => streamOf([': connected\n\ndata: {"n', '":1}\n\ndata: {"n":2}\n\n']) })
  const { openEventStream } = await loadSse()
  const got = []
  let opened = false
  const ended = new Promise(resolve => openEventStream('/api/pm2/logs', {
    onOpen: () => { opened = true },
    onMessage: data => got.push(JSON.parse(data)),
    onError: resolve
  }))
  const err = await ended
  assert.equal(new Headers(calls[0].opts.headers).get('Authorization'), 'Bearer k1')
  assert.equal(opened, true)
  assert.deepEqual(got, [{ n: 1 }, { n: 2 }])
  assert.match(err.message, /ended/)
})

test('openEventStream reports a non-2xx response as an error without opening', async (t) => {
  setup(t, { fetchImpl: () => new Response('{}', { status: 401 }) })
  const { openEventStream } = await loadSse()
  let opened = false
  const err = await new Promise(resolve => openEventStream('/x', { onOpen: () => { opened = true }, onMessage () {}, onError: resolve }))
  assert.equal(opened, false)
  assert.match(err.message, /401/)
  assert.equal(err.status, 401)
})

test('closing the stream suppresses onError', async (t) => {
  setup(t, { fetchImpl: (path, opts) => new Promise((resolve, reject) => opts.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))) })
  const { openEventStream } = await loadSse()
  let errored = false
  const close = openEventStream('/x', { onMessage () {}, onError: () => { errored = true } })
  close()
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(errored, false)
})
