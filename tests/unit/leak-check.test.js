const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { execFileSync } = require('child_process')
const {
  checkText, BUILTIN_PATTERNS, literalPatterns, scanFiles, parseLocal, parseIdent, stripCommitComments,
  scanCommitMessage, addedLines, scanRange, checkIdentity, checkRemote, run
} = require('../../scripts/leak-check')

// Built from parts so this file's own added lines never trip the path pattern
const USER_PATH = ['', 'Users', 'someone', 'x'].join('/')

const tempDir = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'leak-check-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

const writeFiles = (root, files) => {
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true })
    fs.writeFileSync(path.join(root, rel), content)
  }
}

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
const git = (cwd, args, env = GIT_ENV) => execFileSync('git', args, { cwd, env, encoding: 'utf8' })

const commitFiles = (repo, files, message, env) => {
  writeFiles(repo, files)
  git(repo, ['add', '-A'], env)
  git(repo, ['commit', '-q', '--no-verify', '-m', message], env)
  return git(repo, ['rev-parse', 'HEAD']).trim()
}

const tempRepo = (t) => {
  const repo = tempDir(t)
  git(repo, ['init', '-q', '-b', 'main'])
  return repo
}


test('checkText flags /Users/ path and localhost:9222', () => {
  const text = [
    'const ok = 1',
    "const p = '/Users/someone/projects/x'",
    'fetch("http://localhost:9222/json")',
    'const port = 4401'
  ].join('\n')
  const hits = checkText(text, BUILTIN_PATTERNS)
  assert.deepEqual(hits.map(h => h.line), [2, 3])
})

test('checkText flags base58 strings next to wallet words only', () => {
  const addr = '7Xq9mZt4kB2wR8vN3cH6pJ5fK1gD9sYaE4uK2rTzW8xQ'
  const hits = checkText([`wallet: "${addr}"`, `id: "${addr}"`, `${addr} deposit`].join('\n'), BUILTIN_PATTERNS)
  assert.deepEqual(hits.map(h => h.line), [1, 3])
})

test('checkText flags literal from local list', () => {
  const patterns = literalPatterns('# comment\n\nSecretHandle42\n4321\n')
  const hits = checkText('hello secrethandle42 there\nseed 1743219\nport 4321', patterns)
  assert.deepEqual(hits.map(h => h.line), [1, 3])
  assert.equal(hits[0].pattern, '.leakcheck.local:3')
})

test('scanFiles applies local literals to every scanned file', (t) => {
  const root = tempDir(t)
  const files = {
    'plugins/void-plugin-mud/starter/themes.json': '{"author": "SecretHandle42"}',
    'server/index.js': `// SecretHandle42 leaks here too\nconst home = "${USER_PATH}"`,
    'CHANGELOG.md': '- seeded from secrethandle42',
    'docs/clean.md': 'nothing to see'
  }
  writeFiles(root, files)
  const hits = scanFiles(root, Object.keys(files), literalPatterns('SecretHandle42'))
  assert.deepEqual(hits.map(h => `${h.file}:${h.line}`), [
    'plugins/void-plugin-mud/starter/themes.json:1',
    'server/index.js:1',
    'server/index.js:2',
    'CHANGELOG.md:1'
  ])
})

test('parseLocal separates identity and remote directives from literals', () => {
  const local = parseLocal([
    '# comment',
    'SecretHandle42',
    'identity: Jane Doe <jane@example.com>',
    'Remote: github.com/example-org/',
    '4321'
  ].join('\n'))
  assert.deepEqual(local.literals.map(p => p.name), ['.leakcheck.local:2', '.leakcheck.local:5'])
  assert.deepEqual(local.identities, [{ name: 'Jane Doe', email: 'jane@example.com' }])
  assert.deepEqual(local.remotes, ['github.com/example-org/'])
  assert.throws(() => parseLocal('identity: no email here'), /expected "identity: Name <email>"/)
})

test('parseIdent reads git var output', () => {
  assert.deepEqual(parseIdent('Jane Doe <jane@example.com> 1700000000 +0000\n'), { name: 'Jane Doe', email: 'jane@example.com' })
  assert.equal(parseIdent('garbage'), null)
})

test('scanCommitMessage ignores git comments and the scissors section', () => {
  const literals = literalPatterns('SecretHandle42')
  const message = [
    'fix: thing',
    '',
    'Reported by SecretHandle42',
    '# On branch secrethandle42-branch',
    '# ------------------------ >8 ------------------------',
    'diff mentioning secrethandle42'
  ].join('\n')
  assert.equal(stripCommitComments(message), 'fix: thing\n\nReported by SecretHandle42')
  assert.deepEqual(scanCommitMessage(message, literals).map(h => `${h.file}:${h.line} ${h.pattern}`), [
    'commit message:3 .leakcheck.local:1'
  ])
  assert.equal(scanCommitMessage(`see ${USER_PATH}`)[0].pattern, 'absolute user path')
  assert.deepEqual(scanCommitMessage('feat: clean message'), [])
})

test('addedLines reads unified and combined diffs, skipping removed and header lines', () => {
  const unified = [
    'diff --git a/a.txt b/a.txt',
    '--- a/a.txt',
    '+++ b/a.txt',
    '@@ -1,2 +1,2 @@',
    '-old line',
    '+new line',
    '++++ looks like a header',
    '\\ No newline at end of file',
    'diff --git a/gone.txt b/gone.txt',
    '--- a/gone.txt',
    '+++ /dev/null',
    '@@ -1 +0,0 @@',
    '-removed'
  ].join('\n')
  assert.deepEqual(addedLines(unified), [
    { file: 'a.txt', line: 1, text: 'new line' },
    { file: 'a.txt', line: 2, text: '+++ looks like a header' }
  ])
  const combined = [
    'diff --cc m.txt',
    '--- a/m.txt',
    '+++ b/m.txt',
    '@@@ -1,1 -1,1 +1,2 @@@',
    '- ours',
    ' -theirs',
    '++resolved',
    ' +from second parent'
  ].join('\n')
  assert.deepEqual(addedLines(combined).map(a => `${a.line}:${a.text}`), ['1:resolved', '2:from second parent'])
})

test('scanRange flags literals in messages, identities and added lines only', (t) => {
  const repo = tempRepo(t)
  const base = commitFiles(repo, { 'notes.md': 'secrethandle42 was here\n' }, 'init')
  commitFiles(repo, { 'notes.md': 'clean now\n', 'src/a.js': 'const ok = 1\n' }, 'chore: tidy')
  commitFiles(repo, { 'src/a.js': 'const ok = 1\nconst who = "SecretHandle42"\n' }, 'feat: add SecretHandle42 credit')
  commitFiles(repo, { 'src/b.js': 'x\n' }, 'chore: b', { ...GIT_ENV, GIT_AUTHOR_EMAIL: 'secrethandle42@example.com' })

  const literals = literalPatterns('SecretHandle42')
  const hits = scanRange(repo, [`${base}..HEAD`], literals)
  const shown = hits.map(h => `${h.file.split(' ').slice(1).join(' ')}:${h.line}`).sort()
  assert.deepEqual(shown, ['author email:0', 'message:1', 'src/a.js:2'])
  assert.ok(hits.every(h => /^[0-9a-f]{12} /.test(h.file)))

  // The removed line in the second commit is not an added line; the first commit is outside the range
  assert.deepEqual(scanRange(repo, [`${base}..${base}`], literals), [])
  // rev-list style arguments work as well (whole history includes the first commit)
  assert.ok(scanRange(repo, ['HEAD'], literals).some(h => h.file.endsWith('notes.md') && h.line === 1))
})

test('checkIdentity compares git author and committer with allowed identities', (t) => {
  const repo = tempRepo(t)
  const allowed = [{ name: 'Test Author', email: 'AUTHOR@example.com' }]
  assert.deepEqual(checkIdentity(repo, [], GIT_ENV), [])
  assert.deepEqual(checkIdentity(repo, allowed, GIT_ENV), [])
  const problems = checkIdentity(repo, allowed, { ...GIT_ENV, GIT_COMMITTER_NAME: 'Someone Else' })
  assert.equal(problems.length, 1)
  assert.match(problems[0], /GIT_COMMITTER_IDENT is Someone Else <author@example.com>/)
})

test('checkRemote requires an allowed substring in the push URL', () => {
  assert.deepEqual(checkRemote('git@github.com:other/repo.git', []), [])
  assert.deepEqual(checkRemote('git@github.com:example-org/repo.git', ['github.com:example-org/', 'github.com/example-org/']), [])
  assert.equal(checkRemote('git@github.com:other/repo.git', ['example-org/']).length, 1)
  assert.equal(checkRemote('', ['example-org/']).length, 1)
})

test('run scans root docs, commit messages and ranges with .leakcheck.local', (t) => {
  const repo = tempRepo(t)
  fs.writeFileSync(path.join(repo, '.leakcheck.local'), 'SecretHandle42\nremote: example-org/\n')
  const base = commitFiles(repo, { 'README.md': 'clean\n', 'notes/other.md': 'SecretHandle42 outside scan paths\n' }, 'init')
  const quiet = { warn: () => {} }

  assert.deepEqual(run([], repo, quiet), { hits: [], problems: [] })

  commitFiles(repo, { 'CHANGELOG.md': '- thanks secrethandle42\n' }, 'docs: changelog')
  assert.deepEqual(run([], repo, quiet).hits.map(h => `${h.file}:${h.line}`), ['CHANGELOG.md:1'])

  const msg = path.join(repo, 'MSG')
  fs.writeFileSync(msg, 'fix: credit SecretHandle42\n')
  assert.deepEqual(run(['--commit-msg', msg], repo, quiet).hits.map(h => h.file), ['commit message'])

  const pushed = run(['--range', `${base}..HEAD`, '--remote-url', 'https://example.com/other/repo.git'], repo, quiet)
  assert.deepEqual(pushed.hits.map(h => h.file.split(' ')[1]), ['CHANGELOG.md'])
  assert.equal(pushed.problems.length, 1)

  assert.throws(() => run(['--range'], repo, quiet), /--range needs a value/)
  assert.throws(() => run(['--bogus'], repo, quiet), /unknown argument/)
})
