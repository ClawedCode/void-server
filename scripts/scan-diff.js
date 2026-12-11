#!/usr/bin/env node
// Hidden-content scan of what a git range adds (see server/lib/content-scan.js for the checks).
//
//   node scripts/scan-diff.js [range]      scan a range, default origin/main...HEAD
//   node scripts/scan-diff.js --tree <dir> scan a directory (e.g. a plugin before installing it)
//   node scripts/scan-diff.js --tracked    scan every tracked file
//   --strict                               warnings fail too
//
// Exits 1 when any error (or, with --strict, any warning) is found.
const path = require('path')
const { execFileSync } = require('child_process')
const { scanText, scanTree, summarize, formatFinding, isInside, MEDIA } = require('../server/lib/content-scan')

const runGit = (args, { cwd = process.cwd(), env = process.env } = {}) =>
  execFileSync('git', ['-c', 'core.quotePath=false', ...args], { cwd, env, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })

// Added lines with their new-file line numbers, from `git diff -U0` output.
const addedLines = (diff) => {
  const out = []
  let file = null
  let line = 0
  for (const raw of diff.split('\n')) {
    if (raw.startsWith('+++ ')) {
      file = raw === '+++ /dev/null' ? null : raw.slice(6)
      continue
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw)
    if (hunk) {
      line = Number(hunk[1])
      continue
    }
    if (file && raw.startsWith('+')) out.push({ file, line: line++, text: raw.slice(1) })
  }
  return out
}

// `git diff --raw -z` records: ":<old mode> <new mode> <old sha> <new sha> <status>\0<path>\0"
const rawEntries = (text) => {
  const parts = text.split('\0').filter(Boolean)
  const entries = []
  for (let i = 0; i < parts.length; i += 2) {
    const [, newMode, , newSha, status] = parts[i].slice(1).split(' ')
    entries.push({ newMode, newSha, status, file: parts[i + 1] })
  }
  return entries
}

const scanDiff = (range, opts = {}) => {
  const git = (args) => runGit(args, opts)
  const findings = []
  for (const entry of rawEntries(git(['diff', '--raw', '-z', '--no-renames', range]))) {
    if (entry.status === 'D') continue
    if (entry.newMode === '120000') {
      const link = git(['cat-file', '-p', entry.newSha])
      const root = path.resolve('/repo')
      if (!isInside(root, path.resolve(root, path.dirname(entry.file), link))) {
        findings.push({ severity: 'error', kind: 'symlink-escape', file: entry.file, detail: `points outside the tree: ${link}` })
      }
    } else if (entry.newMode === '160000') {
      findings.push({ severity: 'warn', kind: 'submodule', file: entry.file, detail: 'adds or moves a git submodule' })
    } else if (path.basename(entry.file) === '.gitmodules') {
      findings.push({ severity: 'warn', kind: 'submodule', file: entry.file, detail: 'changes submodule declarations' })
    }
  }
  // Binary files show as "-\t-\t<path>" in numstat.
  for (const row of git(['diff', '--numstat', '-z', '--no-renames', range]).split('\0')) {
    const [added, removed, file] = row.split('\t')
    if (added === '-' && removed === '-' && file && !MEDIA.test(file)) {
      findings.push({ severity: 'warn', kind: 'binary-file', file, detail: 'adds or changes a binary file' })
    }
  }
  const diff = git(['diff', '-U0', '--no-color', '--no-ext-diff', '--no-renames', range])
  for (const { file, line, text } of addedLines(diff)) {
    if (path.basename(file) === '.gitmodules') continue
    findings.push(...scanText(text, file, { firstLine: line }))
  }
  return findings
}

const scanTrackedFiles = (opts = {}) => {
  const root = runGit(['rev-parse', '--show-toplevel'], opts).trim()
  const tracked = new Set(runGit(['ls-files', '-z'], { ...opts, cwd: root }).split('\0').filter(Boolean))
  return scanTree(root).filter(f => tracked.has(f.file))
}

const main = (args) => {
  const strict = args.includes('--strict')
  const rest = args.filter(a => a !== '--strict')
  const label = rest[0] === '--tree' ? rest[1] : rest[0] === '--tracked' ? 'tracked files' : rest[0] || 'origin/main...HEAD'
  const findings = rest[0] === '--tree' ? scanTree(rest[1])
    : rest[0] === '--tracked' ? scanTrackedFiles()
      : scanDiff(rest[0] || 'origin/main...HEAD')
  for (const f of findings) console.log(formatFinding(f))
  const { errors, warnings } = summarize(findings)
  console.log(`scan-diff: ${label}: ${errors} error(s), ${warnings} warning(s)`)
  if (errors || (strict && warnings)) process.exit(1)
}

if (require.main === module) main(process.argv.slice(2))

module.exports = { addedLines, scanDiff, scanTrackedFiles }
