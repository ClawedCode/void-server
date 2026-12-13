// Unit tests must never reach the owner's real services (a Neo4j, model server or IPFS node running on
// this machine): the runner points every endpoint at a port that refuses connections, whatever the shell
// exports, and gives each run a throwaway data dir. A failing test can never hang the run.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')
const { spawnSync } = require('child_process')
const { unitTestEnv, HANG_GUARD_ARGS, reporterArgs, checkFileReports, runGuarded } = require('../../scripts/test-unit')
const { missingFileReports, stalledFiles } = require('../../scripts/lib/test-file-reporter')
const { tmpDir } = require('./helpers/tmp-dir')

test('the unit runner environment points Neo4j, Ollama, IPFS and the relay hub at a refused port', () => {
  const env = unitTestEnv({ NEO4J_URI: 'bolt://localhost:7687', OLLAMA_URL: 'http://localhost:11434', IPFS_API_URL: 'http://localhost:5001', RELAY_URL: 'https://relay.example', FEDERATION_AUTOSTART: 'true', PATH: '/bin' }, '/tmp/x')
  for (const name of ['NEO4J_URI', 'OLLAMA_URL', 'IPFS_API_URL', 'RELAY_URL']) assert.match(env[name], /127\.0\.0\.1:9$/, name)
  assert.equal(env.FEDERATION_AUTOSTART, 'false')
  assert.equal(env.VOID_DATA_DIR, '/tmp/x/data')
  assert.equal(env.PATH, '/bin')
})

test('an explicit VOID_DATA_DIR is kept; the endpoints are still forced offline', () => {
  const env = unitTestEnv({ VOID_DATA_DIR: '/elsewhere', NEO4J_URI: 'bolt://localhost:7687' }, null)
  assert.equal(env.VOID_DATA_DIR, '/elsewhere')
  assert.match(env.NEO4J_URI, /127\.0\.0\.1:9$/)
})

test('the unit runner environment drops a git hook\'s repository, index and work tree', () => {
  const env = unitTestEnv({ PATH: '/bin', GIT_DIR: '/repo/.git', GIT_WORK_TREE: '/repo', GIT_INDEX_FILE: '/repo/.git/index', GIT_COMMON_DIR: '/repo/.git', GIT_PREFIX: 'sub/', GIT_AUTHOR_NAME: 'kept' }, '/tmp/x')
  for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_PREFIX']) assert.equal(name in env, false, name)
  assert.equal(env.GIT_AUTHOR_NAME, 'kept')
  assert.equal(env.PATH, '/bin')
})

// Unset, so a nested runner reports to its own output instead of to this test process
const { NODE_TEST_CONTEXT: _context, ...nestedEnv } = process.env

// Runs files the way scripts/test-unit.js does, with a short stall limit -> { status, output, logged }
const guardedRun = async (dir, files, { stallMs = 120000, args = [] } = {}) => {
  const report = path.join(dir, 'files.jsonl')
  const outFile = path.join(dir, 'out.txt')
  const out = fs.openSync(outFile, 'w')
  const logged = []
  const log = line => logged.push(line)
  const ran = await runGuarded(['--test', ...HANG_GUARD_ARGS, ...args, ...reporterArgs(report), ...files], { reportFile: report, env: nestedEnv, stdio: ['ignore', out, out], stallMs, pollMs: 100, log })
  fs.closeSync(out)
  return { status: checkFileReports(files, report, ran, log), output: fs.readFileSync(outFile, 'utf8'), logged: logged.join('\n') }
}

test('a file left with an open server by a throwing after hook stops the run by name instead of hanging it', async (t) => {
  const dir = tmpDir('unit-runner-hang-', t)
  const file = path.join(dir, 'leak.test.js')
  fs.writeFileSync(file, [
    "const test = require('node:test')",
    "const http = require('http')",
    "test('cleanup that throws', (t) => {",
    '  const server = http.createServer().listen(0)',
    "  t.after(() => { throw new Error('cleanup failed') })",
    '  t.after(() => server.close()) // skipped: the hook before it threw',
    '})'
  ].join('\n'))
  const started = Date.now()
  const { status, output, logged } = await guardedRun(dir, [file], { stallMs: 1500 })
  assert.ok(Date.now() - started < 20000, 'the run was stopped')
  assert.equal(status, 1)
  assert.match(logged, /Stopping the run: 1 test file\(s\) sent nothing for \d+s/)
  assert.match(logged, /leak\.test\.js/)
  assert.match(output, /cleanup that throws/)
})

test('a hung file that keeps printing is still stopped: output is not progress', async (t) => {
  const dir = tmpDir('unit-runner-chatty-', t)
  const file = path.join(dir, 'chatty.test.js')
  fs.writeFileSync(file, [
    "const test = require('node:test')",
    "test('leaves a timer printing', () => { setInterval(() => console.log('tick'), 100) })"
  ].join('\n'))
  const { status, logged } = await guardedRun(dir, [file], { stallMs: 1500 })
  assert.equal(status, 1)
  assert.match(logged, /Stopping the run: 1 test file\(s\)/)
  assert.match(logged, /chatty\.test\.js/)
})

test('a file waiting for its turn is not taken for a stalled one', async (t) => {
  const dir = tmpDir('unit-runner-queued-', t)
  const write = (name, lines) => { const file = path.join(dir, name); fs.writeFileSync(file, lines.join('\n')); return file }
  const slow = write('a-slow.test.js', [
    "const test = require('node:test')",
    'for (let i = 0; i < 8; i++) test(`step ${i}`, () => new Promise(resolve => setTimeout(resolve, 500)))'
  ])
  const quick = write('b-quick.test.js', ["const test = require('node:test')", "test('quick', () => {})"])
  // One file at a time, in name order: b-quick.test.js waits about 4 s for a-slow.test.js, longer than the stall limit
  const { status, logged } = await guardedRun(dir, [slow, quick], { stallMs: 1500, args: ['--test-concurrency=1'] })
  assert.equal(logged, '')
  assert.equal(status, 0)
})

// --test-force-exit ended each file's process before its last test events reached the runner, so a large run
// lost the results and summaries of a few files (#326). Without it, every file of a busy run reports in full.
test('a busy run loses no file\'s results', async (t) => {
  assert.ok(!HANG_GUARD_ARGS.includes('--test-force-exit'))
  const dir = tmpDir('unit-runner-busy-', t)
  const files = Array.from({ length: 16 }, (_, i) => {
    const file = path.join(dir, `busy-${i}.test.js`)
    fs.writeFileSync(file, [
      "const test = require('node:test')",
      `for (let i = 0; i < 300; i++) test(\`case \${i} \${'x'.repeat(200)}\`, () => {})`
    ].join('\n'))
    return file
  })
  const { status, logged } = await guardedRun(dir, files)
  assert.equal(logged, '')
  assert.equal(status, 0)
  const records = fs.readFileSync(path.join(dir, 'files.jsonl'), 'utf8').split('\n').filter(line => line.includes('"type":"file"')).map(line => JSON.parse(line))
  assert.deepEqual(records.map(r => [r.tests, r.results, r.unfinished, r.passed]), files.map(() => [300, 300, 0, true]))
})

// A file whose process exits before its tests are done, or that registers none, is counted by the runner as one
// passing test and its own tests vanish from the totals; the unit runner must fail such a run and name the file.
test('a run fails, naming the file, when a test file exits early or has no tests', (t) => {
  const dir = tmpDir('unit-runner-count-', t)
  const write = (name, lines) => { const file = path.join(dir, name); fs.writeFileSync(file, lines.join('\n')); return file }
  const ok = write('ok.test.js', ["const test = require('node:test')", "test('one', () => {})", "test('two', async (t) => { await t.test('inner', () => {}) })"])
  const exits = write('exits.test.js', [
    "const test = require('node:test')",
    "test('first', async () => { setTimeout(() => process.exit(0), 10); await new Promise(resolve => setTimeout(resolve, 200)) })",
    "test('second', () => {})"
  ])
  const empty = write('empty.test.js', ['// nothing registered'])
  const report = path.join(dir, 'files.jsonl')
  const run = (files) => {
    const result = spawnSync(process.execPath, ['--test', ...HANG_GUARD_ARGS, ...reporterArgs(report), ...files], { env: nestedEnv, encoding: 'utf8', timeout: 30000 })
    const logged = []
    return { runner: result.status, guarded: checkFileReports(files, report, result.status, line => logged.push(line)), logged: logged.join('\n') }
  }

  // The runner itself calls this a pass
  const short = run([ok, exits, empty])
  assert.equal(short.runner, 0, 'node --test passes a run that lost tests')
  assert.equal(short.guarded, 1)
  assert.match(short.logged, /2 test file\(s\) did not report/)
  assert.deepEqual(missingFileReports([ok, exits, empty], fs.readFileSync(report, 'utf8')).map(m => path.basename(m.file)), ['exits.test.js', 'empty.test.js'])

  assert.deepEqual(run([ok]), { runner: 0, guarded: 0, logged: '' })
})

const lines = (...entries) => entries.map(e => `${JSON.stringify(e)}\n`).join('')

test('missingFileReports: a file counts when it sent its summary, or every result it started and passed', () => {
  const file = (name, record) => ({ type: 'file', file: `/${name}.test.js`, tests: null, results: 0, unfinished: 0, passed: true, ...record })
  const report = lines(
    file('summary', { tests: 3, results: 3 }),
    // Its summary was lost on the way, but all its results arrived and the runner passed it
    file('lost-summary', { results: 5 }),
    file('zero', { tests: 0 }),
    file('empty'),
    file('cut-short', { results: 2, unfinished: 1 }),
    file('crashed', { results: 2, passed: false }),
    { type: 'exit', file: '/unlisted.test.js' }
  )
  const names = ['summary', 'lost-summary', 'zero', 'empty', 'cut-short', 'crashed', 'unlisted'].map(name => `/${name}.test.js`)
  assert.deepEqual(missingFileReports(names, report).map(m => [path.basename(m.file, '.test.js'), m.reason]), [
    ['zero', 'ran no tests'],
    ['empty', 'sent no results: it registered no tests, or its process exited before its tests finished'],
    ['cut-short', 'exited before its tests finished: 1 test(s) started and never reported a result'],
    ['crashed', 'failed before sending its summary'],
    ['unlisted', 'sent no results: it registered no tests, or its process exited before its tests finished']
  ])
  // A line still being written is not read yet
  assert.equal(missingFileReports(['/summary.test.js'], report.slice(0, -10)).length, 0)
  assert.equal(missingFileReports(['/summary.test.js'], '{"type":"fi').length, 1)
})

test('stalledFiles: a running file that has sent nothing for too long, never one that exited', () => {
  const report = lines(
    { type: 'active', file: '/quiet.test.js', at: 1000 },
    { type: 'active', file: '/busy.test.js', at: 1000 },
    { type: 'active', file: '/busy.test.js', at: 9000 },
    { type: 'active', file: '/done.test.js', at: 1000 },
    { type: 'exit', file: '/done.test.js' },
    { type: 'active', file: '/done.test.js', at: 1100 }
  )
  assert.deepEqual(stalledFiles(report, 10000, 5000), ['/quiet.test.js'])
  assert.deepEqual(stalledFiles(report, 10000, 9500), [])
})
