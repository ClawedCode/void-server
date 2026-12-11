const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { execFileSync } = require('child_process')
const { addedLines, scanDiff, scanTrackedFiles } = require('../../scripts/scan-diff')

// Isolated from the user's git config (signing, hooks, default branch)
const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: os.devNull,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test Author',
  GIT_AUTHOR_EMAIL: 'author@example.com',
  GIT_COMMITTER_NAME: 'Test Author',
  GIT_COMMITTER_EMAIL: 'author@example.com'
}
const git = (cwd, args) => execFileSync('git', args, { cwd, env: GIT_ENV, encoding: 'utf8' })

const repoWithBase = (t) => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-diff-'))
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }))
  git(repo, ['init', '-q', '-b', 'main'])
  fs.writeFileSync(path.join(repo, 'a.js'), 'one\ntwo\nthree\n')
  fs.writeFileSync(path.join(repo, 'old.js'), 'x\u202Ey\n') // pre-existing content is not this diff's problem
  git(repo, ['add', '-A'])
  git(repo, ['commit', '-q', '--no-verify', '-m', 'base'])
  return repo
}

const commitAll = (repo) => {
  git(repo, ['add', '-A'])
  git(repo, ['commit', '-q', '--no-verify', '-m', 'change'])
}

const summary = (findings) => findings.map(f => `${f.severity}:${f.kind}:${f.file}${f.line ? `:${f.line}` : ''}`).sort()

test('addedLines numbers added lines from hunk headers', () => {
  const diff = [
    'diff --git a/a.js b/a.js',
    '--- a/a.js',
    '+++ b/a.js',
    '@@ -1,0 +2,2 @@',
    '+first',
    '+second',
    '@@ -9 +11 @@',
    '-gone',
    '+third',
    'diff --git a/new.js b/new.js',
    '--- /dev/null',
    '+++ b/new.js',
    '@@ -0,0 +1 @@',
    '+hello'
  ].join('\n')
  assert.deepEqual(addedLines(diff), [
    { file: 'a.js', line: 2, text: 'first' },
    { file: 'a.js', line: 3, text: 'second' },
    { file: 'a.js', line: 11, text: 'third' },
    { file: 'new.js', line: 1, text: 'hello' }
  ])
})

test('scanDiff reports only what the range adds', (t) => {
  const repo = repoWithBase(t)
  fs.writeFileSync(path.join(repo, 'a.js'), 'one\ntwo\nthr\u2066ee\nfour\u200B\n')
  fs.writeFileSync(path.join(repo, 'tool.bin'), Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0, 1]))
  fs.writeFileSync(path.join(repo, 'icon.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1]))
  fs.symlinkSync('../../etc/passwd', path.join(repo, 'escape'))
  fs.symlinkSync('a.js', path.join(repo, 'alias.js'))
  commitAll(repo)
  assert.deepEqual(summary(scanDiff('main~1...main', { cwd: repo, env: GIT_ENV })), [
    'error:bidi-control:a.js:3',
    'error:symlink-escape:escape',
    'warn:binary-file:tool.bin',
    'warn:invisible-char:a.js:4'
  ])
})

test('scanDiff flags new submodules and .gitmodules changes', (t) => {
  const repo = repoWithBase(t)
  const sub = repoWithBase(t)
  git(repo, ['-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', sub, 'vendor/sub'])
  commitAll(repo)
  assert.deepEqual(summary(scanDiff('main~1...main', { cwd: repo, env: GIT_ENV })), [
    'warn:submodule:.gitmodules',
    'warn:submodule:vendor/sub'
  ])
})

test('scanDiff is clean for an ordinary change', (t) => {
  const repo = repoWithBase(t)
  fs.writeFileSync(path.join(repo, 'a.js'), 'one\ntwo\nthree\nconsole.log("\u{1F9D1}\u200D\u{1F4BB} done")\n')
  commitAll(repo)
  assert.deepEqual(scanDiff('main~1...main', { cwd: repo, env: GIT_ENV }), [])
})

test('tracked files in this repo carry no bidi controls or escaping symlinks', () => {
  const errors = scanTrackedFiles({ cwd: path.join(__dirname, '../..') }).filter(f => f.severity === 'error')
  assert.deepEqual(errors, [])
})
