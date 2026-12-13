// Clean-tree guard: a test run must leave the checkout's tracked and untracked (non-ignored) files as it
// found them. Exercised against throwaway git repositories.
const test = require('node:test')
const assert = require('node:assert/strict')
const { execFileSync } = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')

const { snapshotTree, diffSnapshots, checkCleanTree } = require('../../scripts/lib/clean-tree')

// Isolated from the user's and system git config (excludes, signing, hooks) and from a hook's GIT_DIR. The guard
// spawns git with this process's environment, so it sees the same isolation.
for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']) delete process.env[name]
Object.assign(process.env, { GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' })
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, stdio: 'pipe' })

const repo = (t) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'clean-tree-')))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  git(dir, 'init', '--quiet', '-b', 'main')
  fs.writeFileSync(path.join(dir, '.gitignore'), 'ignored/\n')
  fs.writeFileSync(path.join(dir, 'a.txt'), 'a\n')
  fs.writeFileSync(path.join(dir, 'b.txt'), 'b\n')
  fs.writeFileSync(path.join(dir, 'with space.txt'), 's\n')
  git(dir, 'add', '-A')
  git(dir, 'commit', '--quiet', '-m', 'init')
  return dir
}

const write = (dir, file, text) => {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true })
  fs.writeFileSync(path.join(dir, file), text)
}

test('outside a git checkout the snapshot is null and the guard passes the run status through', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clean-tree-nogit-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  assert.equal(snapshotTree(dir), null)
  assert.equal(checkCleanTree(dir, () => { write(dir, 'x.txt', 'x'); return 0 }, { log: () => assert.fail('no report') }), 0)
  assert.equal(checkCleanTree(dir, () => 3, { log: () => {} }), 3)
})

test('a directory inside another checkout is not treated as that checkout', (t) => {
  const dir = repo(t)
  write(dir, 'ignored/sub/keep.txt', 'k')
  assert.equal(snapshotTree(path.join(dir, 'ignored', 'sub')), null)
})

test('a clean run passes and keeps the run status', (t) => {
  const dir = repo(t)
  assert.equal(checkCleanTree(dir, () => 0, { log: () => assert.fail('no report') }), 0)
  assert.equal(checkCleanTree(dir, () => 1, { log: () => assert.fail('no report') }), 1)
})

test('modified, deleted and created files are listed; ignored files are not', (t) => {
  const dir = repo(t)
  const before = snapshotTree(dir)
  write(dir, 'a.txt', 'changed\n')
  fs.rmSync(path.join(dir, 'b.txt'))
  write(dir, 'new/dir/c.txt', 'c\n')
  write(dir, 'with space.txt', 'changed\n')
  write(dir, 'ignored/out.log', 'noise')
  const changes = diffSnapshots(before, snapshotTree(dir))
  assert.deepEqual(changes.map(c => [c.file, c.change]), [
    ['a.txt', 'modified'],
    ['b.txt', 'deleted'],
    ['new/dir/c.txt', 'created'],
    ['with space.txt', 'modified']
  ])
})

test('a file already dirty before the run is flagged only if the run changes it again', (t) => {
  const dir = repo(t)
  write(dir, 'a.txt', 'my edit\n')
  write(dir, 'scratch.txt', 'mine\n')
  const before = snapshotTree(dir)
  assert.deepEqual(diffSnapshots(before, snapshotTree(dir)), [])

  write(dir, 'a.txt', 'clobbered by a test\n')
  write(dir, 'scratch.txt', 'also clobbered\n')
  assert.deepEqual(diffSnapshots(before, snapshotTree(dir)).map(c => [c.file, c.change]), [
    ['a.txt', 'modified'],
    ['scratch.txt', 'modified']
  ])
})

test('a pre-existing edit that the run reverts is flagged too', (t) => {
  const dir = repo(t)
  write(dir, 'a.txt', 'my edit\n')
  const before = snapshotTree(dir)
  git(dir, 'checkout', '--', 'a.txt')
  assert.deepEqual(diffSnapshots(before, snapshotTree(dir)).map(c => [c.file, c.change]), [['a.txt', 'reverted']])
})

test('a staged rename is reported under its new name', (t) => {
  const dir = repo(t)
  const before = snapshotTree(dir)
  git(dir, 'mv', 'a.txt', 'renamed.txt')
  assert.deepEqual(diffSnapshots(before, snapshotTree(dir)).map(c => [c.file, c.change]), [['renamed.txt', 'renamed']])
})

test('a passing run that dirtied the tree fails with a list of the files', (t) => {
  const dir = repo(t)
  const logs = []
  const status = checkCleanTree(dir, () => { write(dir, 'a.txt', 'x'); write(dir, 'leak.json', '{}'); return 0 }, { log: (m) => logs.push(m), label: 'unit tests' })
  assert.equal(status, 1)
  const report = logs.join('\n')
  assert.match(report, /unit tests/)
  assert.match(report, /a\.txt \(modified\)/)
  assert.match(report, /leak\.json \(created\)/)
})

test('an async run is checked once it has finished', async (t) => {
  const dir = repo(t)
  const status = checkCleanTree(dir, async () => { await new Promise(resolve => setTimeout(resolve, 10)); write(dir, 'late.json', '{}'); return 0 }, { log: () => {} })
  assert.equal(typeof status.then, 'function')
  assert.equal(await status, 1)
})

test('a failing run that also dirtied the tree keeps its own exit status', (t) => {
  const dir = repo(t)
  assert.equal(checkCleanTree(dir, () => { write(dir, 'a.txt', 'x'); return 7 }, { log: () => {} }), 7)
})

test('every E2E npm script runs Cucumber through the guarded wrapper', () => {
  const { scripts } = require('../../package.json')
  const e2e = Object.entries(scripts).filter(([, cmd]) => /cucumber|test-e2e/.test(cmd))
  assert.ok(e2e.length >= 4, 'found the E2E scripts')
  // test-e2e-api.js boots a throwaway server, then runs Cucumber through test-e2e.js
  for (const [name, cmd] of e2e) assert.match(cmd, /node scripts\/test-e2e(-api)?\.js/, name)
  assert.match(fs.readFileSync(path.join(__dirname, '../../scripts/test-e2e-api.js'), 'utf8'), /'scripts', 'test-e2e\.js'/)
})
