// Deterministic clock for scheduler tests: now(), setTimer/clearTimer and advance(ms), which fires
// due timers in time order and lets async work settle (via `settle`) after each one.
const createFakeClock = (start, { settle = () => new Promise(resolve => setImmediate(resolve)) } = {}) => {
  let t = start
  let seq = 0
  const timers = new Map()
  const delays = []

  const clock = {
    settle,
    delays,
    now: () => t,
    setTimer: (fn, ms) => {
      const id = ++seq
      delays.push(ms)
      timers.set(id, { at: t + Math.max(0, ms), fn, seq: id })
      return id
    },
    clearTimer: (id) => { timers.delete(id) },
    pending: () => timers.size,
    // Runs every timer due within the next `ms`, in order, then sets the time to now + ms.
    advance: async (ms) => {
      const end = t + ms
      await clock.settle()
      for (;;) {
        const [next] = [...timers.entries()].sort(([, a], [, b]) => a.at - b.at || a.seq - b.seq)
        if (!next || next[1].at > end) break
        timers.delete(next[0])
        t = next[1].at
        next[1].fn()
        await clock.settle()
      }
      t = end
      await clock.settle()
    }
  }
  return clock
}

module.exports = { createFakeClock }
