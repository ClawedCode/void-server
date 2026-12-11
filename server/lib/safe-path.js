const fsp = require('fs').promises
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

// A regular file inside baseDir, named relative to it (or absolute inside it). Symlinks must not lead
// out of it. Resolves to the real path; 400 for a path outside or not a file, 404 when missing.
const resolveDataFile = async (baseDir, requested, label = 'path') => {
  if (typeof requested !== 'string' || !requested.trim()) throw new HttpError(400, `${label} must be a non-empty string`)
  const candidate = resolveInside(baseDir, requested)
  const real = await fsp.realpath(candidate).catch(() => { throw new HttpError(404, 'File not found') })
  if (!isInside(await fsp.realpath(baseDir), real)) throw new HttpError(400, 'Path escapes data directory')
  if (!(await fsp.stat(real)).isFile()) throw new HttpError(400, `${label} must name a file`)
  return real
}

module.exports = { isSafeId, assertSafeId, resolveInside, isInside, resolveDataFile }
