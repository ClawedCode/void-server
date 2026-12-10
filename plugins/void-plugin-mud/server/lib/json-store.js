// Small JSON persistence helpers: atomic writes and per-key locks.
const fs = require('fs')
const path = require('path')

const fsp = fs.promises

class HttpError extends Error {
  constructor(status, message) {
    super(message)
    this.name = 'HttpError'
    this.status = status
  }
}

const ID_PATTERN = /^[A-Za-z0-9_-]{1,80}$/

// Same contract as ctx.lib.assertSafeId
const assertSafeId = (id, label = 'id') => {
  if (typeof id !== 'string' || !ID_PATTERN.test(id)) throw new HttpError(400, `Invalid ${label}`)
  return id
}

// Parsed file contents, or fallback when the file does not exist
const readJson = async (file, fallback) => {
  const text = await fsp.readFile(file, 'utf8').catch(err => {
    if (err.code === 'ENOENT' && fallback !== undefined) return null
    throw err
  })
  return text === null ? fallback : JSON.parse(text)
}

// Latest holder per key; removed (before its caller resumes) once the chain goes idle
const chains = new Map()

/**
 * Run fn once earlier holders of `key` have finished (FIFO). With
 * { exclusive: true } a caller that finds the key held is rejected with 409
 * instead of queueing.
 */
const withLock = (key, fn, { exclusive = false } = {}) => {
  const previous = chains.get(key)
  if (exclusive && previous) return Promise.reject(new HttpError(409, 'Game is busy'))
  const done = (previous ? previous.catch(() => {}) : Promise.resolve())
    .then(fn)
    .finally(() => { if (chains.get(key) === done) chains.delete(key) })
  chains.set(key, done)
  return done
}

// True while some caller holds (or queues on) `key`
const isLocked = (key) => chains.has(key)

let tmpCounter = 0

// Write-then-rename under a per-file lock so readers never see a partial file
const writeJsonAtomic = (file, data) => withLock(`write:${file}`, async () => {
  await fsp.mkdir(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.${tmpCounter++}.tmp`
  await fsp.writeFile(tmp, JSON.stringify(data, null, 2) + '\n')
  await fsp.rename(tmp, file)
})

// Serialized read-modify-write: fn receives the parsed file and returns [nextData, result]
const updateJson = (file, fallback, fn) => withLock(`update:${file}`, async () => {
  const [next, result] = await fn(await readJson(file, fallback))
  await writeJsonAtomic(file, next)
  return result
})

module.exports = { HttpError, assertSafeId, readJson, writeJsonAtomic, withLock, isLocked, updateJson }
