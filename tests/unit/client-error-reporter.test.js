// client/src/utils/error-reporter.js: dedupe and throttle, report shape (path-only URL, no query
// strings, capped fields), transport (authenticated keepalive fetch, beacon only without fetch) and
// the guarantees that it never throws into the page and never reports its own failures.
const test = require('node:test')
const assert = require('node:assert/strict')

const load = () => import('../../client/src/utils/error-reporter.js')

const MIN = 60_000

test('the gate drops identical errors within the dedupe window', async () => {
  const { createReportGate } = await load()
  let t = 0
  const gate = createReportGate({ now: () => t, dedupeMs: 10 * MIN, perMinute: 100 })
  assert.equal(gate.admit('a'), true)
  assert.equal(gate.admit('a'), false)
  assert.equal(gate.admit('b'), true)
  t += 10 * MIN
  assert.equal(gate.admit('a'), true, 'admitted again after the window')
})

test('the gate throttles to perMinute reports and recovers after a minute', async () => {
  const { createReportGate } = await load()
  let t = 0
  const gate = createReportGate({ now: () => t, perMinute: 3 })
  assert.deepEqual(['a', 'b', 'c', 'd', 'e'].map(k => gate.admit(k)), [true, true, true, false, false])
  t += 30_000
  assert.equal(gate.admit('f'), false)
  t += 30_000
  assert.equal(gate.admit('d'), true, 'a throttled error is not remembered as sent')
})

test('the gate forgets the oldest keys past its size bound', async () => {
  const { createReportGate } = await load()
  const gate = createReportGate({ now: () => 0, perMinute: 1000, maxKeys: 2 })
  gate.admit('a'); gate.admit('b'); gate.admit('c')
  assert.equal(gate.admit('a'), true)
  assert.equal(gate.admit('c'), false)
})

const env = {
  location: { href: 'http://localhost:4401/settings/owner?apiKey=hunter22#section', pathname: '/settings/owner' },
  navigator: { userAgent: 'TestAgent/1.0' },
  now: () => Date.UTC(2026, 11, 10, 12)
}

test('buildReport sends the page path only and strips query strings from the script URL', async () => {
  const { buildReport } = await load()
  const err = new TypeError('a is undefined')
  const report = buildReport({ message: 'Uncaught TypeError: a is undefined', error: err, source: 'http://localhost:4401/assets/x.js?v=1#y', line: 3, col: 9 }, env)
  assert.equal(report.url, '/settings/owner')
  assert.equal(report.source, 'http://localhost:4401/assets/x.js')
  assert.equal(report.message, 'Uncaught TypeError: a is undefined')
  assert.equal(report.stack, err.stack)
  assert.equal(report.line, 3)
  assert.equal(report.col, 9)
  assert.equal(report.userAgent, 'TestAgent/1.0')
  assert.equal(report.time, '2026-12-10T12:00:00.000Z')
  assert.equal(JSON.stringify(report).includes('hunter22'), false)
})

test('buildReport describes rejections and caps long fields', async () => {
  const { buildReport, LIMITS } = await load()
  const fromError = buildReport({ reason: new RangeError('too far') }, env)
  assert.equal(fromError.message, 'Unhandled rejection: RangeError: too far')
  assert.match(fromError.stack, /RangeError: too far/)
  assert.equal(buildReport({ reason: 'plain text' }, env).message, 'Unhandled rejection: plain text')
  assert.equal(buildReport({ reason: undefined }, env).message, 'Unhandled rejection: undefined')
  const huge = buildReport({ message: 'm'.repeat(50_000), error: { stack: 's'.repeat(50_000) }, line: 'x', col: -2 }, env)
  assert.ok(huge.message.length <= LIMITS.message)
  assert.ok(huge.stack.length <= LIMITS.stack)
  assert.equal(huge.line, null)
  assert.equal(huge.col, null)
  assert.ok(JSON.stringify(huge).length < 16 * 1024)
})

// A fake window: an EventTarget that the reporter listens on.
const setup = (t, options = {}) => {
  const target = new EventTarget()
  const sent = []
  const beacons = []
  const fetchImpl = 'fetchImpl' in options
    ? options.fetchImpl
    : async (url, init) => { sent.push({ url, init }); return new Response(null, { status: 202 }) }
  const { installErrorReporter } = options.module
  const uninstall = installErrorReporter({
    target,
    fetchImpl,
    sendBeacon: (url, data) => { beacons.push({ url, data }); return true },
    getCredential: options.getCredential ?? (() => 'owner-key-1'),
    location: env.location,
    navigator: env.navigator,
    now: env.now
  })
  t.after(uninstall)
  const fire = (fields) => target.dispatchEvent(Object.assign(new Event('error'), fields))
  const reject = (reason) => target.dispatchEvent(Object.assign(new Event('unhandledrejection'), { reason }))
  return { target, sent, beacons, fire, reject, uninstall }
}

const errorEvent = (message = 'Uncaught Error: boom') => ({ message, error: new Error('boom'), filename: 'http://localhost:4401/assets/x.js?v=2', lineno: 1, colno: 2 })

test('errors are posted with fetch keepalive and the owner credential, once per duplicate', async (t) => {
  const module = await load()
  const { sent, beacons, fire, reject } = setup(t, { module })
  fire(errorEvent())
  fire(errorEvent())
  reject(new Error('async boom'))
  assert.equal(sent.length, 2)
  assert.equal(beacons.length, 0)
  const [first] = sent
  assert.equal(first.url, '/api/client-errors')
  assert.equal(first.init.method, 'POST')
  assert.equal(first.init.keepalive, true)
  assert.equal(new Headers(first.init.headers).get('Authorization'), 'Bearer owner-key-1')
  const body = JSON.parse(first.init.body)
  assert.equal(body.url, '/settings/owner')
  assert.equal(body.source, 'http://localhost:4401/assets/x.js')
})

test('nothing is sent without a credential (the server would refuse it)', async (t) => {
  const module = await load()
  const { sent, beacons, fire } = setup(t, { module, getCredential: () => null })
  fire(errorEvent())
  assert.equal(sent.length + beacons.length, 0)
})

test('without fetch, or when fetch throws, the report falls back to a beacon', async (t) => {
  const module = await load()
  const noFetch = setup(t, { module, fetchImpl: null })
  noFetch.fire(errorEvent())
  assert.equal(noFetch.beacons.length, 1)
  assert.equal(noFetch.beacons[0].url, '/api/client-errors')
  assert.equal(noFetch.beacons[0].data.type, 'application/json')
  const throwing = setup(t, { module, fetchImpl: () => { throw new TypeError('keepalive quota exceeded') } })
  throwing.fire(errorEvent('Uncaught Error: other'))
  assert.equal(throwing.beacons.length, 1)
})

test('the reporter never reports its own failures and never throws into the page', async (t) => {
  const module = await load()
  const unhandled = []
  const onUnhandled = (reason) => unhandled.push(reason)
  process.on('unhandledRejection', onUnhandled)
  process.on('uncaughtException', onUnhandled)
  t.after(() => {
    process.off('unhandledRejection', onUnhandled)
    process.off('uncaughtException', onUnhandled)
  })

  // A rejected send is swallowed.
  const failing = setup(t, { module, fetchImpl: () => Promise.reject(new TypeError('Failed to fetch')) })
  failing.fire(errorEvent())

  // A send that raises another error synchronously is not re-reported (no loop).
  let calls = 0
  const loop = setup(t, {
    module,
    fetchImpl: async () => {
      calls++
      loop.fire(errorEvent('Uncaught Error: raised while reporting'))
      return new Response(null, { status: 202 })
    }
  })
  loop.fire(errorEvent('Uncaught Error: first'))
  assert.equal(calls, 1)

  // Errors that mention the report endpoint are ignored.
  const own = setup(t, { module })
  own.reject(new TypeError('NetworkError when attempting to fetch /api/client-errors'))
  assert.equal(own.sent.length, 0)

  // A broken credential store or a hostile event does not escape the handler.
  const broken = setup(t, { module, getCredential: () => { throw new Error('storage disabled') } })
  broken.fire(errorEvent())
  own.reject({ toString () { throw new Error('hostile') } })

  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(unhandled, [])
})

test('installing twice on one target is a no-op, and uninstall stops reporting', async (t) => {
  const module = await load()
  const first = setup(t, { module })
  const again = module.installErrorReporter({ target: first.target, fetchImpl: () => { throw new Error('second instance used') }, getCredential: () => 'k' })
  first.fire(errorEvent())
  assert.equal(first.sent.length, 1)
  again()
  first.uninstall()
  first.fire(errorEvent('Uncaught Error: after uninstall'))
  assert.equal(first.sent.length, 1)
})

// React passes errors caught by an ErrorBoundary to the boundary, not to window.onerror, so the
// boundary hands them to the installed reporter directly.
test('reportError sends an error caught by an ErrorBoundary through the installed reporter', async (t) => {
  const module = await load()
  const { target, sent } = setup(t, { module })
  module.reportError(new Error('render failed in Widget'), { target })
  assert.equal(sent.length, 1)
  assert.match(JSON.parse(sent[0].init.body).message, /render failed in Widget/)
  // No reporter installed on a target: a quiet no-op, never a throw
  assert.doesNotThrow(() => module.reportError(new Error('x'), { target: new EventTarget() }))
})
