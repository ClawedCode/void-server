// Runs core, plugin and workspace package unit tests with node --test; tolerates a missing plugin tests dir. --coverage adds coverage.
const { spawn } = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { checkCleanTree } = require('./lib/clean-tree')
const { withoutGitLocation } = require('./lib/git-env')
const { missingFileReports, stalledFiles } = require('./lib/test-file-reporter')

const root = path.join(__dirname, '..')
// Every in-tree plugin's tests/ directory (user-installed plugins live in data/plugins/, not here)
const pluginTestDirs = () => fs.readdirSync(path.join(root, 'plugins'))
  .filter(name => name.startsWith('void-plugin-'))
  .map(name => `plugins/${name}/tests`)
// Every workspace package's tests/ directory (packages/<name>/tests)
const packageTestDirs = () => fs.readdirSync(path.join(root, 'packages'), { withFileTypes: true })
  .filter(entry => entry.isDirectory())
  .map(entry => `packages/${entry.name}/tests`)
const dirs = ['tests/unit', 'server', ...pluginTestDirs(), ...packageTestDirs()]

// Unit tests never reach a real Neo4j, model server, IPFS node or relay hub, whatever the shell exports:
// they get endpoints that refuse connections (port 9), and federation never starts by itself. Tests
// that need one of these inject a fake.
const OFFLINE = {
  NEO4J_URI: 'bolt://127.0.0.1:9',
  OLLAMA_URL: 'http://127.0.0.1:9',
  IPFS_API_URL: 'http://127.0.0.1:9',
  RELAY_URL: 'http://127.0.0.1:9',
  FEDERATION_AUTOSTART: 'false'
}

// Tests never write to the real data/ directory (it holds the owner key, wallets and the audit log):
// unless VOID_DATA_DIR is already set, every test process gets <tmpRoot>/data.
// Tests never inherit a git hook's GIT_DIR, index or work tree either: with those set, a fixture's `git init`
// or `git config` in a temporary directory would act on this repository.
const unitTestEnv = (baseEnv, tmpRoot) => ({
  ...withoutGitLocation(baseEnv),
  ...(tmpRoot ? { VOID_DATA_DIR: path.join(tmpRoot, 'data') } : {}),
  ...OFFLINE
})

const findTestFiles = () => {
  const files = []
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) { if (entry.name !== 'node_modules') walk(full) }
      else if (entry.name.endsWith('.test.js')) files.push(full)
    }
  }
  dirs.map(d => path.join(root, d)).filter(fs.existsSync).forEach(walk)
  return files
}

// Before v24.18.0 / v26.2.0 (and on every Node 22 so far) the `--test` runner can misread a child's
// stdout when a pipe chunk ends inside a frame header, failing a random file with "Unable to
// deserialize cloned data" (nodejs/node#62704). CI and the Docker image get the latest Node 24, which has the fix.
const runnerHasFrameFix = ([major, minor]) => major === 24 ? minor >= 18 : major === 26 ? minor >= 2 : major > 26

// --coverage: Node's built-in coverage, a text table in the terminal plus coverage/unit/lcov.info.
// Test files, test helpers and dependencies are left out of the numbers.
const COVERAGE_ARGS = [
  '--experimental-test-coverage',
  '--test-coverage-exclude=**/*.test.js',
  '--test-coverage-exclude=tests/**',
  '--test-coverage-exclude=plugins/*/tests/**',
  '--test-coverage-exclude=packages/*/tests/**',
  '--test-coverage-exclude=**/node_modules/**',
  '--test-reporter=lcov', '--test-reporter-destination=coverage/unit/lcov.info'
]

// The spec output on the terminal, plus scripts/lib/test-file-reporter.js writing one line per test file that
// finished to reportFile. A file that registered no tests, or whose process exited before its tests were
// done, is otherwise counted as one passing test and its own tests silently vanish from the totals.
const reporterArgs = (reportFile) => [
  '--test-reporter=spec', '--test-reporter-destination=stdout',
  `--test-reporter=${path.join(__dirname, 'lib', 'test-file-reporter.js')}`, `--test-reporter-destination=${reportFile}`
]

// Fails the run (status 1) when a file did not report its tests; otherwise keeps the runner's status
const checkFileReports = (files, reportFile, status, log = console.error) => {
  const missing = missingFileReports(files, fs.existsSync(reportFile) ? fs.readFileSync(reportFile, 'utf8') : '')
  if (!missing.length) return status
  log(`\n❌ ${missing.length} test file(s) did not report their tests, so the totals above are short:`)
  for (const { file, reason } of missing) log(`  ${path.relative(root, file)}: ${reason}`)
  return 1
}

// A failure must never hang the run, and no test's result may be lost on the way.
// --test-timeout fails a test that never settles, by name (on Node 22 the limit applies to each file as a whole).
// A file can still hang after its tests: an after hook that throws skips the hooks after it, so a server,
// socket or timer they would have closed keeps the file's process, and the whole run, waiting. The runner
// does not use --test-force-exit against that: it ends a file's process the moment its tests are done, before
// the file's last test events have all reached the runner, so under load their results and the file's summary
// are lost now and then (#326). Instead runGuarded watches the reporter's output and stops
// the run, naming the files, when a running file has sent nothing for longer than any single test may take.
// Without force-exit a file's process can still end itself early: a test registered after a clean
// process.exit(0) (say, from a timer) is never reported and goes uncounted, as with node --test itself.
const TEST_TIMEOUT_MS = 120000
const HANG_GUARD_ARGS = [`--test-timeout=${TEST_TIMEOUT_MS}`]
const STALL_MS = TEST_TIMEOUT_MS + 30000

// Runs node --test with args, checking reportFile every pollMs; resolves to the run's status (1 when stopped)
const runGuarded = (args, { reportFile, env, stdio = 'inherit', stallMs = STALL_MS, pollMs = 1000, log = console.error }) => new Promise((resolve) => {
  const child = spawn(process.execPath, args, { stdio, cwd: root, env })
  let stopped = false
  const watch = setInterval(() => {
    const stalled = stalledFiles(fs.existsSync(reportFile) ? fs.readFileSync(reportFile, 'utf8') : '', Date.now(), stallMs)
    if (!stalled.length) return
    stopped = true
    clearInterval(watch)
    log(`\n❌ Stopping the run: ${stalled.length} test file(s) sent nothing for ${Math.round(stallMs / 1000)}s, left running by an open server, socket or timer, or stuck before their tests:`)
    for (const file of stalled) log(`  ${path.relative(root, file)}`)
    child.kill('SIGTERM')
    setTimeout(() => child.kill('SIGKILL'), 10000).unref()
  }, pollMs)
  child.on('close', (code) => {
    clearInterval(watch)
    resolve(stopped || code === null ? 1 : code)
  })
})

const runTests = async (files, env, { coverage = false } = {}) => {
  if (!runnerHasFrameFix(process.versions.node.split('.').map(Number))) {
    console.log(`Note: Node ${process.versions.node}'s test runner can fail a random file with "Unable to deserialize cloned data"; use Node 24.18+ or 26.2+ for reliable runs.\n`)
  }
  if (coverage) fs.mkdirSync(path.join(root, 'coverage', 'unit'), { recursive: true })
  const reportDir = fs.mkdtempSync(path.join(os.tmpdir(), 'void-unit-report-'))
  const reportFile = path.join(reportDir, 'files.jsonl')
  const args = ['--test', ...HANG_GUARD_ARGS, ...reporterArgs(reportFile), ...(coverage ? COVERAGE_ARGS : []), ...files]
  const status = checkFileReports(files, reportFile, await runGuarded(args, { reportFile, env }))
  fs.rmSync(reportDir, { recursive: true, force: true })
  return status
}

const main = async () => {
  const files = findTestFiles()
  if (!files.length) {
    console.log('No unit tests found')
    process.exit(0)
  }

  const tmpRoot = process.env.VOID_DATA_DIR ? null : fs.mkdtempSync(path.join(os.tmpdir(), 'void-unit-'))
  const env = unitTestEnv(process.env, tmpRoot)
  // Fails the run if any test created, changed or deleted a file in the checkout (see scripts/lib/clean-tree.js).
  const coverage = process.argv.includes('--coverage')
  const status = await checkCleanTree(root, () => runTests(files, env, { coverage }), { label: 'unit test run' })
  if (tmpRoot) fs.rmSync(tmpRoot, { recursive: true, force: true })
  process.exit(status)
}

if (require.main === module) main()

module.exports = { unitTestEnv, OFFLINE, HANG_GUARD_ARGS, reporterArgs, checkFileReports, runGuarded }
