// The Strudel render's event plan (planStrudelEvents in server/lib/audio-render/strudel/page-runtime.js):
// which events of the first durationSec seconds are played, and when, with the tempo followed the way
// Strudel's scheduler follows it live. Plain Node with stand-in patterns; the real build is exercised in
// audio-strudel-e2e.test.js when VOID_TEST_STRUDEL_BUILD is set.
const test = require('node:test')
const assert = require('node:assert/strict')
const { planStrudelEvents } = require('../../server/lib/audio-render/strudel/page-runtime')

// A pattern of `perCycle` evenly spaced events per cycle; value(cycle, i) is each event's value. Events
// whose whole starts before the queried arc come back as fragments without an onset, as Strudel's do.
const pattern = ({ perCycle = 1, length = 1 / perCycle, value = () => ({ s: 'x' }) } = {}) => {
  const queries = []
  return {
    queries,
    queryArc (begin, end, state) {
      queries.push({ begin, end, cps: state._cps })
      const haps = []
      for (let cycle = Math.floor(begin) - 1; cycle < Math.ceil(end); cycle++) {
        for (let i = 0; i < perCycle; i++) {
          const start = cycle + i / perCycle
          if (start + length <= begin || start >= end) continue
          haps.push({
            value: value(cycle, i),
            duration: length,
            whole: { begin: { valueOf: () => start } },
            hasOnset: () => start >= begin
          })
        }
      }
      // Strudel does not promise an order
      return haps.reverse()
    }
  }
}

const LIMITS = { maxEvents: 1000, maxCycles: 1000 }
const times = (events) => events.map(e => +e.time.toFixed(6))

test('a steady tempo plays every onset of the first durationSec seconds, in time order', () => {
  const p = pattern({ perCycle: 2, length: 0.75 })
  const events = planStrudelEvents(p, { cps: 0.5, durationSec: 5, ...LIMITS })
  assert.deepEqual(times(events), [0, 1, 2, 3, 4])
  assert.deepEqual(events.map(e => e.cycle), [0, 0.5, 1, 1.5, 2])
  assert.ok(events.every(e => e.cps === 0.5))
  // Cycle by cycle at the tempo in effect; nothing past the end is queried
  assert.deepEqual(p.queries, [{ begin: 0, end: 1, cps: 0.5 }, { begin: 1, end: 2, cps: 0.5 }, { begin: 2, end: 3, cps: 0.5 }])
})

test('an event carrying cps changes the tempo from its onset on, as the live scheduler does', () => {
  // .cps("<1 2>"): cycle 0 at 1 cps (1 s), cycle 1 at 2 cps (0.5 s), cycle 2 at 1 cps, ...
  const p = pattern({ value: (cycle) => ({ s: 'x', cps: cycle % 2 ? 2 : 1 }) })
  const events = planStrudelEvents(p, { cps: 1, durationSec: 4, ...LIMITS })
  assert.deepEqual(times(events), [0, 1, 1.5, 2.5, 3])
  assert.deepEqual(events.map(e => e.cps), [1, 2, 1, 2, 1])
  assert.deepEqual(p.queries.map(q => q.cps), [1, 1, 2, 1, 2])
})

test('a change mid-cycle moves the rest of that cycle', () => {
  // Four events a cycle; the third of cycle 0 doubles the tempo
  const p = pattern({ perCycle: 4, value: (cycle, i) => (cycle === 0 && i === 2 ? { n: i, cps: 2 } : { n: i }) })
  const events = planStrudelEvents(p, { cps: 1, durationSec: 1.5, ...LIMITS })
  // 0, 0.25, 0.5 at 1 cps; then 0.125 s per quarter cycle
  assert.deepEqual(times(events), [0, 0.25, 0.5, 0.625, 0.75, 0.875, 1, 1.125, 1.25, 1.375])
  assert.equal(events[2].cps, 2)
  assert.equal(events[1].cps, 1)
})

test('at one onset the tempo change goes first, so every event there plays at the new tempo', () => {
  const p = {
    queryArc (begin) {
      const at = begin
      const hap = (value) => ({ value, duration: 1, whole: { begin: { valueOf: () => at } }, hasOnset: () => true })
      return [hap({ s: 'a' }), hap({ s: 'b', cps: begin === 1 ? 4 : 1 })]
    }
  }
  const events = planStrudelEvents(p, { cps: 1, durationSec: 1.6, ...LIMITS })
  assert.deepEqual(events.map(e => [e.hap.value.s, e.time, e.cps]), [['b', 0, 1], ['a', 0, 1], ['b', 1, 4], ['a', 1, 4], ['b', 1.25, 1], ['a', 1.25, 1]])
})

test('a pattern without events, and values that are not objects, plan nothing or keep the tempo', () => {
  assert.deepEqual(planStrudelEvents({ queryArc: () => [] }, { cps: 2, durationSec: 3, ...LIMITS }), [])
  const p = pattern({ value: () => 60 })
  assert.deepEqual(times(planStrudelEvents(p, { cps: 0.5, durationSec: 4, ...LIMITS })), [0, 2])
})

test('limits and bad tempos are errors that say what to change', () => {
  assert.throws(() => planStrudelEvents(pattern({ perCycle: 8 }), { cps: 1, durationSec: 10, maxEvents: 20, maxCycles: 100 }), /more than 20 events in 10 s/)
  assert.throws(() => planStrudelEvents({ queryArc: () => [] }, { cps: 1000, durationSec: 10, maxEvents: 20, maxCycles: 100 }), /more than 100 cycles in 10 s/)
  assert.throws(() => planStrudelEvents(pattern(), { cps: 0, durationSec: 1, ...LIMITS }), /positive number of cycles per second, not 0$/)
  const stops = pattern({ value: (cycle) => ({ cps: cycle === 2 ? -1 : 1 }) })
  assert.throws(() => planStrudelEvents(stops, { cps: 1, durationSec: 5, ...LIMITS }), /not -1 \(at cycle 2\)/)
  const text = pattern({ value: () => ({ cps: 'fast' }) })
  assert.throws(() => planStrudelEvents(text, { cps: 1, durationSec: 5, ...LIMITS }), /not fast \(at cycle 0\)/)
})
