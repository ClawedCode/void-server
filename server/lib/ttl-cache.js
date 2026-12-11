// In-memory cache with a time-to-live per entry and an optional size cap (the oldest entry goes
// first). getOrSet(key, ttlMs, load) returns the cached value or runs load() once for all concurrent
// callers of that key; a rejected load is not cached. ttlMs may be a function of the loaded value,
// and a ttl of 0 or less stores nothing (for results that should be retried, such as "not found").
// delete() and clear() also discard loads still running, so a stale result is never stored.
const createTtlCache = ({ maxSize = Infinity, now = Date.now } = {}) => {
  const entries = new Map() // key -> { value, expiresAt }, oldest first
  const loading = new Map() // key -> promise of a running load

  const set = (key, value, ttlMs) => {
    entries.delete(key)
    if (!(ttlMs > 0)) return
    entries.set(key, { value, expiresAt: now() + ttlMs })
    while (entries.size > maxSize) entries.delete(entries.keys().next().value)
  }

  const remove = (key) => {
    entries.delete(key)
    loading.delete(key)
  }

  const clear = () => {
    entries.clear()
    loading.clear()
  }

  const getOrSet = (key, ttlMs, load) => {
    const hit = entries.get(key)
    if (hit && now() < hit.expiresAt) return Promise.resolve(hit.value)
    entries.delete(key)
    if (loading.has(key)) return loading.get(key)
    const settle = () => {
      const current = loading.get(key) === run
      if (current) loading.delete(key)
      return current
    }
    const run = Promise.resolve()
      .then(load)
      .then((value) => {
        if (settle()) set(key, value, typeof ttlMs === 'function' ? ttlMs(value) : ttlMs)
        return value
      }, (err) => {
        settle()
        throw err
      })
    loading.set(key, run)
    return run
  }

  return { getOrSet, delete: remove, clear }
}

module.exports = { createTtlCache }
