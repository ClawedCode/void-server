// A node --test reporter for scripts/test-unit.js. It writes one JSON line per fact the runner needs:
//   { type: 'active', file, at }  a running test file made progress: its process or one of its tests started or
//                                 finished (at most one line a second per file)
//   { type: 'exit', file }        a test file's process has exited (the runner's own entry for the file ended)
// and, once the run is over, one line per file:
//   { type: 'file', file, tests, results, unfinished, passed }
//     tests       the count in the file's per-file summary, or null when no summary arrived
//     results     how many of its tests and suites reported a result
//     unfinished  how many of them started but never reported one
//     passed      whether the runner passed the file itself (its process exited 0 and no test failed)
// A file that registered no tests, or whose process exited before its tests were done (a process.exit in the
// code under test, a killed child), is still counted by the parent as one passing test: missingFileReports
// compares these lines with the files the run was given. stalledFiles names the files that are still running
// but have sent nothing for a while, so the runner can stop a run that hangs.
const fs = require('fs')
const path = require('path')

const ACTIVE_EVERY_MS = 1000

// One key per file: a test's own events can name the file by its real path (say /private/var/... on macOS)
// while the runner's entry for the file keeps the path it was given (/var/...)
const keys = new Map()
const fileKey = (file) => {
  if (!keys.has(file)) keys.set(file, fs.existsSync(file) ? fs.realpathSync(file) : path.resolve(file))
  return keys.get(file)
}

// The runner's own entry for a whole file is named after the file's path, as it was passed on the command line
const isFileEntry = (data) => data.nesting === 0 && typeof data.name === 'string' && path.resolve(data.name) === path.resolve(data.file)

// The events that show a file's tests moving. Output (test:stdout, test:stderr) does not: a timer left running
// that keeps printing would otherwise keep a hung file looking busy forever.
const PROGRESS = new Set(['test:dequeue', 'test:start', 'test:pass', 'test:fail', 'test:complete', 'test:summary'])

async function * testFileReporter (source) {
  const files = new Map()
  const fileOf = (file) => {
    const key = fileKey(file)
    if (!files.has(key)) files.set(key, { file: key, tests: null, results: 0, started: 0, passed: false })
    return files.get(key)
  }
  for await (const { type, data } of source) {
    if (typeof data?.file !== 'string' || !PROGRESS.has(type)) continue
    const record = fileOf(data.file)
    if (isFileEntry(data)) {
      // Every file is queued at the start of the run; it is running only once its own process starts (dequeue)
      if (type === 'test:complete') {
        record.passed = data.details?.passed === true
        yield `${JSON.stringify({ type: 'exit', file: data.file })}\n`
      }
      if (type !== 'test:dequeue') continue
    } else if (type === 'test:summary') record.tests = (record.tests ?? 0) + (data.counts?.tests ?? 0)
    else if (type === 'test:dequeue') record.started++
    else if (type === 'test:complete') record.results++
    const at = Date.now()
    if (at - (record.activeAt ?? -Infinity) < ACTIVE_EVERY_MS) continue
    record.activeAt = at
    yield `${JSON.stringify({ type: 'active', file: data.file, at })}\n`
  }
  for (const { started, activeAt: _activeAt, ...record } of files.values()) {
    yield `${JSON.stringify({ type: 'file', ...record, unfinished: Math.max(0, started - record.results) })}\n`
  }
}

// Every complete line: each one ends with a newline, so a line still being written is left out
const entries = (reportText) => String(reportText).split('\n').slice(0, -1).filter(line => line.trim()).map(line => JSON.parse(line))

// Why a file's tests are missing from the totals, or null when they are all there. A file whose summary did
// not arrive still counts when every test it started reported a result and the runner passed it: a summary
// is the file's last event, the one most likely to be lost on the way, and its results are already counted.
const missingReason = (record) => {
  if (!record || (record.tests === null && record.results === 0)) return 'sent no results: it registered no tests, or its process exited before its tests finished'
  if (record.tests === 0) return 'ran no tests'
  if (record.tests > 0) return null
  if (record.unfinished > 0) return `exited before its tests finished: ${record.unfinished} test(s) started and never reported a result`
  return record.passed ? null : 'failed before sending its summary'
}

// -> [{ file, reason }] for each file whose tests are missing from the totals. reportText is the
// reporter's output; files are the paths the run was given.
const missingFileReports = (files, reportText) => {
  const records = new Map(entries(reportText).filter(e => e.type === 'file').map(e => [fileKey(e.file), e]))
  return files.flatMap((file) => {
    const reason = missingReason(records.get(fileKey(file)))
    return reason ? [{ file, reason }] : []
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
