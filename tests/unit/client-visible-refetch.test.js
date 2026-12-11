// client/src/lib/visibleRefetch.js: the controller behind useVisibleRefetch. Fetches only while the
// tab is visible (once more on return), never overlaps calls, aborts on stop and backs off on errors.
const test = require('node:test')
const assert = require('node:assert/strict')

const load = () => import('../../client/src/lib/visibleRefetch.js')
const flush = () => new Promise(resolve => setImmediate(resolve))

const fakeDocument = () => {
  const listeners = new Set()
  return {
    visibilityState: 'visible',
    addEventListener: (type, fn) => type === 'visibilitychange' && listeners.add(fn),
    removeEventListener: (type, fn) => listeners.delete(fn),
    setVisible (visible) { this.visibilityState = visible ? 'visible' : 'hidden'; for (const fn of listeners) fn() },
    listenerCount: () => listeners.size
  }
}

// A fetchFn whose calls the test settles by hand
const manualFetch = () => {
  const calls = []
  const fetchFn = (signal) => new Promise((resolve, reject) => calls.push({ signal, resolve, reject }))
  return { calls, fetchFn }
}

test('fetches at once, then every interval while visible; state carries data, error and loading', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { createVisibleRefetch } = await load()
  const doc = fakeDocument()
  const states = []
  let n = 0
  const ctl = createVisibleRefetch({ fetchFn: async () => ++n, intervalMs: 1000, document: doc, onChange: s => states.push(s) })
  ctl.start()
  assert.deepEqual(states[0], { data: undefined, error: null, loading: true })
  await flush()
  assert.deepEqual(ctl.getState(), { data: 1, error: null, loading: false })
  t.mock.timers.tick(1000)
  await flush()
  t.mock.timers.tick(1000)
  await flush()
  assert.equal(ctl.getState().data, 3)
  ctl.stop()
})

test('nothing is fetched while hidden; one fetch runs when the tab is visible again', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { createVisibleRefetch } = await load()
  const doc = fakeDocument()
  let n = 0
  const ctl = createVisibleRefetch({ fetchFn: async () => ++n, intervalMs: 1000, document: doc })
  ctl.start()
  await flush()
  assert.equal(n, 1)
  doc.setVisible(false)
  t.mock.timers.tick(10_000)
  await flush()
  assert.equal(n, 1, 'no ticks while hidden')
  doc.setVisible(true)
  await flush()
  assert.equal(n, 2, 'one immediate refetch on return')
  t.mock.timers.tick(1000)
  await flush()
  assert.equal(n, 3, 'the interval resumes')
  ctl.stop()
})

test('starting in a hidden tab waits for it to become visible; a refetch request while hidden is deferred', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { createVisibleRefetch } = await load()
  const doc = fakeDocument()
  doc.visibilityState = 'hidden'
  let n = 0
  const ctl = createVisibleRefetch({ fetchFn: async () => ++n, document: doc })
  ctl.start()
  await ctl.refetch()
  assert.equal(n, 0)
  doc.setVisible(true)
  await flush()
  assert.equal(n, 1, 'one fetch for the deferred requests')
  doc.setVisible(false)
  doc.setVisible(true)
  await flush()
  assert.equal(n, 1, 'no interval and nothing requested: returning does not fetch')
  ctl.stop()
})

test('calls never overlap: a tick while one is in flight is skipped, a manual refetch runs once afterwards', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { createVisibleRefetch } = await load()
  const doc = fakeDocument()
  const { calls, fetchFn } = manualFetch()
  const ctl = createVisibleRefetch({ fetchFn, intervalMs: 1000, document: doc })
  ctl.start()
  assert.equal(calls.length, 1)
  t.mock.timers.tick(5000)
  doc.setVisible(false)
  doc.setVisible(true)
  assert.equal(calls.length, 1, 'no second call while the first is in flight')
  ctl.refetch()
  ctl.refetch()
  assert.equal(calls.length, 1)
  calls[0].resolve('a')
  await flush()
  assert.equal(calls.length, 2, 'the requested refetches ran once, after the first call')
  calls[1].resolve('b')
  await flush()
  assert.equal(ctl.getState().data, 'b')
  ctl.stop()
})

test('stop aborts the call in flight, ignores its result and removes the listener', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { createVisibleRefetch } = await load()
  const doc = fakeDocument()
  const { calls, fetchFn } = manualFetch()
  const states = []
  const ctl = createVisibleRefetch({ fetchFn, intervalMs: 1000, document: doc, onChange: s => states.push(s) })
  ctl.start()
  const before = states.length
  ctl.stop()
  assert.equal(calls[0].signal.aborted, true)
  calls[0].reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
  await flush()
  t.mock.timers.tick(10_000)
  await flush()
  assert.equal(calls.length, 1, 'no more calls')
  assert.equal(states.length, before, 'no state change after stop')
  assert.equal(doc.listenerCount(), 0)
})

test('errors keep the last data and back off (bounded); a success resets the interval', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { createVisibleRefetch } = await load()
  const doc = fakeDocument()
  const outcomes = ['ok', 'fail', 'fail', 'fail', 'fail', 'ok', 'ok']
  const times = []
  let clock = 0
  const fetchFn = async () => {
    times.push(clock)
    const next = outcomes.shift() ?? 'ok'
    if (next === 'fail') throw new Error('down')
    return next
  }
  const ctl = createVisibleRefetch({ fetchFn, intervalMs: 1000, maxBackoff: 4, document: doc })
  ctl.start()
  await flush()
  for (let i = 0; i < 20; i++) {
    clock += 1000
    t.mock.timers.tick(1000)
    await flush()
  }
  // ok@0, fail@1000, fail@+2000, fail@+4000, fail@+4000 (capped at 4x), ok@+4000, ok@+1000
  assert.deepEqual(times.slice(0, 7), [0, 1000, 3000, 7000, 11000, 15000, 16000])
  assert.equal(ctl.getState().error, null)
  assert.equal(ctl.getState().data, 'ok')
  ctl.stop()
})

test('an error is reported in state with the previous data kept', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { createVisibleRefetch } = await load()
  let fail = false
  const ctl = createVisibleRefetch({
    fetchFn: async () => { if (fail) throw new Error('down'); return 'data' },
    intervalMs: 1000,
    document: fakeDocument()
  })
  ctl.start()
  await flush()
  fail = true
  await ctl.refetch()
  assert.equal(ctl.getState().data, 'data')
  assert.equal(ctl.getState().error.message, 'down')
  ctl.stop()
})
