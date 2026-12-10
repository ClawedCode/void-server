const path = require('path')
const { HttpError } = require('./http-error')

const isSafeId = (id, max = 80) =>
  typeof id === 'string' && new RegExp(`^[A-Za-z0-9_-]{1,${max}}$`).test(id)

const assertSafeId = (id, label = 'id') => {
  if (!isSafeId(id)) throw new HttpError(400, `Invalid ${label}`)
  return id
}

const resolveInside = (baseDir, ...segments) => {
  const base = path.resolve(baseDir)
  const target = path.resolve(base, ...segments)
  if (target !== base && !target.startsWith(base + path.sep)) {
    throw new HttpError(400, 'Path escapes data directory')
  }
  return target
}

module.exports = { isSafeId, assertSafeId, resolveInside }
