// server/lib/git-info.js reads the commit from .git files directly (no git binary, no shell).
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { readGitInfo } = require('../../server/lib/git-info')

const SHA = 'a'.repeat(40)
const OTHER = 'b'.repeat(40)

const tmp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'git-info-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

const write = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text)
}

test('no .git -> null', (t) => {
  assert.equal(readGitInfo(tmp(t)), null)
})

test('branch with a loose ref', (t) => {
  const root = tmp(t)
  write(path.join(root, '.git', 'HEAD'), 'ref: refs/heads/main\n')
  write(path.join(root, '.git', 'refs', 'heads', 'main'), `${SHA}\n`)
  assert.deepEqual(readGitInfo(root), { commit: SHA, shortCommit: SHA.slice(0, 7), branch: 'main' })
})

test('branch only in packed-refs', (t) => {
  const root = tmp(t)
  write(path.join(root, '.git', 'HEAD'), 'ref: refs/heads/feature/x\n')
  write(path.join(root, '.git', 'packed-refs'), `# pack-refs with: peeled fully-peeled sorted\n${OTHER} refs/heads/main\n${SHA} refs/heads/feature/x\n^${OTHER}\n`)
  assert.deepEqual(readGitInfo(root), { commit: SHA, shortCommit: SHA.slice(0, 7), branch: 'feature/x' })
})

test('detached HEAD', (t) => {
  const root = tmp(t)
  write(path.join(root, '.git', 'HEAD'), `${SHA}\n`)
  assert.deepEqual(readGitInfo(root), { commit: SHA, shortCommit: SHA.slice(0, 7), branch: null })
})

test('linked worktree: .git file, refs in the common dir', (t) => {
  const base = tmp(t)
  const common = path.join(base, 'main', '.git')
  const gitdir = path.join(common, 'worktrees', 'wt')
  const root = path.join(base, 'wt')
  write(path.join(root, '.git'), `gitdir: ${gitdir}\n`)
  write(path.join(gitdir, 'HEAD'), 'ref: refs/heads/topic\n')
  write(path.join(gitdir, 'commondir'), '../..\n')
  write(path.join(common, 'refs', 'heads', 'topic'), `${SHA}\n`)
  assert.deepEqual(readGitInfo(root), { commit: SHA, shortCommit: SHA.slice(0, 7), branch: 'topic' })
})

test('unborn branch or unreadable HEAD -> commit null', (t) => {
  const root = tmp(t)
  write(path.join(root, '.git', 'HEAD'), 'ref: refs/heads/new\n')
  assert.deepEqual(readGitInfo(root), { commit: null, shortCommit: null, branch: 'new' })
  write(path.join(root, '.git', 'HEAD'), 'garbage\n')
  assert.deepEqual(readGitInfo(root), { commit: null, shortCommit: null, branch: null })
})

test('a ref name cannot walk out of the git directory', (t) => {
  const root = tmp(t)
  write(path.join(root, 'outside'), `${SHA}\n`)
  write(path.join(root, '.git', 'HEAD'), 'ref: ../outside\n')
  assert.equal(readGitInfo(root).commit, null)
})
