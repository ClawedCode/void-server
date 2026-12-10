#!/usr/bin/env node
/**
 * Leak check: scans tracked files for private details that must never be committed.
 *
 * - Built-in patterns (absolute user paths, local debug ports, wallet-address-like
 *   strings) apply to every scanned file.
 * - Literals from the untracked .leakcheck.local (one per line, '#' comments allowed,
 *   case-insensitive) apply to the MUD plugin only.
 *
 * Prints `file:line pattern` per hit and exits 1 when anything is found.
 */
const fs = require('fs')
const path = require('path')
const { execFileSync } = require('child_process')

const ROOT = path.join(__dirname, '..')
const LOCAL_FILE = '.leakcheck.local'
const SCAN_DIRS = ['plugins/void-plugin-mud/', 'server/', 'client/src/', 'docs/']
const LITERAL_DIRS = ['plugins/void-plugin-mud/']

const BASE58 = '(?=[1-9A-HJ-NP-Za-km-z]*\\d)[1-9A-HJ-NP-Za-km-z]{32,44}'
const WALLET_WORD = '(?:[Ww]allet|WALLET|[Aa]ddress|ADDRESS|[Dd]eposit|DEPOSIT)'

const BUILTIN_PATTERNS = [
  { name: 'absolute user path', regex: /\/Users\/[^/\s]+/ },
  { name: 'local debug port', regex: /localhost:92\d\d/ },
  {
    name: 'wallet address',
    regex: new RegExp(`${WALLET_WORD}.{0,40}?(?<![1-9A-Za-z])${BASE58}(?![1-9A-Za-z])|(?<![1-9A-Za-z])${BASE58}(?![1-9A-Za-z]).{0,40}?${WALLET_WORD}`)
  }
]

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// One case-insensitive pattern per non-comment line; all-digit literals (ports) must not sit inside a longer number
const literalPatterns = (text) => text.split(/\r?\n/)
  .map((raw, i) => ({ literal: raw.trim(), line: i + 1 }))
  .filter(({ literal }) => literal && !literal.startsWith('#'))
  .map(({ literal, line }) => ({
    name: `${LOCAL_FILE}:${line}`,
    regex: /^\d+$/.test(literal)
      ? new RegExp(`(?<!\\d)${literal}(?!\\d)`)
      : new RegExp(escapeRegex(literal), 'i')
  }))

// Hits as { line (1-based), pattern name }
const checkText = (text, patterns) => text.split('\n').flatMap((content, i) =>
  patterns.filter(p => p.regex.test(content)).map(p => ({ line: i + 1, pattern: p.name })))

const isBinary = (buf) => buf.includes(0)

// Scans repo-relative files under root; literal patterns only apply inside LITERAL_DIRS
const scanFiles = (root, files, literals = []) => files.flatMap(file => {
  const buf = fs.readFileSync(path.join(root, file))
  if (isBinary(buf)) return []
  const patterns = LITERAL_DIRS.some(dir => file.startsWith(dir)) ? [...BUILTIN_PATTERNS, ...literals] : BUILTIN_PATTERNS
  return checkText(buf.toString('utf8'), patterns).map(hit => ({ file, ...hit }))
})

// Tracked (or staged) files in scope that exist in the working tree
const trackedFiles = (root) => execFileSync('git', ['ls-files', '-z', '--', ...SCAN_DIRS], { cwd: root, encoding: 'utf8' })
  .split('\0')
  .filter(file => file && fs.existsSync(path.join(root, file)))

const main = () => {
  const localPath = path.join(ROOT, LOCAL_FILE)
  const hasLocal = fs.existsSync(localPath)
  if (!hasLocal) console.warn(`leak-check: ${LOCAL_FILE} not found; checking built-in patterns only`)
  const literals = hasLocal ? literalPatterns(fs.readFileSync(localPath, 'utf8')) : []

  const hits = scanFiles(ROOT, trackedFiles(ROOT), literals)
  hits.forEach(hit => console.log(`${hit.file}:${hit.line} ${hit.pattern}`))
  if (hits.length) {
    console.error(`leak-check: ${hits.length} potential leak(s) found`)
    process.exit(1)
  }
  console.log('leak-check: clean')
}

if (require.main === module) main()

module.exports = { BUILTIN_PATTERNS, literalPatterns, checkText, scanFiles }
