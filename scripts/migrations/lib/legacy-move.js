// Helpers for the migrations that move pre-v0.8 data into the data directory. Both copy first and
// delete the source afterwards, and never overwrite: when the target already exists the source is
// left where it is, so running them again (or on a current layout) changes nothing.
const fs = require('fs')
const path = require('path')

// Moves one file or directory from `from` to `to` unless `to` exists. Returns true when moved.
const moveIfAbsent = (from, to) => {
  if (!fs.existsSync(from) || fs.existsSync(to)) return false
  if (fs.statSync(from).isDirectory()) {
    fs.cpSync(from, to, { recursive: true })
    fs.rmSync(from, { recursive: true })
  } else {
    fs.copyFileSync(from, to)
    fs.unlinkSync(from)
  }
  return true
}

// Moves every entry of fromDir into toDir (created when needed) that toDir does not have yet.
// Returns the number of entries moved.
const moveEntriesIfAbsent = (fromDir, toDir) => {
  if (!fs.existsSync(fromDir)) return 0
  fs.mkdirSync(toDir, { recursive: true })
  return fs.readdirSync(fromDir)
    .filter(entry => moveIfAbsent(path.join(fromDir, entry), path.join(toDir, entry)))
    .length
}

module.exports = { moveIfAbsent, moveEntriesIfAbsent }
