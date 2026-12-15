// Crash-safe JSON files: a write goes to a temp file in the same directory, is fsynced, then renamed
// over the target, so a reader (or a restart after a crash) sees the old file or the new one.
'use strict'

const fs = require('fs')
const path = require('path')

let counter = 0

/** The parsed file, or `fallback` when it does not exist. A file that is not JSON throws. */
function readJsonFile(file, fallback = null) {
  if (!fs.existsSync(file)) return fallback
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

/** Write `data` as indented JSON through a temp file, fsync and rename. `mode` 0o600 for secrets. */
function writeJsonFile(file, data, { mode } = {}) {
  const text = `${JSON.stringify(data, null, 2)}\n`
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.${counter++}.tmp`
  try {
    fs.writeFileSync(tmp, text, { mode: mode ?? 0o644 })
    const fd = fs.openSync(tmp, 'r+')
    try { fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
    if (mode !== undefined) fs.chmodSync(tmp, mode) // writeFileSync's mode is masked by umask
    fs.renameSync(tmp, file)
  } catch (err) {
    fs.rmSync(tmp, { force: true })
    throw err
  }
}

module.exports = { readJsonFile, writeJsonFile }
