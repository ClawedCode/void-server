// scripts/update.js: argument parsing, the process runners (argument arrays, no shell) and the archive
// check. main() is only run in modes that never touch git, npm or pm2.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { EventEmitter } = require('events')
const { parseArgs, runCommand, gitEnv, npmCommand, createRunners, checkArchive, main, EXIT } = require('../../scripts/update')

test('parseArgs: defaults, flags and the branch from VOID_UPDATE_BRANCH', () => {
  const defaults = parseArgs([], {})
  assert.deepEqual(defaults.updater, {
    branch: 'main', remote: 'origin', port: 4420, healthTimeoutMs: 120000, compose: true, archive: false, fromVersion: null, composeChanged: false
  })
  assert.equal(parseArgs([], { VOID_UPDATE_BRANCH: 'stable', PORT: '4401' }).updater.branch, 'stable')
  assert.equal(parseArgs([], { PORT: '4401' }).updater.port, 4401)
  const opts = parseArgs(['--branch', 'release/1', '--remote', 'upstream', '--port', '5000', '--health-timeout', '30', '--no-compose', '--json'], {})
  assert.equal(opts.updater.branch, 'release/1')
  assert.equal(opts.updater.remote, 'upstream')
  assert.equal(opts.updater.port, 5000)
  assert.equal(opts.updater.healthTimeoutMs, 30000)
  assert.equal(opts.updater.compose, false)
  assert.equal(opts.json, true)
  const server = parseArgs(['--detach', '--adopt-lock', '123', '--run-id', '2026-12-10T09-00-00-000Z'], {})
  assert.equal(server.detach, true)
  assert.equal(server.adoptLock, 123)
  assert.equal(server.runId, '2026-12-10T09-00-00-000Z')
})

test('parseArgs rejects unknown options and unsafe values', () => {
  for (const argv of [
    ['--rebase'], ['--branch'], ['--branch', '--json'], ['--branch', '-x'], ['--branch', 'a..b'], ['--remote', 'x;rm'],
    ['--port', '0'], ['--port', 'abc'], ['--health-timeout', '-1'], ['--adopt-lock', 'x'], ['--run-id', '../x']
  ]) {
    assert.ok(parseArgs(argv, {}).error, JSON.stringify(argv))
  }
})

test('runCommand passes an argument array without a shell and reports exit codes', async () => {
  const seen = []
  const out = await runCommand(process.execPath, ['-e', 'process.stdout.write("hi; $(id)"); process.stderr.write("warn"); process.exit(3)'], {
    onOutput: (text) => seen.push(text)
  })
  assert.equal(out.code, 3)
  assert.equal(out.stdout, 'hi; $(id)')
  assert.equal(out.stderr, 'warn')
  assert.ok(seen.join('').includes('hi; $(id)'))

  const missing = await runCommand('definitely-not-a-command-xyz', [])
  assert.equal(missing.code, -1)
})

test('gitEnv drops GIT_DIR-style overrides and disables prompts', () => {
  const env = gitEnv({ PATH: '/bin', GIT_DIR: '/elsewhere/.git', GIT_WORK_TREE: '/elsewhere', GIT_INDEX_FILE: 'x' })
  assert.deepEqual(env, { PATH: '/bin', GIT_TERMINAL_PROMPT: '0' })
})

test('npmCommand runs npm-cli.js with this node when it can find it', () => {
  const cli = path.join('/opt', 'node', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js')
  assert.deepEqual(npmCommand({ npm_execpath: cli }, '/opt/node/bin/node', () => true), ['/opt/node/bin/node', [cli]])
  assert.deepEqual(npmCommand({}, '/opt/node/bin/node', (f) => f === cli), ['/opt/node/bin/node', [cli]])
  assert.deepEqual(npmCommand({}, '/opt/node/bin/node', () => false), ['npm', []])
})

test('createRunners: pm2 goes through the pm2 service with an argument array', async () => {
  const calls = []
  const pm2Service = {
    spawnPm2: (args, opts) => {
      calls.push({ args, opts })
      const child = new EventEmitter()
      child.stdout = new EventEmitter()
      child.stderr = new EventEmitter()
      setImmediate(() => { child.stdout.emit('data', Buffer.from('[PM2] done\n')); child.emit('close', 0) })
      return child
    }
  }
  const lines = []
  const runners = createRunners({ root: os.tmpdir(), log: (line) => lines.push(line), pm2Service })
  const result = await runners.pm2(['startOrRestart', 'ecosystem.config.js'])
  assert.equal(result.code, 0)
  assert.deepEqual(calls[0].args, ['startOrRestart', 'ecosystem.config.js'])
  assert.equal(calls[0].opts.shell, false)
  assert.equal(calls[0].opts.cwd, os.tmpdir())
  assert.ok(lines.includes('$ pm2 startOrRestart ecosystem.config.js'))
  assert.ok(lines.includes('[PM2] done'))
})

const tree = (files) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'update-archive-'))
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true })
    fs.writeFileSync(path.join(dir, file), text)
  }
  return dir
}

test('checkArchive applies the same version checks to an unpacked release', () => {
  const current = tree({ 'package.json': '{"version":"0.18.0"}', 'UPGRADING.md': '### Breaking\n- **Old** - x\n' })
  assert.equal(checkArchive(current, tree({ 'package.json': '{"version":"0.19.0"}', 'UPGRADING.md': '### Breaking\n- **Old** - x\n' })), null)
  assert.equal(checkArchive(current, tree({ 'package.json': '{"version":"1.0.0"}' })).code, 'major-version')
  assert.equal(checkArchive(current, tree({
    'package.json': '{"version":"0.19.0"}',
    'UPGRADING.md': '### Breaking\n- **Old** - x\n\n### Breaking Changes\n- **New** - y\n'
  })).code, 'breaking-change')
})

test('main: --help and bad arguments never start an update', async (t) => {
  const out = []
  t.mock.method(process.stdout, 'write', (text) => { out.push(String(text)); return true })
  t.mock.method(process.stderr, 'write', (text) => { out.push(String(text)); return true })
  assert.equal(await main(['--help']), EXIT.ok)
  assert.equal(await main(['--stash']), EXIT.usage)
  assert.match(out.join(''), /Unknown option: --stash/)
  assert.match(out.join(''), /--check-archive/)
})
