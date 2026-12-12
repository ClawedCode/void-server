// Plugin worker supervisor: start/stop, crash handling with bounded backoff restarts, status codes.
const test = require('node:test')
const assert = require('node:assert/strict')
const { createFakeClock } = require('./helpers/fake-clock')
const { createWorkerSupervisor, errorCodeOf } = require('../../server/services/plugin-api/plugin-worker')

const T0 = Date.parse('2026-12-11T10:00:00Z')

const setup = (overrides = {}) => {
  const clock = createFakeClock(T0)
  const calls = { start: 0, stop: 0, crashes: [], statuses: [] }
  let failFn = null
  let lastSignal = null
  const def = {
    start: overrides.start || (async ({ signal, fail }) => {
      calls.start += 1
      failFn = fail
      lastSignal = signal
    }),
    stop: overrides.stop || (async () => { calls.stop += 1 })
  }
  const supervisor = createWorkerSupervisor({
    pluginName: 'void-plugin-demo',
    worker: def,
    clock,
    log: () => {},
    onCrash: (info) => calls.crashes.push(info),
    onStatus: (status) => calls.statuses.push(status.state),
    ...overrides.options
  })
  return { clock, calls, supervisor, fail: (err) => failFn(err), signal: () => lastSignal }
}

test('start runs the worker once and reports running', async () => {
  const { supervisor, calls } = setup()
  await supervisor.start()
  await supervisor.start()
  assert.equal(calls.start, 1)
  const status = supervisor.status()
  assert.equal(status.state, 'running')
  assert.equal(status.lastErrorCode, null)
  assert.equal(status.restarts, 0)
  assert.equal(status.startedAt, new Date(T0).toISOString())
})

test('stop calls the worker stop, aborts its signal and reports stopped', async () => {
  const { supervisor, calls, signal } = setup()
  await supervisor.start()
  await supervisor.stop()
  assert.equal(calls.stop, 1)
  assert.equal(signal().aborted, true)
  assert.equal(supervisor.status().state, 'stopped')
  await supervisor.stop()
  assert.equal(calls.stop, 1, 'stopping a stopped worker does nothing')
})

test('a start that rejects is a crash with the error code, then a backoff restart', async () => {
  let attempts = 0
  const { supervisor, calls, clock } = setup({
    start: async () => {
      attempts += 1
      if (attempts === 1) throw Object.assign(new Error('boom with secret detail'), { code: 'ECONNRESET' })
    }
  })
  await supervisor.start()
  assert.equal(supervisor.status().state, 'crashed')
  assert.equal(supervisor.status().lastErrorCode, 'ECONNRESET')
  assert.equal(calls.crashes.length, 1)
  assert.deepEqual(Object.keys(calls.crashes[0]).sort(), ['code', 'gaveUp', 'restartInMs', 'restarts'])
  assert.equal(calls.crashes[0].gaveUp, false)
  assert.ok(supervisor.status().nextRestartAt)

  await clock.advance(calls.crashes[0].restartInMs)
  assert.equal(attempts, 2)
  assert.equal(supervisor.status().state, 'running')
  assert.equal(supervisor.status().restarts, 1)
  assert.equal(supervisor.status().lastErrorCode, 'ECONNRESET', 'the last error stays visible')
})

test('fail() from a running worker crashes it; restarts back off and stop after the bound', async () => {
  const { supervisor, calls, clock, fail } = setup({ options: { backoff: { baseMs: 1000, maxMs: 4000, maxRestarts: 3 } } })
  await supervisor.start()
  const delays = []
  for (let i = 0; i < 4; i++) {
    fail(new TypeError('bad'))
    await clock.advance(0)
    const crash = calls.crashes[calls.crashes.length - 1]
    if (crash.gaveUp) break
    delays.push(crash.restartInMs)
    await clock.advance(crash.restartInMs)
  }
  assert.deepEqual(delays, [1000, 2000, 4000])
  const last = calls.crashes[calls.crashes.length - 1]
  assert.equal(last.gaveUp, true)
  assert.equal(supervisor.status().state, 'crashed')
  assert.equal(supervisor.status().gaveUp, true)
  assert.equal(supervisor.status().lastErrorCode, 'TypeError')
  assert.equal(calls.start, 4)
  assert.ok(calls.stop >= 4, 'stop runs after every crash')
  await clock.advance(60 * 60_000)
  assert.equal(calls.start, 4, 'no restart after giving up')
})

test('a manual start after giving up resets the restart budget', async () => {
  const { supervisor, calls, clock, fail } = setup({ options: { backoff: { baseMs: 10, maxMs: 10, maxRestarts: 0 } } })
  await supervisor.start()
  fail(new Error('x'))
  await clock.advance(0)
  assert.equal(supervisor.status().gaveUp, true)
  await supervisor.start()
  assert.equal(supervisor.status().state, 'running')
  assert.equal(supervisor.status().gaveUp, false)
  assert.equal(calls.start, 2)
})

test('a worker that ran long enough gets a fresh restart budget', async () => {
  const { supervisor, calls, clock, fail } = setup({ options: { backoff: { baseMs: 1000, maxMs: 1000, maxRestarts: 1, resetAfterMs: 60_000 } } })
  await supervisor.start()
  fail(new Error('one'))
  await clock.advance(1000)
  assert.equal(supervisor.status().state, 'running')
  await clock.advance(120_000)
  fail(new Error('two'))
  await clock.advance(0)
  assert.equal(calls.crashes[1].gaveUp, false, 'budget was reset by the long run')
})

test('stop cancels a pending restart; a late fail() from an old run is ignored', async () => {
  const { supervisor, calls, clock, fail } = setup()
  await supervisor.start()
  const oldFail = fail
  fail(new Error('crash'))
  await clock.advance(0)
  await supervisor.stop()
  await clock.advance(10 * 60_000)
  assert.equal(calls.start, 1)
  assert.equal(supervisor.status().state, 'stopped')
  oldFail(new Error('late'))
  await clock.advance(0)
  assert.equal(calls.crashes.length, 1)
})

test('a stop that hangs is bounded by the timeout', async () => {
  const { supervisor } = setup({ stop: () => new Promise(() => {}), options: { stopTimeoutMs: 50, clock: undefined } })
  await supervisor.start()
  await supervisor.stop()
  assert.equal(supervisor.status().state, 'stopped')
})

test('status changes are reported', async () => {
  const { supervisor, calls } = setup()
  await supervisor.start()
  await supervisor.stop()
  assert.deepEqual(calls.statuses, ['starting', 'running', 'stopping', 'stopped'])
})

test('error codes are short machine names, never messages', () => {
  assert.equal(errorCodeOf(Object.assign(new Error('token abc.def'), { code: 'AUTH_FAILED' })), 'AUTH_FAILED')
  assert.equal(errorCodeOf(new RangeError('x')), 'RangeError')
  assert.equal(errorCodeOf(new Error('has a message')), 'error')
  assert.equal(errorCodeOf(Object.assign(new Error('x'), { code: 'has spaces and a secret' })), 'error')
  assert.equal(errorCodeOf('a string'), 'error')
  assert.equal(errorCodeOf(null), 'error')
})
