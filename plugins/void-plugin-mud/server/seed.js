// First-run seeding: copy starter content into the data dir without touching user files.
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

/**
 * Copy each file under starterDir to the same relative path under dirs.root,
 * only when the target is absent. Resolves with the copied relative paths.
 */
const seedIfEmpty = async (dirs, starterDir) => {
  const files = await listFiles(starterDir)
  const copied = []
  for (const rel of files) {
    if (await copyIfAbsent(path.join(starterDir, rel), path.join(dirs.root, rel))) copied.push(rel)
  }
  return copied
}

module.exports = { seedIfEmpty }
