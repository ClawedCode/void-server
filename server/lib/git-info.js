// Current commit and branch read straight from .git (no git binary, no shell). Handles a normal
// checkout, a linked worktree (.git file + commondir) and refs kept only in packed-refs.
// Returns null when there is no readable .git.
const fs = require('fs')
const path = require('path')

const SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/
const REF = /^refs\/[A-Za-z0-9._/-]+$/

const readText = (file) => (fs.existsSync(file) && fs.statSync(file).isFile() ? fs.readFileSync(file, 'utf8').trim() : null)

// The checkout's own git dir: .git itself, or the directory a `gitdir:` file points at.
const gitDirOf = (root) => {
  const dotGit = path.join(root, '.git')
  if (!fs.existsSync(dotGit)) return null
  if (fs.statSync(dotGit).isDirectory()) return dotGit
  const pointer = /^gitdir:\s*(.+)$/m.exec(readText(dotGit) || '')
  return pointer ? path.resolve(root, pointer[1].trim()) : null
}

// Loose ref first (worktree dir, then common dir), then packed-refs in the common dir.
const resolveRef = (gitDir, commonDir, ref) => {
  if (!REF.test(ref) || ref.split('/').includes('..')) return null
  for (const dir of [gitDir, commonDir]) {
    const value = readText(path.join(dir, ref))
    if (value && SHA.test(value)) return value
  }
  const packed = readText(path.join(commonDir, 'packed-refs')) || ''
  const line = packed.split('\n').find(l => l.endsWith(` ${ref}`) && SHA.test(l.split(' ')[0]))
  return line ? line.split(' ')[0] : null
}

const readGitInfo = (root) => {
  const gitDir = gitDirOf(root)
  if (!gitDir || !fs.existsSync(gitDir)) return null
  const common = readText(path.join(gitDir, 'commondir'))
  const commonDir = common ? path.resolve(gitDir, common) : gitDir
  const head = readText(path.join(gitDir, 'HEAD')) || ''
  const symbolic = /^ref:\s*(\S+)$/.exec(head)
  const commit = symbolic ? resolveRef(gitDir, commonDir, symbolic[1]) : (SHA.test(head) ? head : null)
  const branch = symbolic && symbolic[1].startsWith('refs/heads/') ? symbolic[1].slice('refs/heads/'.length) : null
  return { commit, shortCommit: commit ? commit.slice(0, 7) : null, branch }
}

module.exports = { readGitInfo }
