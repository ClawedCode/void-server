#!/usr/bin/env node
/**
 * Leak check: keeps private details out of everything that leaves this machine.
 *
 * Patterns
 * - Built-in patterns (absolute user paths, local debug ports, wallet-address-like strings).
 * - Literals from the untracked .leakcheck.local (one per line, '#' comments allowed,
 *   case-insensitive; all-digit entries only match whole numbers).
 * Both apply to every scanned file, commit message, identity and added diff line.
 *
 * .leakcheck.local directives (optional, any number of each)
 *   identity: Name <email>   git author and committer identity must match one of these
 *   remote: <substring>      the push remote URL must contain one of these
 *
 * Modes (combinable; exits 1 on any hit or failed check)
 *   (no mode)                  scan tracked files under SCAN_PATHS
 *   --commit-msg <file>        scan a commit message file (git comment lines are ignored)
 *   --range <rev-list args>    scan commit messages, author/committer names and emails, and
 *                              added diff lines of the commits in range (repeatable;
 *                              e.g. "A..B" or "<sha> --not --remotes=origin")
 *   --identity                 check `git var GIT_AUTHOR_IDENT/GIT_COMMITTER_IDENT`
 *   --remote-url <url>         check the push remote URL
 *
 * Prints one line per hit and exits 1 when anything is found.
 */
const fs = require('fs')
const path = require('path')
const { execFileSync } = require('child_process')

const ROOT = path.join(__dirname, '..')
const LOCAL_FILE = '.leakcheck.local'
const SCAN_PATHS = [
  'plugins/void-plugin-mud/', 'plugins/void-plugin-discord/', 'plugins/void-plugin-finetune/', 'plugins/void-plugin-animation/', 'plugins/void-plugin-cards/', 'plugins/void-plugin-ascii/', 'plugins/void-plugin-livecode/', 'server/', 'client/src/', 'docs/', '.changelog/', 'scripts/',
  'README.md', 'CHANGELOG.md', 'PLAN.md', 'AGENTS.md', 'CLAUDE.md', 'CONTRIBUTING.md'
]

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

const DIRECTIVE = /^(identity|remote):\s*(.*)$/i

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const localLines = (text) => text.split(/\r?\n/)
  .map((raw, i) => ({ value: raw.trim(), line: i + 1 }))
  .filter(({ value }) => value && !value.startsWith('#'))

// One case-insensitive pattern per literal line; all-digit literals (ports) must not sit inside a longer number
const literalPatterns = (text) => localLines(text)
  .filter(({ value }) => !DIRECTIVE.test(value))
  .map(({ value, line }) => ({
    name: `${LOCAL_FILE}:${line}`,
    regex: /^\d+$/.test(value)
      ? new RegExp(`(?<!\\d)${value}(?!\\d)`)
      : new RegExp(escapeRegex(value), 'i')
  }))

// "Name <email>" -> { name, email }; null when malformed
const parseIdent = (text) => {
  const m = /^\s*(.*?)\s*<([^<>]*)>/.exec(text || '')
  return m ? { name: m[1], email: m[2] } : null
}

// Literal patterns plus identity/remote directives; a malformed identity directive is an error
const parseLocal = (text) => {
  const directives = localLines(text).map(({ value, line }) => ({ m: DIRECTIVE.exec(value), line })).filter(d => d.m)
  const identities = directives.filter(d => d.m[1].toLowerCase() === 'identity').map(({ m, line }) => {
    const ident = parseIdent(m[2])
    if (!ident || !ident.name || !ident.email) throw new Error(`${LOCAL_FILE}:${line}: expected "identity: Name <email>"`)
    return ident
  })
  const remotes = directives.filter(d => d.m[1].toLowerCase() === 'remote').map(({ m }) => m[2].trim()).filter(Boolean)
  return { literals: literalPatterns(text), identities, remotes }
}

// Hits as { line (1-based), pattern name }
const checkText = (text, patterns) => text.split('\n').flatMap((content, i) =>
  patterns.filter(p => p.regex.test(content)).map(p => ({ line: i + 1, pattern: p.name })))

const isBinary = (buf) => buf.includes(0)

// Scans repo-relative files under root with built-in patterns plus local literals
const scanFiles = (root, files, literals = []) => files.flatMap(file => {
  const buf = fs.readFileSync(path.join(root, file))
  if (isBinary(buf)) return []
  return checkText(buf.toString('utf8'), [...BUILTIN_PATTERNS, ...literals]).map(hit => ({ file, ...hit }))
})

const git = (cwd, args, env) => execFileSync('git', args, { cwd, env, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })

// Tracked (or staged) files in scope that exist in the working tree
const trackedFiles = (root) => git(root, ['ls-files', '-z', '--', ...SCAN_PATHS])
  .split('\0')
  .filter(file => file && fs.existsSync(path.join(root, file)))

// Commit message as git would store it: comment lines and everything below the scissors line dropped
const stripCommitComments = (text) => {
  const lines = text.split(/\r?\n/)
  const scissors = lines.findIndex(l => /^# -+ >8 -+$/.test(l))
  return (scissors === -1 ? lines : lines.slice(0, scissors)).filter(l => !l.startsWith('#')).join('\n')
}

const scanCommitMessage = (text, literals = []) =>
  checkText(stripCommitComments(text), [...BUILTIN_PATTERNS, ...literals]).map(hit => ({ file: 'commit message', ...hit }))

// Added lines of a unified or combined (--cc) diff as { file, line, text }
const addedLines = (diff) => {
  const out = []
  let file = null
  let inHeader = false
  let width = 1
  let lineNo = 0
  for (const raw of diff.split('\n')) {
    if (raw.startsWith('diff ')) { file = null; inHeader = true; continue }
    if (inHeader && raw.startsWith('+++ ')) { file = raw === '+++ /dev/null' ? null : raw.slice(4).replace(/^b\//, ''); continue }
    const hunk = /^(@{2,}) .* @{2,}/.exec(raw)
    if (hunk) {
      inHeader = false
      width = hunk[1].length - 1
      const starts = [...raw.matchAll(/\+(\d+)/g)]
      lineNo = starts.length ? Number(starts[starts.length - 1][1]) : 0
      continue
    }
    if (inHeader || !file) continue
    const prefix = raw.slice(0, width)
    // Removed lines (any '-') and non-diff lines ("\ No newline") don't count
    if (prefix.length < width || /[^ +]/.test(prefix)) continue
    if (prefix.includes('+')) out.push({ file, line: lineNo, text: raw.slice(width) })
    lineNo++
  }
  return out
}

// Commits selected by rev-list args, with identity fields and full message
const rangeCommits = (cwd, revArgs) => {
  const out = git(cwd, ['log', '-z', '--no-show-signature', '--format=%H%x1f%an%x1f%ae%x1f%cn%x1f%ce%x1f%B', ...revArgs])
  return out.split('\0').filter(Boolean).map(rec => {
    const [sha, an, ae, cn, ce, message] = rec.split('\x1f')
    return { sha, an, ae, cn, ce, message }
  })
}

// Hits in commit messages, author/committer names and emails, and added diff lines
const scanRange = (cwd, revArgs, literals = []) => {
  const patterns = [...BUILTIN_PATTERNS, ...literals]
  return rangeCommits(cwd, revArgs).flatMap(c => {
    const at = (file, hit) => ({ file: `${c.sha.slice(0, 12)} ${file}`, ...hit })
    const idHits = [['author name', c.an], ['author email', c.ae], ['committer name', c.cn], ['committer email', c.ce]]
      .flatMap(([field, value]) => checkText(value, patterns).map(hit => at(field, { ...hit, line: 0 })))
    const msgHits = checkText(c.message, patterns).map(hit => at('message', hit))
    const diff = git(cwd, [
      'show', '--format=', '--no-show-signature', '--no-color', '--no-ext-diff', '--no-textconv',
      '--src-prefix=a/', '--dst-prefix=b/', '--unified=0', '--cc', c.sha
    ])
    const diffHits = addedLines(diff).flatMap(({ file, line, text }) =>
      patterns.filter(p => p.regex.test(text)).map(p => at(file, { line, pattern: p.name })))
    return [...idHits, ...msgHits, ...diffHits]
  })
}

const sameIdent = (a, b) => a.name === b.name && a.email.toLowerCase() === b.email.toLowerCase()

// Problems (strings) when the configured git author/committer is not an allowed identity
const checkIdentity = (cwd, identities, env = process.env) => {
  if (!identities.length) return []
  return ['GIT_AUTHOR_IDENT', 'GIT_COMMITTER_IDENT'].flatMap(variable => {
    const ident = parseIdent(git(cwd, ['var', variable], env))
    if (ident && identities.some(allowed => sameIdent(allowed, ident))) return []
    const shown = ident ? `${ident.name} <${ident.email}>` : 'unknown'
    return [`identity: ${variable} is ${shown}, not an allowed identity in ${LOCAL_FILE}`]
  })
}

// Problems (strings) when the push remote URL contains none of the allowed substrings
const checkRemote = (url, remotes) => {
  if (!remotes.length) return []
  if (url && remotes.some(r => url.includes(r))) return []
  return [`remote: push URL ${url || '(none)'} does not match any allowed remote in ${LOCAL_FILE}`]
}

// .leakcheck.local of this checkout, or of the main checkout when run from a linked worktree
const findLocalFile = (root) => {
  const own = path.join(root, LOCAL_FILE)
  if (fs.existsSync(own)) return own
  const common = git(root, ['rev-parse', '--path-format=absolute', '--git-common-dir']).trim()
  const main = path.join(path.dirname(common), LOCAL_FILE)
  return fs.existsSync(main) ? main : null
}

const parseArgs = (argv) => {
  const opts = { ranges: [], commitMsg: null, identity: false, remoteUrl: null }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    const value = () => {
      if (i + 1 >= argv.length) throw new Error(`${arg} needs a value`)
      return argv[++i]
    }
    if (arg === '--range') opts.ranges.push(value().split(/\s+/).filter(Boolean))
    else if (arg === '--commit-msg') opts.commitMsg = value()
    else if (arg === '--identity') opts.identity = true
    else if (arg === '--remote-url') opts.remoteUrl = value()
    else throw new Error(`unknown argument: ${arg}`)
  }
  return opts
}

// Runs the requested checks; returns { hits, problems }
const run = (argv, root = ROOT, { warn = console.warn } = {}) => {
  const opts = parseArgs(argv)
  const localPath = findLocalFile(root)
  if (!localPath) warn(`leak-check: ${LOCAL_FILE} not found; checking built-in patterns only`)
  const local = localPath ? parseLocal(fs.readFileSync(localPath, 'utf8')) : { literals: [], identities: [], remotes: [] }

  const hits = []
  if (opts.commitMsg) hits.push(...scanCommitMessage(fs.readFileSync(opts.commitMsg, 'utf8'), local.literals))
  opts.ranges.forEach(revArgs => hits.push(...scanRange(root, revArgs, local.literals)))
  if (!opts.commitMsg && !opts.ranges.length && opts.remoteUrl === null) {
    hits.push(...scanFiles(root, trackedFiles(root), local.literals))
  }

  const problems = [
    ...(opts.identity ? checkIdentity(root, local.identities) : []),
    ...(opts.remoteUrl !== null ? checkRemote(opts.remoteUrl, local.remotes) : [])
  ]
  return { hits, problems }
}

const main = () => {
  let result
  try {
    result = run(process.argv.slice(2))
  } catch (err) {
    console.error(`leak-check: ${err.message}`)
    process.exit(1)
  }
  const { hits, problems } = result
  hits.forEach(hit => console.log(`${hit.file}:${hit.line} ${hit.pattern}`))
  problems.forEach(problem => console.log(problem))
  if (hits.length || problems.length) {
    console.error(`leak-check: ${hits.length} potential leak(s), ${problems.length} identity/remote problem(s)`)
    process.exit(1)
  }
  console.log('leak-check: clean')
}

if (require.main === module) main()

module.exports = {
  BUILTIN_PATTERNS, literalPatterns, parseLocal, parseIdent, checkText, scanFiles,
  stripCommitComments, scanCommitMessage, addedLines, scanRange, checkIdentity, checkRemote, run
}
