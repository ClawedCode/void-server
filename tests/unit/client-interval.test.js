const test = require('node:test')
const assert = require('node:assert/strict')

const fakeDocument = () => {
  const listeners = new Set()
  return {
    hidden: false,
    addEventListener: (type, fn) => type === 'visibilitychange' && listeners.add(fn),
    removeEventListener: (type, fn) => listeners.delete(fn),
    setHidden(value) { this.hidden = value; for (const fn of listeners) fn() },
    listenerCount: () => listeners.size
  }
}

test('startInterval ticks while visible, skips while hidden and catches up once on return', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const { startInterval } = await import('../../client/src/utils/interval.js')
  const doc = fakeDocument()
  let calls = 0
  const stop = startInterval(() => { calls++ }, 1000, { document: doc })
  t.mock.timers.tick(2000)
  assert.equal(calls, 2)
  doc.setHidden(true)
  t.mock.timers.tick(5000)
  assert.equal(calls, 2, 'no ticks while hidden')
  doc.setHidden(false)
  assert.equal(calls, 3, 'one catch-up tick on becoming visible')
  doc.setHidden(true)
  doc.setHidden(false)
  assert.equal(calls, 3, 'no catch-up when no tick was missed')
  stop()
  t.mock.timers.tick(5000)
  assert.equal(calls, 3, 'stopped')
  assert.equal(doc.listenerCount(), 0, 'listener removed')
})

test('startInterval can run immediately', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const { startInterval } = await import('../../client/src/utils/interval.js')
  let calls = 0
  const stop = startInterval(() => { calls++ }, 1000, { document: fakeDocument(), immediate: true })
  assert.equal(calls, 1)
  stop()
})
