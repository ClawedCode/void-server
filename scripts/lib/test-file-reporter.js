// A node --test reporter for scripts/test-unit.js: one JSON line { file, tests } for every test file whose
// process ran to the end and sent its per-file summary. The runner sends that summary when a file's root test
// finishes; a file that registered no tests, or whose process exited before its tests were done (a
// process.exit in the code under test, a killed child), sends none, while the parent still counts the file
// itself as one passing test. missingFileReports compares these lines with the files the run was given.
const path = require('path')

async function * testFileReporter (source) {
  for await (const event of source) {
    if (event.type === 'test:summary' && event.data.file) {
      yield `${JSON.stringify({ file: event.data.file, tests: event.data.counts?.tests ?? 0 })}\n`
    }
  }
}

// -> [{ file, reason }] for each file that sent no summary or counted no tests. reportText is the
// reporter's output; files are the paths the run was given.
const missingFileReports = (files, reportText) => {
  const counts = new Map()
  for (const line of String(reportText).split('\n')) {
    if (!line.trim()) continue
    const { file, tests } = JSON.parse(line)
    counts.set(path.resolve(file), (counts.get(path.resolve(file)) || 0) + tests)
  }
  return files.flatMap((file) => {
    const tests = counts.get(path.resolve(file))
    if (tests === undefined) return [{ file, reason: 'sent no results: it registered no tests, or its process exited before its tests finished' }]
    if (tests === 0) return [{ file, reason: 'ran no tests' }]
    return []
  })
}

module.exports = testFileReporter
module.exports.missingFileReports = missingFileReports
