// Crash-safe JSON persistence. Writes go to a temp file in the same directory, are fsynced, then
// renamed over the target, so a reader (or a restart after a crash) sees the old file or the new one,
// never a half-written one. Async writes to the same file are queued (FIFO) so they never interleave,
// and updateJson serializes read-modify-write cycles. Exposed to plugins as ctx.lib.
const fs = require('fs')
const path = require('path')

const fsp = fs.promises
const chains = new Map()
let counter = 0

// Runs fn after earlier holders of `key` finish (FIFO); the chain entry is dropped once idle.
const withLock = (key, fn) => {
  const previous = chains.get(key)
  const done = (previous ? previous.catch(() => {}) : Promise.resolve())
    .then(fn)
    .finally(() => { if (chains.get(key) === done) chains.delete(key) })
  chains.set(key, done)
  return done
}

const serialize = (data) => `${JSON.stringify(data, null, 2)}\n`
const tempName = (file) => `${file}.${process.pid}.${counter++}.tmp`

const readJson = async (file, fallback) => {
  const text = await fsp.readFile(file, 'utf8').catch((err) => {
    if (err.code === 'ENOENT' && fallback !== undefined) return null
    throw err
  })
  return text === null ? fallback : JSON.parse(text)
}

const readJsonSync = (file, fallback) => {
  if (fallback !== undefined && !fs.existsSync(file)) return fallback
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

// Writes bytes or text through a temp file, fsync and rename. A failed write removes the temp file.
const writeRaw = async (file, contents, { mode } = {}) => {
  await fsp.mkdir(path.dirname(file), { recursive: true })
  const tmp = tempName(file)
  const write = async () => {
    await fsp.writeFile(tmp, contents, { mode: mode ?? 0o644 })
    const handle = await fsp.open(tmp, 'r+')
    await handle.sync().finally(() => handle.close())
    if (mode !== undefined) await fsp.chmod(tmp, mode) // writeFile's mode is masked by umask
    await fsp.rename(tmp, file)
  }
  await write().catch(async (err) => {
    await fsp.rm(tmp, { force: true })
    throw err
  })
}

// serialize throws (e.g. circular data) before anything touches disk
const writeNow = (file, data, options) => writeRaw(file, serialize(data), options)

const writeJsonAtomic = (file, data, options) => withLock(path.resolve(file), () => writeNow(file, data, options))

// The same crash-safe write for a Buffer (an image, say).
const writeFileAtomic = (file, contents, options) => withLock(path.resolve(file), () => writeRaw(file, contents, options))

const writeJsonAtomicSync = (file, data, { mode } = {}) => {
  const text = serialize(data)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = tempName(file)
  fs.writeFileSync(tmp, text, { mode: mode ?? 0o644 })
  const fd = fs.openSync(tmp, 'r+')
  fs.fsyncSync(fd)
  fs.closeSync(fd)
  if (mode !== undefined) fs.chmodSync(tmp, mode)
  fs.renameSync(tmp, file)
}

// Serialized read-modify-write: fn(current) returns the next value (sync or async).
const updateJson = (file, fallback, fn, options) => withLock(`update:${path.resolve(file)}`, async () => {
  const next = await fn(await readJson(file, fallback))
  await writeJsonAtomic(file, next, options)
  return next
})

module.exports = { readJson, readJsonSync, writeJsonAtomic, writeJsonAtomicSync, writeFileAtomic, updateJson, withLock }
