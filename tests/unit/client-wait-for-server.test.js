const test = require('node:test')
const assert = require('node:assert/strict')

const load = () => import('../../client/src/utils/wait-for-server.js')

const up = (version) => ({ ok: true, json: async () => ({ status: 'ok', version }) })
const down = { ok: false, json: async () => ({}) }
const offline = new TypeError('Failed to fetch')

// Fake fetch replaying `responses` in order (the last one repeats); Errors reject.
const fakeFetch = (t, responses) => {
  const calls = []
  const saved = globalThis.fetch
  globalThis.fetch = async (url) => {
    calls.push(url)
    const next = responses.length > 1 ? responses.shift() : responses[0]
    if (next instanceof Error) throw next
    return next
  }
  t.after(() => { globalThis.fetch = saved })
  return calls
}

const trackUnhandled = (t) => {
  const seen = []
  const onUnhandled = (err) => seen.push(err)
  process.on('unhandledRejection', onUnhandled)
  t.after(() => process.off('unhandledRejection', onUnhandled))
  return seen
}

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms))

test('polls /health through network errors and non-OK replies until the server is back', async (t) => {
  const { waitForServer } = await load()
  const calls = fakeFetch(t, [up('1.0.0'), offline, offline, down, up('1.0.0')])
  const unhandled = trackUnhandled(t)

  let ready = 0
  await new Promise(resolve => waitForServer({ fromVersion: '1.0.0', interval: 1, onReady: () => { ready++; resolve() } }))
  await sleep(20)

  assert.equal(ready, 1)
  assert.deepEqual(calls, ['/health', '/health', '/health', '/health', '/health'])
  assert.deepEqual(unhandled, [])
})

test('a server still on the old version is not treated as restarted', async (t) => {
  const { waitForServer } = await load()
  const calls = fakeFetch(t, [up('1.0.0'), up('1.0.0'), up('1.0.0'), up('1.1.0')])
  let ready = 0
  await new Promise(resolve => waitForServer({ fromVersion: '1.0.0', interval: 1, onReady: () => { ready++; resolve() } }))
  assert.equal(ready, 1)
  assert.equal(calls.length, 4)
})

test('stop() ends polling', async (t) => {
  const { waitForServer } = await load()
  const calls = fakeFetch(t, [offline])
  const unhandled = trackUnhandled(t)
  let ready = 0
  const stop = waitForServer({ fromVersion: '1.0.0', interval: 1, onReady: () => { ready++ } })
  await sleep(15)
  stop()
  const seen = calls.length
  await sleep(15)
  assert.ok(seen > 0)
  assert.equal(calls.length, seen)
  assert.equal(ready, 0)
  assert.deepEqual(unhandled, [])
})
