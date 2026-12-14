// The plugin bus: the manifest section, the schema subset, typed request/response and events between plugins,
// the bounds (size, time, count, rate), identity that a plugin cannot set, and the worker-thread port.
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')
const { Worker } = require('worker_threads')
const { checkSchema, validate } = require('../../server/lib/json-shape')
const { normalizeBusManifest, parseRef } = require('../../server/lib/plugin-bus-manifest')
const { createPluginBus, CLIENT_PATH } = require('../../server/services/plugin-api/plugin-bus')

const TEXT = { type: 'object', properties: { text: { type: 'string', maxLength: 20 } }, required: ['text'] }
const LEN = { type: 'object', properties: { length: { type: 'integer', minimum: 0 } }, required: ['length'] }

const declare = (pluginName, raw) => {
  const { bus, rejected } = normalizeBusManifest(pluginName, raw)
  assert.deepEqual(rejected, [], `${pluginName} bus section is valid`)
  return bus
}

const ECHO = {
  provides: { measure: { description: 'Length of a text', input: TEXT, output: LEN } },
  emits: { said: { description: 'Something was said', payload: TEXT } }
}

// Two plugins: "echo" provides measure and emits said; "caller" requests echo.measure and hears echo.said
function pair (options) {
  const bus = createPluginBus({ log: () => {}, ...options })
  bus.register('void-plugin-echo', declare('void-plugin-echo', ECHO))
  bus.register('void-plugin-caller', declare('void-plugin-caller', {
    requests: ['echo.measure'],
    subscribes: ['echo.said']
  }))
  return { bus, echo: bus.forPlugin('void-plugin-echo'), caller: bus.forPlugin('void-plugin-caller') }
}

const rejectsWith = (promise, code, status) => assert.rejects(promise, (err) => {
  assert.equal(err.code, code)
  if (status) assert.equal(err.status, status)
  return true
})

const nextTurn = () => new Promise(resolve => setImmediate(resolve))

test('json-shape accepts the supported subset and refuses other keywords', () => {
  assert.equal(checkSchema(TEXT), null)
  assert.equal(checkSchema({ type: ['string', 'null'], enum: ['a', null] }), null)
  assert.match(checkSchema({ type: 'string', pattern: '.*' }), /unsupported keyword "pattern"/)
  assert.match(checkSchema({ type: 'thing' }), /type must be one of/)
  assert.match(checkSchema({ type: 'object', required: ['x'] }), /not in properties/)
  let deep = { type: 'string' }
  for (let i = 0; i < 10; i++) deep = { type: 'array', items: deep }
  assert.match(checkSchema(deep), /deeper than/)
})

test('json-shape validates values; objects are closed unless additionalProperties is true', () => {
  assert.equal(validate(TEXT, { text: 'hi' }), null)
  assert.match(validate(TEXT, {}), /value.text is required/)
  assert.match(validate(TEXT, { text: 5 }), /value.text must be string/)
  assert.match(validate(TEXT, { text: 'x'.repeat(21) }), /at most 20 characters/)
  assert.match(validate(TEXT, { text: 'hi', extra: 1 }), /unexpected property "extra"/)
  assert.equal(validate({ ...TEXT, additionalProperties: true }, { text: 'hi', extra: 1 }), null)
  assert.match(validate({ type: 'integer' }, 1.5), /must be integer/)
  assert.match(validate({ type: 'number' }, Infinity), /must be number/)
  assert.match(validate({ type: 'array', items: { type: 'string' }, maxItems: 2 }, ['a', 'b', 'c']), /at most 2 items/)
  assert.match(validate({ type: 'array', items: { type: 'string' } }, ['a', 3]), /value\[1\] must be string/)
})

test('the manifest section keeps valid entries and says why the rest were dropped', () => {
  const { bus, rejected } = normalizeBusManifest('void-plugin-me', {
    provides: {
      ok: { description: 'fine', input: TEXT, output: LEN },
      'Bad Name': { description: 'x', input: TEXT, output: LEN },
      noschema: { description: 'x', input: TEXT },
      badschema: { description: 'x', input: { type: 'string', pattern: 'a' }, output: LEN }
    },
    emits: { done: { description: 'done', payload: TEXT } },
    requests: ['cards.render', 'cards.render', 'nodot', 'me.self'],
    subscribes: ['livecode.session-opened'],
    extra: true
  })
  assert.deepEqual(Object.keys(bus.provides), ['ok'])
  assert.deepEqual(Object.keys(bus.emits), ['done'])
  assert.deepEqual(bus.requests, ['cards.render'])
  assert.deepEqual(bus.subscribes, ['livecode.session-opened'])
  assert.equal(rejected.length, 6)
  assert.ok(rejected.some(r => r.includes('names this plugin itself')))
  assert.ok(rejected.some(r => r.includes('output is required')))
  assert.deepEqual(parseRef('cards.render'), { plugin: 'void-plugin-cards', name: 'render' })
  assert.equal(parseRef('cards'), null)
})

test('a declared request reaches the handler with a copy of the input and the caller the bus names', async () => {
  const { echo, caller } = pair()
  const seen = []
  echo.handle('measure', (input, meta) => {
    seen.push({ input, from: meta.from, signal: meta.signal instanceof AbortSignal })
    input.text = 'changed'
    return { length: 2 }
  })
  const input = { text: 'hi' }
  assert.deepEqual(await caller.request('echo.measure', input), { length: 2 })
  assert.deepEqual(seen, [{ input: { text: 'changed' }, from: 'caller', signal: true }])
  assert.equal(input.text, 'hi', 'the caller object is never shared')
})

test('only plain data crosses: functions and references never reach the other plugin', async () => {
  const { echo, caller } = pair()
  let received
  echo.handle('measure', (input) => { received = input; return { length: 1, helper: () => 'x' } })
  // Functions are dropped by the JSON copy on the way in and on the way out
  assert.deepEqual(await caller.request('echo.measure', { text: 'a', fn: () => 1 }), { length: 1 })
  assert.deepEqual(received, { text: 'a' })
  assert.equal(Object.getPrototypeOf(received), Object.prototype)
  const cyclic = { text: 'a' }
  cyclic.self = cyclic
  await rejectsWith(caller.request('echo.measure', cyclic), 'invalid-input', 400)
})

test('undeclared calls, handlers, events and subscriptions are refused', async () => {
  const { bus, echo, caller } = pair()
  echo.handle('measure', () => ({ length: 0 }))
  await rejectsWith(echo.request('caller.anything', {}), 'undeclared', 403)
  assert.throws(() => caller.handle('measure', () => {}), { code: 'undeclared' })
  assert.throws(() => caller.emit('said', { text: 'x' }), { code: 'undeclared' })
  assert.throws(() => echo.on('caller.said', () => {}), { code: 'undeclared' })
  // A plugin that is not on the bus (or was unloaded) cannot use an endpoint it kept
  bus.unregister('void-plugin-caller')
  await rejectsWith(caller.request('echo.measure', { text: 'a' }), 'not-loaded', 403)
})

test('a method that is missing, not provided or not handled yet answers clearly', async () => {
  const bus = createPluginBus({ log: () => {} })
  bus.register('void-plugin-caller', declare('void-plugin-caller', { requests: ['echo.measure', 'echo.other'] }))
  const caller = bus.forPlugin('void-plugin-caller')
  await rejectsWith(caller.request('echo.measure', { text: 'a' }), 'unavailable', 503)
  bus.register('void-plugin-echo', declare('void-plugin-echo', { provides: { measure: { description: 'm', input: TEXT, output: LEN } } }))
  await rejectsWith(caller.request('echo.measure', { text: 'a' }), 'unavailable', 503)
  await rejectsWith(caller.request('echo.other', {}), 'unknown-method', 404)
})

test('input and output are checked against the provider schema', async () => {
  const { echo, caller } = pair()
  echo.handle('measure', ({ text }) => ({ length: text.length }))
  await rejectsWith(caller.request('echo.measure', { text: 'x'.repeat(30) }), 'invalid-input', 400)
  echo.handle('measure', () => ({ length: 'long' }))
  await rejectsWith(caller.request('echo.measure', { text: 'a' }), 'invalid-output', 502)
})

test('payloads are bounded in size', async () => {
  const { echo, caller } = pair({ limits: { maxPayloadBytes: 64 } })
  echo.handle('measure', () => ({ length: 1 }))
  await rejectsWith(caller.request('echo.measure', { text: 'x'.repeat(100) }), 'too-large', 413)
  assert.throws(() => echo.emit('said', { text: 'x'.repeat(100) }), { code: 'too-large' })
})

test('a slow handler times out and its signal is aborted', async () => {
  const { echo, caller } = pair({ limits: { minTimeoutMs: 10 } })
  let aborted = false
  echo.handle('measure', (input, { signal }) => new Promise((resolve) => {
    signal.addEventListener('abort', () => { aborted = true; resolve({ length: 0 }) })
  }))
  await rejectsWith(caller.request('echo.measure', { text: 'a' }, { timeoutMs: 20 }), 'timeout', 504)
  assert.equal(aborted, true)
})

test('handler failures: a 4xx passes through, anything else is reported without its message', async () => {
  const lines = []
  const { echo, caller } = pair({ log: (l) => lines.push(l) })
  echo.handle('measure', () => { throw Object.assign(new Error('text is not a word'), { status: 422 }) })
  await assert.rejects(caller.request('echo.measure', { text: 'a' }), { status: 422, code: 'rejected', message: 'text is not a word' })
  echo.handle('measure', () => { throw new Error('/home/me/secret path') })
  await assert.rejects(caller.request('echo.measure', { text: 'a' }), (err) => {
    assert.equal(err.code, 'handler-error')
    assert.equal(err.status, 502)
    assert.doesNotMatch(err.message, /secret/)
    return true
  })
  assert.ok(lines.every(l => !l.includes('secret')))
})

test('requests are bounded per caller: in flight and per minute', async () => {
  let t = 0
  const { echo, caller } = pair({ now: () => t, limits: { maxInFlight: 2, requestsPerMinute: 3 } })
  const gates = []
  echo.handle('measure', () => new Promise(resolve => gates.push(() => resolve({ length: 1 }))))
  const a = caller.request('echo.measure', { text: 'a' })
  const b = caller.request('echo.measure', { text: 'b' })
  await nextTurn()
  await rejectsWith(caller.request('echo.measure', { text: 'c' }), 'rate-limited', 429)
  gates.forEach(open => open())
  await Promise.all([a, b])
  echo.handle('measure', () => ({ length: 1 }))
  await caller.request('echo.measure', { text: 'd' })
  await rejectsWith(caller.request('echo.measure', { text: 'e' }), 'rate-limited', 429)
  t += 60_000
  assert.deepEqual(await caller.request('echo.measure', { text: 'f' }), { length: 1 })
})

test('events reach declared subscribers asynchronously, each with its own copy', async () => {
  const { bus, echo, caller } = pair()
  bus.register('void-plugin-other', declare('void-plugin-other', { subscribes: ['echo.said'] }))
  const other = bus.forPlugin('void-plugin-other')
  const got = []
  caller.on('echo.said', (payload, meta) => { got.push(['caller', payload.text, meta.from]); payload.text = 'mutated' })
  other.on('echo.said', (payload) => got.push(['other', payload.text]))
  assert.equal(echo.emit('said', { text: 'hello' }), 2)
  assert.deepEqual(got, [], 'delivery never runs inside emit')
  await nextTurn()
  await nextTurn()
  assert.deepEqual(got.sort(), [['caller', 'hello', 'echo'], ['other', 'hello']])
  assert.throws(() => echo.emit('said', { nope: 1 }), { code: 'invalid-payload' })
})

test('a failing or stuck listener cannot hurt the emitter; stuck deliveries are bounded', async () => {
  const lines = []
  const { bus, echo, caller } = pair({ log: (l) => lines.push(l), limits: { maxQueuedDeliveries: 2 } })
  caller.on('echo.said', () => new Promise(() => {}))
  assert.equal(echo.emit('said', { text: 'a' }), 1)
  assert.equal(echo.emit('said', { text: 'b' }), 1)
  assert.equal(echo.emit('said', { text: 'c' }), 0, 'third delivery is dropped while two wait')
  await nextTurn()
  const link = bus.snapshot().links.find(l => l.kind === 'event')
  assert.equal(link.dropped, 1)
})

test('a listener that throws is logged by code and counted, never thrown at the emitter', async () => {
  const lines = []
  const { bus, echo, caller } = pair({ log: (l) => lines.push(l) })
  const off = caller.on('echo.said', () => { throw new Error('first') })
  off()
  assert.equal(echo.emit('said', { text: 'a' }), 0, 'an unsubscribed listener hears nothing')
  caller.on('echo.said', () => { throw new Error('boom /private/path') })
  assert.equal(echo.emit('said', { text: 'b' }), 1)
  await nextTurn()
  await nextTurn()
  assert.deepEqual(lines, ['⚠️ Bus: caller failed on echo.said (Error)'])
  assert.equal(bus.snapshot().links.find(l => l.kind === 'event').lastError, 'listener-error')
})

test('a delivery queued for a plugin that left the bus is dropped, not delivered', async () => {
  const { bus, echo, caller } = pair()
  const heard = []
  caller.on('echo.said', (payload) => heard.push(payload.text))
  assert.equal(echo.emit('said', { text: 'bye' }), 1)
  bus.unregister('void-plugin-caller')
  await nextTurn()
  assert.deepEqual(heard, [])
  bus.register('void-plugin-caller', declare('void-plugin-caller', { subscribes: ['echo.said'] }))
  const link = bus.snapshot().links.find(l => l.kind === 'event')
  assert.equal(link.dropped, 1)
  assert.equal(link.calls, 0)
})

test('events are rate limited per emitter', () => {
  const { echo } = pair({ limits: { eventsPerMinute: 2 } })
  echo.emit('said', { text: 'a' })
  echo.emit('said', { text: 'b' })
  assert.throws(() => echo.emit('said', { text: 'c' }), { code: 'rate-limited' })
})

test('snapshot lists declarations, links in both directions and their counters', async () => {
  const { bus, echo, caller } = pair()
  echo.handle('measure', () => ({ length: 1 }))
  await caller.request('echo.measure', { text: 'a' })
  await caller.request('echo.measure', { text: 'x'.repeat(40) }).catch(() => {})
  const snap = bus.snapshot()
  assert.deepEqual(snap.plugins.map(p => p.name), ['void-plugin-caller', 'void-plugin-echo'])
  const request = snap.links.find(l => l.kind === 'request')
  assert.deepEqual({ ...request, lastAt: null }, {
    kind: 'request', source: 'void-plugin-caller', target: 'void-plugin-echo', name: 'measure',
    declared: true, live: true, calls: 2, errors: 1, dropped: 0, lastAt: null, lastError: 'invalid-input'
  })
  const event = snap.links.find(l => l.kind === 'event')
  assert.equal(event.source, 'void-plugin-echo')
  assert.equal(event.target, 'void-plugin-caller')
  assert.equal(event.live, false)
})

test('a worker thread uses the bus through its port, with the same checks bound to its plugin', async (t) => {
  const { bus, echo, caller } = pair()
  echo.handle('measure', ({ text }) => ({ length: text.length }))
  const heard = []
  caller.on('echo.said', (payload) => heard.push(payload.text))
  const port = echo.port()
  const worker = new Worker(path.join(__dirname, 'helpers', 'bus-worker.js'), {
    workerData: { busClient: CLIENT_PATH, busPort: port },
    transferList: [port]
  })
  t.after(() => worker.terminate())
  const messages = []
  const done = new Promise((resolve, reject) => {
    worker.on('message', (msg) => { messages.push(msg); if (msg.ready) resolve() })
    worker.on('error', reject)
  })
  await done
  // The thread handles echo.measure now: the caller reaches it through the main thread
  assert.deepEqual(await caller.request('echo.measure', { text: 'four' }), { length: 104 })
  // The thread emitted as echo; it cannot request what echo did not declare
  assert.deepEqual(messages.find(m => m.ready), { ready: true, emitted: 1, undeclared: 'undeclared' })
  await nextTurn()
  assert.deepEqual(heard, ['from the thread'])
  // Closing the port removes the handler the thread registered
  await worker.terminate()
  await new Promise(resolve => setTimeout(resolve, 50))
  assert.equal(bus.snapshot().plugins.find(p => p.name === 'void-plugin-echo').provides[0].live, false)
})

// A worker thread for echo on this port; resolves once it registered its handler
async function startWorker (t, port, offset) {
  const worker = new Worker(path.join(__dirname, 'helpers', 'bus-worker.js'), {
    workerData: { busClient: CLIENT_PATH, busPort: port, offset },
    transferList: [port]
  })
  t.after(() => worker.terminate())
  await new Promise((resolve, reject) => {
    worker.on('message', (msg) => { if (msg.ready) resolve(); if (msg.error) reject(new Error(msg.error)) })
    worker.on('error', reject)
  })
  return worker
}

// Until a closed port's 'close' has run on the main thread
const settle = () => new Promise(resolve => setTimeout(resolve, 50))

test('after a reload, the old load and its worker port are refused and cannot touch the new handler', async (t) => {
  const { bus, echo, caller } = pair()
  const oldWorker = await startWorker(t, echo.port(), 100)
  assert.deepEqual(await caller.request('echo.measure', { text: 'four' }), { length: 104 })

  bus.unregister('void-plugin-echo')
  bus.register('void-plugin-echo', declare('void-plugin-echo', ECHO))
  const reloaded = bus.forPlugin('void-plugin-echo')
  reloaded.handle('measure', ({ text }) => ({ length: text.length + 1 }))

  // The old load's own handle is refused, and so is everything through the old port
  assert.throws(() => echo.handle('measure', () => ({ length: 0 })), (err) => err.code === 'not-loaded')
  assert.throws(() => echo.emit('said', { text: 'stale' }), (err) => err.code === 'not-loaded')
  assert.throws(() => echo.port(), (err) => err.code === 'not-loaded')
  const again = new Promise(resolve => oldWorker.on('message', (msg) => { if (msg.again) resolve(msg.again) }))
  oldWorker.postMessage('handle-again')
  assert.equal(await again, 'not-loaded')
  assert.deepEqual(await caller.request('echo.measure', { text: 'four' }), { length: 5 })

  // Closing the old port leaves the new load's handler in place
  await oldWorker.terminate()
  await settle()
  assert.deepEqual(await caller.request('echo.measure', { text: 'four' }), { length: 5 })
})

test('a restarted worker keeps its handler when the port of the thread before it closes afterwards', async (t) => {
  const { bus, echo, caller } = pair()
  const first = await startWorker(t, echo.port(), 100)
  const second = await startWorker(t, echo.port(), 200)
  assert.deepEqual(await caller.request('echo.measure', { text: 'four' }), { length: 204 })

  await first.terminate()
  await settle()
  assert.deepEqual(await caller.request('echo.measure', { text: 'four' }), { length: 204 })

  await second.terminate()
  await settle()
  assert.equal(bus.snapshot().plugins.find(p => p.name === 'void-plugin-echo').provides[0].live, false)
})
