const path = require('path')
const { HttpError } = require('./http-error')

const isSafeId = (id, max = 80) =>
  typeof id === 'string' && new RegExp(`^[A-Za-z0-9_-]{1,${max}}$`).test(id)

const assertSafeId = (id, label = 'id') => {
  if (!isSafeId(id)) throw new HttpError(400, `Invalid ${label}`)
  return id
}

// True when target (resolved) is baseDir itself or lies below it. Never throws.
const isInside = (baseDir, target) => {
  const base = path.resolve(baseDir)
  const resolved = path.resolve(base, target)
  return resolved === base || resolved.startsWith(base + path.sep)
}

const resolveInside = (baseDir, ...segments) => {
  const base = path.resolve(baseDir)
  const target = path.resolve(base, ...segments)
  if (!isInside(base, target)) {
    throw new HttpError(400, 'Path escapes data directory')
  }
  return target
}

module.exports = { isSafeId, assertSafeId, resolveInside, isInside }
