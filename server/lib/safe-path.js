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

// An existing entry inside baseDir, named relative to it (or absolute inside it). Symlinks must not lead
// out of it. Resolves to the real path; 400 for a path outside or of the wrong kind, 404 when missing.
const resolveDataEntry = (kind) => async (baseDir, requested, label = 'path') => {
  if (typeof requested !== 'string' || !requested.trim()) throw new HttpError(400, `${label} must be a non-empty string`)
  const candidate = resolveInside(baseDir, requested)
  const real = await fsp.realpath(candidate).catch(() => { throw new HttpError(404, `${kind === 'file' ? 'File' : 'Directory'} not found`) })
  if (!isInside(await fsp.realpath(baseDir), real)) throw new HttpError(400, 'Path escapes data directory')
  const stats = await fsp.stat(real)
  if (kind === 'file' ? !stats.isFile() : !stats.isDirectory()) throw new HttpError(400, `${label} must name a ${kind}`)
  return real
}

const resolveDataFile = resolveDataEntry('file')
const resolveDataDir = resolveDataEntry('directory')

module.exports = { isSafeId, assertSafeId, resolveInside, isInside, resolveDataFile, resolveDataDir }
