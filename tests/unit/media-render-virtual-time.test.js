// The page-side virtual clock, run in Node against a fake window. The harness serializes the same
// function into the page, so it must work from its own source text too.
const test = require('node:test')
const assert = require('node:assert/strict')
const { installVirtualTime, createRandom } = require('../../server/lib/media-render/page-runtime')

const fakeWindow = () => ({ Math: Object.create(Math), performance: { now: () => 123456 }, Date })

const install = (seed = 1) => {
  const win = fakeWindow()
  installVirtualTime(win, seed)
  return win
}

test('clocks start at zero and only move when stepped', () => {
  const win = install()
  assert.equal(win.performance.now(), 0)
  const start = win.Date.now()
  assert.equal(new win.Date().getTime(), start)
  win.__virtualTime.advanceTo(1500)
  assert.equal(win.performance.now(), 1500)
  assert.equal(win.Date.now(), start + 1500)
  assert.equal(new win.Date().getTime(), start + 1500)
  // Explicit dates still work, and instances are still dates
  assert.equal(new win.Date(0).getTime(), 0)
  assert.ok(new win.Date() instanceof Date)
  assert.equal(typeof win.Date(), 'string')
  assert.throws(() => win.__virtualTime.advanceTo(1000), /backwards/)
})

test('the epoch is fixed, so Date.now is the same in every run', () => {
  assert.equal(install().Date.now(), install().Date.now())
  assert.equal(new Date(install().Date.now()).toISOString(), '2000-01-01T00:00:00.000Z')
})

test('requestAnimationFrame callbacks run once per step with the virtual timestamp', () => {
  const win = install()
  const seen = []
  const loop = (ts) => { seen.push(ts); win.requestAnimationFrame(loop) }
  win.requestAnimationFrame(loop)
  const cancelled = win.requestAnimationFrame(() => seen.push('cancelled'))
  win.cancelAnimationFrame(cancelled)
  assert.deepEqual(seen, [])
  win.__virtualTime.advanceTo(0)
  win.__virtualTime.advanceTo(100)
  win.__virtualTime.advanceTo(200)
  assert.deepEqual(seen, [0, 100, 200])
})

test('timeouts and intervals fire in time order as the clock passes them', () => {
  const win = install()
  const fired = []
  win.setTimeout((a, b) => fired.push(`t250:${a}${b}`), 250, 'x', 'y')
  win.setTimeout(() => fired.push('t100'), 100)
  const interval = win.setInterval(() => fired.push(`i@${win.performance.now()}`), 80)
  const dropped = win.setTimeout(() => fired.push('dropped'), 50)
  win.clearTimeout(dropped)
  win.__virtualTime.advanceTo(200)
  assert.deepEqual(fired, ['i@80', 't100', 'i@160'])
  assert.equal(win.performance.now(), 200)
  win.clearInterval(interval)
  win.__virtualTime.advanceTo(400)
  assert.deepEqual(fired, ['i@80', 't100', 'i@160', 't250:xy'])
})

test('a timer that reschedules itself forever is stopped with an error', () => {
  const win = install()
  const spin = () => win.setTimeout(spin, 0)
  spin()
  assert.throws(() => win.__virtualTime.advanceTo(10), /timers/i)
})

test('Math.random is seeded: same seed, same sequence', () => {
  const a = install(7)
  const b = install(7)
  const c = install(8)
  const seq = (w) => Array.from({ length: 5 }, () => w.Math.random())
  const first = seq(a)
  assert.deepEqual(first, seq(b))
  assert.notDeepEqual(first, seq(c))
  assert.ok(first.every(v => v >= 0 && v < 1))
})

test('createRandom gives a fresh seeded generator', () => {
  const r1 = createRandom(99)
  const r2 = createRandom(99)
  const values = Array.from({ length: 1000 }, () => r1())
  assert.deepEqual(values.slice(0, 10), Array.from({ length: 10 }, () => r2()))
  assert.ok(values.every(v => v >= 0 && v < 1))
  assert.ok(new Set(values).size > 990)
})

test('the shim still works when rebuilt from its source text (as in the page)', () => {
  // The page declares both functions as globals, exactly like this
  const rebuilt = new Function(`${createRandom.toString()}\nreturn (${installVirtualTime.toString()})`)()
  const win = fakeWindow()
  rebuilt(win, 3)
  win.__virtualTime.advanceTo(40)
  assert.equal(win.performance.now(), 40)
})
