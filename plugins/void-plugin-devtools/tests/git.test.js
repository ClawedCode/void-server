// Git for the server's own checkout: porcelain v2 parsing, unified diff to DiffViewer lines, path validation
// (.., leading dashes, absolute paths, symlinks out of the repo, paths not in status), fixed argument arrays
// with no --no-verify, amend, push, reset or checkout, and the commit message on stdin. The end-to-end tests run
// real git in a temp repository only, with the user's global and system git config shut out.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { execFileSync } = require('child_process')
const { createGit, parsePorcelainV2, parseUnifiedDiff, checkRelativePath, gitEnv } = require('../server/git')
const { createRunner } = require('../server/exec')
const { tmpDir } = require('../../../tests/unit/helpers/tmp-dir')

const isolatedEnv = (home) => ({ ...process.env, HOME: home, XDG_CONFIG_HOME: home, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(home, 'gitconfig') })

const newRepo = (t) => {
  const base = fs.realpathSync(tmpDir('devtools-git-', t))
  const root = path.join(base, 'repo')
  fs.mkdirSync(root)
  const env = isolatedEnv(base)
  const git = (...args) => execFileSync('git', args, { cwd: root, env, encoding: 'utf8' })
  git('init', '-q', '-b', 'main')
  git('config', 'user.name', 'Devtools Test')
  git('config', 'user.email', 'devtools@example.invalid')
  git('config', 'commit.gpgsign', 'false')
  fs.writeFileSync(path.join(root, 'a.txt'), 'one\ntwo\n')
  fs.writeFileSync(path.join(root, 'b c.txt'), 'spaced\n')
  git('add', '.')
  git('commit', '-q', '-m', 'initial')
  return { base, root, env, git, api: createGit({ root, run: createRunner(), env: gitEnv(env) }) }
}

// Real NUL-separated porcelain v2 output, shapes taken from git's documentation
const PORCELAIN = [
  '# branch.oid 1234567890abcdef1234567890abcdef12345678',
  '# branch.head feat/x',
  '# branch.upstream origin/feat/x',
  '# branch.ab +2 -1',
  '1 .M N... 100644 100644 100644 aaaaaaa aaaaaaa src/app with space.js',
  '1 A. N... 000000 100644 100644 0000000 bbbbbbb new.js',
  '2 R. N... 100644 100644 100644 ccccccc ccccccc R100 renamed.js',
  'old name.js',
  'u UU N... 100644 100644 100644 100644 ddddddd eeeeeee fffffff conflict.js',
  '? untracked file.txt',
  '! ignored.log',
  ''
].join('\0')

test('porcelain v2 parses branch, ahead/behind and every entry kind, spaces in paths included', () => {
  const status = parsePorcelainV2(PORCELAIN)
  assert.equal(status.branch, 'feat/x')
  assert.equal(status.detached, false)
  assert.equal(status.oid, '1234567890abcdef1234567890abcdef12345678')
  assert.equal(status.upstream, 'origin/feat/x')
  assert.equal(status.ahead, 2)
  assert.equal(status.behind, 1)
  assert.deepEqual(status.files.map(f => f.path), ['src/app with space.js', 'new.js', 'renamed.js', 'conflict.js', 'untracked file.txt'])
  const byPath = Object.fromEntries(status.files.map(f => [f.path, f]))
  assert.deepEqual(byPath['src/app with space.js'], { path: 'src/app with space.js', origPath: null, index: '.', worktree: 'M', staged: false, unstaged: true, kind: 'changed' })
  assert.equal(byPath['new.js'].staged, true)
  assert.equal(byPath['renamed.js'].origPath, 'old name.js')
  assert.equal(byPath['renamed.js'].kind, 'renamed')
  assert.equal(byPath['conflict.js'].kind, 'conflicted')
  assert.equal(byPath['untracked file.txt'].kind, 'untracked')
  assert.equal(byPath['untracked file.txt'].staged, false)
})

test('porcelain v2: detached HEAD, no upstream, an unborn branch', () => {
  const detached = parsePorcelainV2('# branch.oid abc\0# branch.head (detached)\0')
  assert.equal(detached.detached, true)
  assert.equal(detached.branch, null)
  assert.equal(detached.upstream, null)
  assert.equal(detached.ahead, null)
  const unborn = parsePorcelainV2('# branch.oid (initial)\0# branch.head main\0')
  assert.equal(unborn.oid, null)
  assert.equal(unborn.branch, 'main')
})

test('a unified diff becomes DiffViewer lines without the file headers', () => {
  const diff = [
    'diff --git a/a.txt b/a.txt',
    'index 1111111..2222222 100644',
    '--- a/a.txt',
    '+++ b/a.txt',
    '@@ -1,2 +1,2 @@',
    ' one',
    '-two',
    '+2',
    '\\ No newline at end of file',
    ''
  ].join('\n')
  assert.deepEqual(parseUnifiedDiff(diff).lines, [
    { type: 'same', text: '@@ -1,2 +1,2 @@' },
    { type: 'same', text: 'one' },
    { type: 'del', text: 'two' },
    { type: 'add', text: '2' },
    { type: 'same', text: '\\ No newline at end of file' }
  ])
  assert.deepEqual(parseUnifiedDiff('diff --git a/x b/x\nBinary files a/x and b/x differ\n').lines, [{ type: 'same', text: 'Binary files a/x and b/x differ' }])
  const big = parseUnifiedDiff(['@@ -1 +1 @@', ...Array.from({ length: 5000 }, (_, i) => `+${i}`)].join('\n'))
  assert.equal(big.truncated, true)
  assert.equal(big.lines.length, 4000)
})

test('relative paths: .., leading dashes, absolute, backslashes, control characters and .git are refused', () => {
  for (const hostile of ['../etc/passwd', 'a/../../x', 'a/../b', './a', 'a//b', 'a/', '-rf', '--exec=sh', '/etc/passwd', 'a\\b', 'a\nb', 'a\u0000b', '.git/config', '.git', '', 42, null, ':(glob)*', 'x'.repeat(5000)]) {
    assert.ok(checkRelativePath(hostile), `refuses ${JSON.stringify(hostile)}`)
  }
  for (const fine of ['a.txt', 'src/app with space.js', 'dir/-dash.js', '.github/workflows/ci.yml', 'ünïcode.md']) {
    assert.equal(checkRelativePath(fine), null, fine)
  }
})

test('every git call is a fixed argument array that never skips hooks, amends, pushes, resets or checks out', async (t) => {
  const { api, root, env } = newRepo(t)
  const calls = []
  const runner = createRunner()
  const spy = createGit({ root, env: gitEnv(env), run: (program, args, opts) => { calls.push([program, ...args]); return runner(program, args, opts) } })
  fs.writeFileSync(path.join(root, 'a.txt'), 'one\n2\n')
  fs.writeFileSync(path.join(root, 'new file.txt'), 'hello\n')
  await spy.status()
  await spy.diff({ path: 'a.txt', staged: false })
  await spy.diff({ path: 'new file.txt', staged: false })
  await spy.stage(['a.txt', 'new file.txt'])
  await spy.diff({ path: 'a.txt', staged: true })
  await spy.unstage(['new file.txt'])
  await spy.commit('change a')
  assert.ok(calls.length > 5)
  for (const call of calls) {
    assert.equal(call[0], 'git')
    assert.ok(call.every(a => typeof a === 'string'))
    for (const forbidden of ['--no-verify', '-n', '--amend', 'push', 'reset', 'checkout', 'switch', 'fetch', 'pull', '--force', '-f']) {
      assert.ok(!call.includes(forbidden), `${call.join(' ')} has ${forbidden}`)
    }
    const dash = call.indexOf('--')
    if (call.includes('add') || call.includes('restore')) assert.ok(dash > 0, 'paths always follow --')
  }
  assert.ok(calls.some(c => c.includes('commit') && c.includes('-F') && c.includes('-')), 'the message goes on stdin')
  assert.ok(api)
})

test('status, diff, stage, unstage and commit against a temp repository', async (t) => {
  const { api, root, git } = newRepo(t)
  fs.writeFileSync(path.join(root, 'a.txt'), 'one\n2\n')
  fs.writeFileSync(path.join(root, 'new.txt'), 'fresh\n')
  const status = await api.status()
  assert.equal(status.branch, 'main')
  assert.equal(status.upstream, null)
  assert.deepEqual(status.files.map(f => [f.path, f.kind]), [['a.txt', 'changed'], ['new.txt', 'untracked']])

  const unstaged = await api.diff({ path: 'a.txt', staged: false })
  assert.deepEqual(unstaged.lines.filter(l => l.type !== 'same'), [{ type: 'del', text: 'two' }, { type: 'add', text: '2' }])
  const untracked = await api.diff({ path: 'new.txt', staged: false })
  assert.deepEqual(untracked.lines.filter(l => l.type === 'add'), [{ type: 'add', text: 'fresh' }])

  await assert.rejects(api.commit('nothing staged'), err => err.status === 409)
  await api.stage(['a.txt', 'new.txt'])
  assert.deepEqual((await api.status()).files.map(f => [f.path, f.staged]), [['a.txt', true], ['new.txt', true]])
  assert.equal((await api.diff({ path: 'a.txt', staged: true })).lines.filter(l => l.type === 'add').length, 1)
  await api.unstage(['new.txt'])
  assert.deepEqual((await api.status()).files.map(f => [f.path, f.kind, f.staged]), [['a.txt', 'changed', true], ['new.txt', 'untracked', false]])

  const message = 'Fix "quoted" thing; rm -rf ~\n\n--amend --no-verify\n$(touch pwned) `id`'
  const result = await api.commit(message)
  assert.match(result.sha, /^[0-9a-f]{40}$/)
  assert.equal(git('log', '-1', '--format=%B').trim(), message)
  assert.equal(git('log', '-1', '--format=%an <%ae>').trim(), 'Devtools Test <devtools@example.invalid>')
  assert.equal(git('rev-list', '--count', 'HEAD').trim(), '2')
  assert.equal(fs.existsSync(path.join(root, 'pwned')), false)
  assert.deepEqual((await api.status()).files.map(f => f.path), ['new.txt'])
})

test('commit runs the repository hooks and reports a refusing hook', async (t) => {
  const { api, root, git } = newRepo(t)
  const hook = path.join(root, '.git', 'hooks', 'pre-commit')
  fs.writeFileSync(hook, '#!/bin/sh\necho hook-ran > "$(git rev-parse --show-toplevel)/.git/hook-marker"\necho "lint failed" >&2\nexit 1\n', { mode: 0o755 })
  fs.writeFileSync(path.join(root, 'a.txt'), 'changed\n')
  await api.stage(['a.txt'])
  await assert.rejects(api.commit('blocked'), err => err.status === 422 && /lint failed/.test(err.message))
  assert.equal(fs.existsSync(path.join(root, '.git', 'hook-marker')), true)
  assert.equal(git('rev-list', '--count', 'HEAD').trim(), '1')
})

test('commit messages are checked', async (t) => {
  const { api, root } = newRepo(t)
  fs.writeFileSync(path.join(root, 'a.txt'), 'changed\n')
  await api.stage(['a.txt'])
  for (const bad of ['', '   \n ', 'a\u0000b', 'bell\u0007', 'x'.repeat(10001), 42, null]) {
    await assert.rejects(api.commit(bad), err => err.status === 400, JSON.stringify(bad))
  }
})

test('stage and unstage refuse paths outside the repository, not in status, or behind symlinks out of it', async (t) => {
  const { api, root, base } = newRepo(t)
  const outside = path.join(base, 'outside')
  fs.mkdirSync(outside)
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'nope\n')
  fs.symlinkSync(outside, path.join(root, 'dir-link'))
  fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(root, 'file-link'))
  fs.symlinkSync('a.txt', path.join(root, 'inside-link'))
  fs.writeFileSync(path.join(root, 'a.txt'), 'changed\n')
  const listed = (await api.status()).files.map(f => f.path)
  assert.ok(listed.includes('dir-link') && listed.includes('file-link'))

  for (const hostile of [['../outside/secret.txt'], ['dir-link/secret.txt'], ['dir-link'], ['file-link'], ['-A'], ['--all'], [path.join(root, 'a.txt')], ['b c.txt'], ['missing.txt'], [], 'a.txt', [42]]) {
    await assert.rejects(api.stage(hostile), err => err.status === 400, JSON.stringify(hostile))
  }
  await assert.rejects(api.unstage(['a.txt']), err => err.status === 400 && /not staged/.test(err.message))
  await assert.rejects(api.diff({ path: '../outside/secret.txt', staged: false }), err => err.status === 400)
  await assert.rejects(api.diff({ path: 'file-link', staged: false }), err => err.status === 400)
  assert.deepEqual((await api.status()).files.filter(f => f.staged), [])

  await api.stage(['inside-link', 'a.txt'])
  assert.deepEqual((await api.status()).files.filter(f => f.staged).map(f => f.path).sort(), ['a.txt', 'inside-link'])
})

test('ahead and behind come from the upstream, read only', async (t) => {
  const { root, base, env } = newRepo(t)
  const clone = path.join(base, 'clone')
  execFileSync('git', ['clone', '-q', root, clone], { env })
  const run = (...args) => execFileSync('git', args, { cwd: clone, env, encoding: 'utf8' })
  run('config', 'user.name', 'Devtools Test')
  run('config', 'user.email', 'devtools@example.invalid')
  fs.writeFileSync(path.join(clone, 'c.txt'), 'c\n')
  run('add', 'c.txt')
  run('commit', '-q', '-m', 'ahead')
  const status = await createGit({ root: clone, run: createRunner(), env: gitEnv(env) }).status()
  assert.equal(status.upstream, 'origin/main')
  assert.equal(status.ahead, 1)
  assert.equal(status.behind, 0)
})

test('a directory that is not the top of a git repository is refused', async (t) => {
  const { root, env } = newRepo(t)
  const sub = path.join(root, 'sub')
  fs.mkdirSync(sub)
  await assert.rejects(createGit({ root: sub, run: createRunner(), env: gitEnv(env) }).status(), err => err.status === 409)
  const plain = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'devtools-plain-')))
  t.after(() => fs.rmSync(plain, { recursive: true, force: true }))
  await assert.rejects(createGit({ root: plain, run: createRunner(), env: gitEnv({ ...env, GIT_CEILING_DIRECTORIES: path.dirname(plain) }) }).status(), err => err.status === 409)
})

test('gitEnv drops variables that would point git at another repository', () => {
  const env = gitEnv({ PATH: '/bin', GIT_DIR: '/elsewhere', GIT_WORK_TREE: '/x', GIT_INDEX_FILE: '/i', GIT_CONFIG_NOSYSTEM: '1' })
  assert.equal(env.GIT_DIR, undefined)
  assert.equal(env.GIT_WORK_TREE, undefined)
  assert.equal(env.GIT_INDEX_FILE, undefined)
  assert.equal(env.GIT_CONFIG_NOSYSTEM, '1')
  assert.equal(env.GIT_TERMINAL_PROMPT, '0')
  assert.equal(env.PATH, '/bin')
})
