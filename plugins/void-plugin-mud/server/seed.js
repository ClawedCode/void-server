// One-time seeding: copy starter content into the data dir without touching user files.
const fs = require('fs')
const path = require('path')

const fsp = fs.promises

// Relative paths ('/'-separated) of every file under dir
const listFiles = async (dir, prefix = '') => {
  const entries = await fsp.readdir(dir, { withFileTypes: true })
  const nested = await Promise.all(entries.map(entry => {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name
    return entry.isDirectory() ? listFiles(path.join(dir, entry.name), rel) : [rel]
  }))
  return nested.flat()
}

// Copies src to dest unless dest exists (COPYFILE_EXCL makes the check atomic); true when copied
const copyIfAbsent = async (src, dest) => {
  await fsp.mkdir(path.dirname(dest), { recursive: true })
  return fsp.copyFile(src, dest, fs.constants.COPYFILE_EXCL).then(
    () => true,
    (err) => { if (err.code === 'EEXIST') return false; throw err }
  )
}

const MARKER_FILE = '.starter-seeded.json'

// Starter paths already handled on an earlier load (missing marker = none)
const readMarker = async (file) => {
  const text = await fsp.readFile(file, 'utf8').catch(err => {
    if (err.code === 'ENOENT') return null
    throw err
  })
  return text === null ? [] : JSON.parse(text).seeded
}

// Write-then-rename so a crash never leaves a half-written marker
const writeMarker = async (file, seeded) => {
  const tmp = `${file}.${process.pid}.tmp`
  await fsp.writeFile(tmp, JSON.stringify({ seeded }, null, 2) + '\n')
  await fsp.rename(tmp, file)
}

/**
 * Copy each file under starterDir to the same relative path under dirs.root, once:
 * only when the target is absent and the path is not yet listed in the seed marker,
 * so files the user deleted stay deleted and starter files added later arrive once.
 * Every starter path seen (copied or already present) is recorded in the marker.
 * Resolves with the newly copied relative paths.
 */
const seedIfEmpty = async (dirs, starterDir) => {
  const markerFile = path.join(dirs.root, MARKER_FILE)
  const seeded = await readMarker(markerFile)
  const pending = (await listFiles(starterDir)).filter(rel => !seeded.includes(rel))
  if (!pending.length) return []

  const copied = []
  for (const rel of pending) {
    if (await copyIfAbsent(path.join(starterDir, rel), path.join(dirs.root, rel))) copied.push(rel)
  }
  await writeMarker(markerFile, [...seeded, ...pending])
  return copied
}

module.exports = { seedIfEmpty, MARKER_FILE }
