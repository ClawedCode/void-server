// Guard: relative links in the docs point at files that exist, and so do the repo paths the agent and
// contributor docs name in backticks.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { execFileSync, spawnSync } = require('child_process')

const ROOT = path.join(__dirname, '../../..')

const trackedFiles = (...patterns) => execFileSync('git', ['ls-files', '-z', '--', ...patterns], { cwd: ROOT, encoding: 'utf8' })
  .split('\0').filter(f => f && fs.existsSync(path.join(ROOT, f)))

const markdownFiles = () => trackedFiles('*.md').filter(f => !f.startsWith('tests/e2e/reports/'))

const withoutFences = (text) => text.replace(/```[\s\S]*?```/g, '')

test('relative markdown links resolve', () => {
  const broken = []
  for (const file of markdownFiles()) {
    const text = withoutFences(fs.readFileSync(path.join(ROOT, file), 'utf8')).replace(/`[^`\n]*`/g, '')
    for (const m of text.matchAll(/\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
      const target = m[1].split('#')[0]
      if (!target || /^[a-z][a-z0-9+.-]*:/i.test(target)) continue
      const resolved = target.startsWith('/') ? path.join(ROOT, target) : path.resolve(path.dirname(path.join(ROOT, file)), decodeURI(target))
      if (!fs.existsSync(resolved)) broken.push(`${file} -> ${m[1]}`)
    }
  }
  assert.deepEqual(broken, [])
})

// Docs whose backticked paths are checked: every AGENTS.md, the top-level guides and docs/*.md
const PATH_DOCS = (file) => /(^|\/)AGENTS\.md$/.test(file) || /^docs\/[^/]+\.md$/.test(file) ||
  ['README.md', 'CONTRIBUTING.md'].includes(file)

// Intentional examples that name a file that is not meant to exist
const ALLOWED = new Set([
  'docs/DATA.md: scripts/migrations/NNN-short-name.js'
])

// `server/lib/x.js`, `client/src/App.jsx:12`, `docs/DATA.md#ledger`, `scripts/migrations/` -> a repo path. Spans
// with spaces, placeholders (<name>, NNN is allow-listed), globs, URLs or options are not paths. A path counts when
// its first segment is a tracked top-level entry (data/ excepted: it is user data), or, for a doc in a
// subdirectory, an entry of that directory (`routes/` in server/AGENTS.md).
const pathCandidates = (file, topLevel) => {
  const docDir = path.dirname(file)
  const found = []
  for (const m of withoutFences(fs.readFileSync(path.join(ROOT, file), 'utf8')).matchAll(/`([^`\n]+)`/g)) {
    const span = m[1].trim()
    if (/[\s*<>{}$|,;'"()[\]?=…@]|\.\.\.|:\/\/|^[-./~]/.test(span) || !span.includes('/')) continue
    const rel = span.replace(/[:#].*$/, '').replace(/\/$/, '')
    const first = rel.split('/')[0]
    let base = null
    if (first !== 'data' && topLevel.has(first)) base = ''
    else if (docDir !== '.' && fs.existsSync(path.join(ROOT, docDir, first))) base = docDir
    // A trailing / stays on the target: .gitignore patterns such as tests/e2e/reports/ match directories only
    if (base !== null) found.push({ span, target: path.join(base, rel) + (span.endsWith('/') ? '/' : '') })
  }
  return found
}

test('repo paths named in backticks in AGENTS.md and the docs exist', () => {
  const topLevel = new Set(trackedFiles('.').map(f => f.split('/')[0]))
  const missing = []
  for (const file of markdownFiles().filter(PATH_DOCS)) {
    for (const { span, target } of pathCandidates(file, topLevel)) {
      if (!fs.existsSync(path.join(ROOT, target)) && !ALLOWED.has(`${file}: ${span}`)) missing.push({ file, span, target })
    }
  }
  // Generated or local-only paths (client/dist, tests/e2e/reports/) are ignored by the repo's .gitignore: naming them
  // is fine. A global excludes file is left out, so the result is the same on every machine and in CI.
  const ignored = new Set(missing.length
    ? spawnSync('git', ['-c', `core.excludesFile=${os.devNull}`, 'check-ignore', '--stdin'], { cwd: ROOT, input: missing.map(m => m.target).join('\n'), encoding: 'utf8' })
      .stdout.split('\n').filter(Boolean)
    : [])
  assert.deepEqual(missing.filter(m => !ignored.has(m.target)).map(m => `${m.file}: ${m.span}`), [])
})
