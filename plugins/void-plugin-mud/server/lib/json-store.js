// The plugin's persistence and error helpers: a thin adapter over the core helpers in ctx.lib (crash-safe
// writes, per-key locks, HttpError, assertSafeId). The plugin entry binds ctx.lib once with useCore before
// anything runs; modules import these names at load time and each call looks the core helper up.
let core = null

const useCore = (lib) => { core = lib }

const lib = () => {
  if (!core) throw new Error('void-plugin-mud: core helpers are not bound; the plugin entry calls useCore(ctx.lib)')
  return core
}

// `new HttpError(status, message)` builds ctx.lib.HttpError (a constructor that returns an object yields it)
function HttpError (status, message) {
  return new (lib().HttpError)(status, message)
}

const assertSafeId = (id, label) => lib().assertSafeId(id, label)
const readJson = (file, fallback) => lib().readJson(file, fallback)
const writeJsonAtomic = (file, data) => lib().writeJsonAtomic(file, data)
const writeFileAtomic = (file, contents) => lib().writeFileAtomic(file, contents)

// Keys held by an exclusive caller
const busy = new Set()

/**
 * Run fn once earlier holders of `key` have finished (FIFO). With { exclusive: true } a caller that
 * finds the key held by another exclusive caller is rejected with 409 instead of queueing.
 */
const withLock = (key, fn, { exclusive = false } = {}) => {
  if (!exclusive) return lib().withLock(key, fn)
  if (busy.has(key)) return Promise.reject(new HttpError(409, 'Game is busy'))
  busy.add(key)
  // The key is released before the caller resumes
  return lib().withLock(key, fn).finally(() => busy.delete(key))
}

// True while an exclusive caller holds `key`
const isLocked = (key) => busy.has(key)

// Serialized read-modify-write: fn receives the parsed file and returns [nextData, result]
const updateJson = async (file, fallback, fn) => {
  let result
  await lib().updateJson(file, fallback, async (current) => {
    const [next, value] = await fn(current)
    result = value
    return next
  })
  return result
}

module.exports = { useCore, HttpError, assertSafeId, readJson, writeJsonAtomic, writeFileAtomic, withLock, isLocked, updateJson }
