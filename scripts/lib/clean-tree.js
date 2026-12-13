// Clean-tree guard for test runs: snapshot `git status` (tracked changes plus untracked, non-ignored
// files, each with a content hash) before the run, compare after, and fail the run when the tests
// created, changed, deleted or reverted anything. Files already dirty before the run are only flagged
// when their content changes during it. Outside a git checkout of `root` (Docker builds, archive
// installs) it does nothing.
const { spawnSync } = require('child_process')
const crypto = require('crypto')
const fs = require('fs')
const path = require('path')
const { withoutGitLocation } = require('./git-env')

// Always the checkout at `root`, even when a git hook's GIT_DIR or index is in the environment
const git = (root, args) => spawnSync('git', ['-C', root, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: withoutGitLocation(process.env) })

const isCheckoutRoot = (root) => {
  const top = git(root, ['rev-parse', '--show-toplevel'])
  return top.status === 0 && top.stdout.trim() === fs.realpathSync(root)
}

const fingerprint = (file) => {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false })
  if (!stat) return 'missing'
  if (stat.isSymbolicLink()) return `link:${fs.readlinkSync(file)}`
  if (!stat.isFile()) return 'dir' // a submodule: its own status letters still show changes
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

/**
 * @param {string} root repository root
 * @returns {Map<string, {status: string, hash: string}> | null} changed paths, or null outside a checkout of root
 */
const snapshotTree = (root) => {
  if (!isCheckoutRoot(root)) return null
  const out = git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all'])
  if (out.status !== 0) return null
  const entries = new Map()
  const records = out.stdout.split('\0')
  for (let i = 0; i < records.length; i++) {
    const record = records[i]
    if (!record) continue
    const status = record.slice(0, 2)
    const file = record.slice(3)
    if (status[0] === 'R' || status[0] === 'C') i++ // -z puts the origin path of a rename/copy next
    entries.set(file, { status, hash: fingerprint(path.join(root, file)) })
  }
  return entries
}

const changeOf = (status) => {
  if (status === '??' || status[0] === 'A') return 'created'
  if (status.includes('D')) return 'deleted'
  if (status[0] === 'R') return 'renamed'
  return 'modified'
}

/** @returns {Array<{file: string, status: string, change: string}>} sorted by path */
const diffSnapshots = (before, after) => {
  const changes = []
  for (const [file, now] of after) {
    const was = before.get(file)
    if (was && was.status === now.status && was.hash === now.hash) continue
    // A file that existed before and after (say, an untracked scratch file) was modified, whatever its status
    const change = was && was.hash !== 'missing' && now.hash !== 'missing' ? 'modified' : changeOf(now.status)
    changes.push({ file, status: now.status, change })
  }
  for (const [file, was] of before) {
    if (!after.has(file)) changes.push({ file, status: was.status, change: 'reverted' })
  }
  return changes.sort((a, b) => a.file.localeCompare(b.file))
}

/**
 * Run `run` (returns an exit status, or a promise of one) and fail it if it changed the working tree.
 * @returns {number|Promise<number>} the run's status, or 1 when a passing run left the tree changed
 */
const checkCleanTree = (root, run, { log = console.error, label = 'test run' } = {}) => {
  const before = snapshotTree(root)
  const finish = (status) => {
    const after = before && snapshotTree(root)
    if (!after) return status
    const changes = diffSnapshots(before, after)
    if (!changes.length) return status
    log(`❌ The ${label} changed ${changes.length} file(s) in the working tree. Tests must write only to temp dirs or ignored paths:`)
    for (const c of changes) log(`   ${c.status} ${c.file} (${c.change})`)
    return status || 1
  }
  const status = run()
  return typeof status?.then === 'function' ? status.then(finish) : finish(status)
}

module.exports = { snapshotTree, diffSnapshots, checkCleanTree }
