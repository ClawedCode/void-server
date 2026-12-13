// A node --test reporter for scripts/test-unit.js. It writes one JSON line per fact the runner needs:
//   { type: 'summary', file, tests }  a test file's process ran to the end and sent its per-file summary
//   { type: 'exit', file }            a test file's process has exited (the runner's own entry for the file ended)
//   { type: 'active', file, at }      a test file is running and just sent an event (at most once a second per file)
// A file that registered no tests, or whose process exited before its tests were done (a process.exit in the
// code under test, a killed child), sends no summary, while the parent still counts the file itself as one
// passing test: missingFileReports compares the summaries with the files the run was given. stalledFiles names
// the files that are still running but have sent nothing for a while, so the runner can stop a run that hangs.
const fs = require('fs')
const path = require('path')

const ACTIVE_EVERY_MS = 1000

// The runner's own entry for a whole file is named after the file's path, as it was passed on the command line
const isFileEntry = (data) => data.nesting === 0 && typeof data.name === 'string' && typeof data.file === 'string' &&
  path.resolve(data.name) === path.resolve(data.file)

async function * testFileReporter (source) {
  const lastActive = new Map()
  for await (const { type, data } of source) {
    if (!data?.file) continue
    if (type === 'test:summary') {
      yield `${JSON.stringify({ type: 'summary', file: data.file, tests: data.counts?.tests ?? 0 })}\n`
    } else if (type === 'test:complete' && isFileEntry(data)) {
      yield `${JSON.stringify({ type: 'exit', file: data.file })}\n`
    } else {
      const at = Date.now()
      if (at - (lastActive.get(data.file) ?? -Infinity) < ACTIVE_EVERY_MS) continue
      lastActive.set(data.file, at)
      yield `${JSON.stringify({ type: 'active', file: data.file, at })}\n`
    }
  }
}

// One key per file: a test's own events can name the file by its real path (say /private/var/... on macOS)
// while the runner's entry for the file keeps the path it was given (/var/...)
const keys = new Map()
const fileKey = (file) => {
  if (!keys.has(file)) keys.set(file, fs.existsSync(file) ? fs.realpathSync(file) : path.resolve(file))
  return keys.get(file)
}

// Every complete line: each one ends with a newline, so a line still being written is left out
const entries = (reportText) => String(reportText).split('\n').slice(0, -1).filter(line => line.trim()).map(line => JSON.parse(line))

// -> [{ file, reason }] for each file that sent no summary or counted no tests. reportText is the
// reporter's output; files are the paths the run was given.
const missingFileReports = (files, reportText) => {
  const counts = new Map()
  for (const { type, file, tests } of entries(reportText)) {
    if (type === 'summary') counts.set(fileKey(file), (counts.get(fileKey(file)) || 0) + tests)
  }
  return files.flatMap((file) => {
    const tests = counts.get(fileKey(file))
    if (tests === undefined) return [{ file, reason: 'sent no results: it registered no tests, or its process exited before its tests finished' }]
    if (tests === 0) return [{ file, reason: 'ran no tests' }]
    return []
  })
}

// -> the files (real paths) whose process is still running but sent no event for idleMs before now.
// An exited file stays exited (the runner's pass or fail for the file itself comes after its exit).
const stalledFiles = (reportText, now, idleMs) => {
  const lastActive = new Map()
  for (const { type, file, at } of entries(reportText)) {
    const key = fileKey(file)
    if (type === 'exit') lastActive.set(key, null)
    else if (type === 'active' && lastActive.get(key) !== null) lastActive.set(key, at)
  }
  return [...lastActive].filter(([, at]) => at !== null && now - at > idleMs).map(([file]) => file)
}

module.exports = testFileReporter
module.exports.missingFileReports = missingFileReports
module.exports.stalledFiles = stalledFiles
