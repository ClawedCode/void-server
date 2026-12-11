// In-flight request coalescing: while a call for a key is running, later calls with the same key get
// the same promise instead of starting another run. The key is forgotten once the run settles, so a
// rejection is never kept and the next call runs fresh. keyFn receives the call's arguments.
const coalesce = (keyFn, fn) => {
  const pending = new Map()
  return (...args) => {
    const key = keyFn(...args)
    if (pending.has(key)) return pending.get(key)
    const run = Promise.resolve()
      .then(() => fn(...args))
      .finally(() => { if (pending.get(key) === run) pending.delete(key) })
    pending.set(key, run)
    return run
  }
}

module.exports = { coalesce }
