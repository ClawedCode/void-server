// Git for the checkout void-server runs from, and nothing else: status, diffs, stage, unstage and commit.
//
// Every call is `git` with a fixed argument array (exec.js), run in the checkout root after checking that the root
// is the top of its repository. Paths come from the request only after they pass checkRelativePath, are listed in
// the current status and do not resolve outside the repository through a symlink; they always follow `--`, and
// --literal-pathspecs keeps `*` or `:(magic)` from matching anything but that name. The commit message goes on
// stdin (`commit -F -`), never on the command line. Nothing here skips hooks, amends, pushes, fetches, switches
// branches, resets or checks out files, and the branch and upstream are read only.
const fs = require('fs')
const path = require('path')
const { httpError } = require('./errors')

const MAX_PATHS = 500
const MAX_PATH_CHARS = 4096
const MAX_MESSAGE_CHARS = 10000
const MAX_DIFF_BYTES = 512 * 1024
const MAX_DIFF_LINES = 4000
const COMMIT_TIMEOUT_MS = 5 * 60 * 1000
const CONTROL = /[\u0000-\u001f\u007f]/
const MESSAGE_CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/

// Variables that would point git at another repository, index or work tree
const LOCATION_VARS = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_COMMON_DIR', 'GIT_NAMESPACE', 'GIT_PREFIX']

const gitEnv = (source = process.env) => {
  const env = { ...source, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' }
  for (const name of LOCATION_VARS) delete env[name]
  return env
}

// 'a b c rest of line' split into n fields, the last holding the rest (paths may contain spaces)
const fields = (record, n) => {
  const parts = record.split(' ')
  return [...parts.slice(0, n - 1), parts.slice(n - 1).join(' ')]
}

const entry = (filePath, xy, kind, origPath = null) => ({
  path: filePath,
  origPath,
  index: xy[0],
  worktree: xy[1],
  staged: kind !== 'untracked' && xy[0] !== '.',
  unstaged: kind === 'untracked' || xy[1] !== '.',
  kind
})

// `git status --porcelain=v2 --branch -z` output -> { branch, detached, oid, upstream, ahead, behind, files }
const parsePorcelainV2 = (text) => {
  const status = { branch: null, detached: false, oid: null, upstream: null, ahead: null, behind: null, files: [] }
  const records = String(text).split('\0')
  for (let i = 0; i < records.length; i++) {
    const record = records[i]
    if (record.startsWith('# branch.oid ')) {
      const oid = record.slice(13)
      status.oid = oid === '(initial)' ? null : oid
    } else if (record.startsWith('# branch.head ')) {
      const head = record.slice(14)
      status.detached = head === '(detached)'
      status.branch = status.detached ? null : head
    } else if (record.startsWith('# branch.upstream ')) {
      status.upstream = record.slice(18)
    } else if (record.startsWith('# branch.ab ')) {
      const m = /^\+(\d+) -(\d+)$/.exec(record.slice(12))
      if (m) [status.ahead, status.behind] = [Number(m[1]), Number(m[2])]
    } else if (record.startsWith('1 ')) {
      const f = fields(record, 9)
      status.files.push(entry(f[8], f[1], 'changed'))
    } else if (record.startsWith('2 ')) {
      const f = fields(record, 10)
      status.files.push(entry(f[9], f[1], 'renamed', records[++i] ?? null))
    } else if (record.startsWith('u ')) {
      const f = fields(record, 11)
      status.files.push(entry(f[10], f[1], 'conflicted'))
    } else if (record.startsWith('? ')) {
      status.files.push(entry(record.slice(2), '??', 'untracked'))
    }
  }
  return status
}

const DIFF_TYPES = { '+': 'add', '-': 'del' }

// A unified diff -> { lines: [{ type: 'add' | 'del' | 'same', text }], truncated } for the DiffViewer, without the
// per-file header lines (diff --git, index, ---, +++, mode lines); hunk headers and notes stay as context lines.
const parseUnifiedDiff = (text) => {
  const lines = []
  let inHeader = false
  let truncated = false
  for (const line of String(text).split('\n')) {
    if (line.startsWith('diff --git ') || line.startsWith('diff --cc ')) {
      inHeader = true
      continue
    }
    if (line.startsWith('@@')) inHeader = false
    if (inHeader && !line.startsWith('Binary files ')) continue
    if (!line && !lines.length) continue
    if (lines.length === MAX_DIFF_LINES) {
      truncated = true
      break
    }
    const type = line.startsWith('@@') ? 'same' : (DIFF_TYPES[line[0]] || 'same')
    const body = line.startsWith('@@') || line.startsWith('\\') || line.startsWith('Binary files ') ? line : line.slice(1)
    lines.push({ type, text: body })
  }
  while (lines.length && lines[lines.length - 1].type === 'same' && lines[lines.length - 1].text === '') lines.pop()
  return { lines, truncated }
}

// Why a repository-relative path from a request is refused, or null
const checkRelativePath = (value) => {
  if (typeof value !== 'string' || !value || value.length > MAX_PATH_CHARS) return 'paths must be non-empty text'
  if (CONTROL.test(value)) return 'paths may not contain control characters'
  if (value.startsWith('-')) return 'paths may not start with "-"'
  if (value.startsWith('/') || path.isAbsolute(value) || value.includes('\\')) return 'paths must be relative to the repository, with "/" separators'
  if (value.startsWith(':')) return 'paths may not start with ":"'
  const segments = value.split('/')
  if (segments.some(s => s === '' || s === '.' || s === '..')) return 'paths may not contain "..", "." or empty segments'
  if (segments[0] === '.git') return 'paths inside .git are refused'
  return null
}

const isInside = (base, target) => target === base || target.startsWith(base + path.sep)

// The real location of a repository path, following symlinks (a dangling link has none)
const realLocation = (full) => {
  const stat = fs.lstatSync(full, { throwIfNoEntry: false })
  if (stat?.isSymbolicLink()) return fs.existsSync(full) ? fs.realpathSync(full) : null
  let dir = path.dirname(full)
  while (!fs.existsSync(dir)) dir = path.dirname(dir)
  return path.join(fs.realpathSync(dir), path.relative(dir, full))
}

function createGit ({ root, run, env = gitEnv() }) {
  const git = (args, options = {}) => run('git', ['--literal-pathspecs', '-c', 'core.fsmonitor=false', '-c', 'core.quotepath=off', ...args], { cwd: root, env, ...options })

  const failure = (result, what) => {
    const detail = `${result.stderr}\n${result.stdout}`.trim().slice(-2000)
    return httpError(422, `${what} failed${detail ? `: ${detail}` : ` (${result.code})`}`)
  }

  // The root must be the top of a git work tree, so no request can reach a repository around or beside it
  const assertCheckout = async () => {
    const result = await git(['rev-parse', '--show-toplevel'])
    const top = result.code === 0 ? result.stdout.trim() : ''
    const same = top && fs.existsSync(top) && fs.realpathSync(top) === fs.realpathSync(root)
    if (!same) throw httpError(409, 'void-server is not running from the top of a git checkout')
  }

  const status = async () => {
    await assertCheckout()
    const result = await git(['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all'])
    if (result.code !== 0) throw failure(result, 'git status')
    return parsePorcelainV2(result.stdout)
  }

  // The status entries the request names, after every check; 400 for anything else
  const resolveEntries = async (paths) => {
    if (!Array.isArray(paths) || !paths.length || paths.length > MAX_PATHS) throw httpError(400, `paths must be a list of 1 to ${MAX_PATHS} paths`)
    const current = await status()
    const realRoot = fs.realpathSync(root)
    return paths.map((p) => {
      const problem = checkRelativePath(p)
      if (problem) throw httpError(400, `${JSON.stringify(String(p).slice(0, 200))}: ${problem}`)
      const found = current.files.find(f => f.path === p)
      if (!found) throw httpError(400, `${JSON.stringify(p)} is not in git status`)
      const real = realLocation(path.join(root, p))
      if (!real || !isInside(realRoot, real)) throw httpError(400, `${JSON.stringify(p)} resolves outside the repository`)
      return found
    })
  }

  const diff = async ({ path: filePath, staged = false } = {}) => {
    const [file] = await resolveEntries([filePath])
    const common = ['--no-color', '--no-ext-diff', '--no-textconv']
    const paths = file.origPath ? [file.origPath, file.path] : [file.path]
    const args = file.kind === 'untracked'
      ? ['diff', '--no-index', ...common, '--', '/dev/null', file.path]
      : ['diff', ...(staged ? ['--cached'] : []), '-M', ...common, '--', ...paths]
    const result = await git(args, { maxBuffer: MAX_DIFF_BYTES })
    // --no-index exits 1 when the files differ
    if (result.code !== 0 && !(file.kind === 'untracked' && result.code === 1)) throw failure(result, 'git diff')
    const parsed = parseUnifiedDiff(result.stdout)
    return { path: file.path, staged: Boolean(staged), lines: parsed.lines, truncated: parsed.truncated || result.truncated }
  }

  const stage = async (paths) => {
    const files = await resolveEntries(paths)
    const result = await git(['add', '--', ...files.map(f => f.path)])
    if (result.code !== 0) throw failure(result, 'git add')
    return { staged: files.map(f => f.path) }
  }

  const unstage = async (paths) => {
    const files = await resolveEntries(paths)
    const notStaged = files.find(f => !f.staged)
    if (notStaged) throw httpError(400, `${JSON.stringify(notStaged.path)} is not staged`)
    const targets = files.flatMap(f => (f.origPath ? [f.origPath, f.path] : [f.path]))
    const result = await git(['restore', '--staged', '--', ...targets])
    if (result.code !== 0) throw failure(result, 'git restore --staged')
    return { unstaged: files.map(f => f.path) }
  }

  // Commits what is staged, as the configured git identity, with the repository's hooks. -> { sha, files }
  const commit = async (message) => {
    if (typeof message !== 'string' || !message.trim() || message.length > MAX_MESSAGE_CHARS || MESSAGE_CONTROL.test(message)) {
      throw httpError(400, `message must be text of 1 to ${MAX_MESSAGE_CHARS} characters without control characters`)
    }
    const staged = (await status()).files.filter(f => f.staged)
    if (!staged.length) throw httpError(409, 'Nothing is staged')
    const result = await git(['commit', '-F', '-'], { stdin: message, timeout: COMMIT_TIMEOUT_MS })
    if (result.code !== 0) throw failure(result, 'git commit')
    const head = await git(['rev-parse', 'HEAD'])
    return { sha: head.stdout.trim(), files: staged.length }
  }

  return { status, diff, stage, unstage, commit }
}

module.exports = { createGit, gitEnv, parsePorcelainV2, parseUnifiedDiff, checkRelativePath }
