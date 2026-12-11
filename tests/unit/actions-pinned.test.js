// Every third-party GitHub Action must be pinned to a full commit SHA with a `# vX.Y.Z` comment.
// Local actions (./path) and docker:// images are exempt.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')

const WORKFLOWS_DIR = path.join(__dirname, '../../.github/workflows')

const USES_LINE = /^\s*(?:-\s*)?uses:\s*(['"]?)([^'"\s#]+)\1\s*(#.*)?$/

// Problems as `file:line message` for each `uses:` that is not SHA-pinned
const findUnpinned = (file, text) => text.split(/\r?\n/).flatMap((line, i) => {
  const m = line.match(USES_LINE)
  if (!m) return []
  const [, , ref, comment] = m
  if (ref.startsWith('./') || ref.startsWith('docker://')) return []
  const at = `${file}:${i + 1}`
  const [, version] = ref.split('@')
  if (!/^[0-9a-f]{40}$/.test(version || '')) return [`${at} ${ref} is not pinned to a 40-hex commit SHA`]
  if (!/^#\s*v\d+(\.\d+)*\b/.test(comment || '')) return [`${at} ${ref} lacks a trailing "# vX.Y.Z" comment`]
  return []
})

const workflowFiles = () => fs.readdirSync(WORKFLOWS_DIR).filter(f => /\.ya?ml$/.test(f))

test('findUnpinned flags tags, branches and missing version comments only', () => {
  const sha = 'a'.repeat(40)
  const text = [
    '      - uses: actions/checkout@v4',
    `      - uses: actions/checkout@${sha} # v4.4.0`,
    '        uses: "owner/repo/sub@main"',
    `        uses: owner/repo@${sha}`,
    '      - uses: ./.github/actions/local',
    '      - uses: docker://alpine:3.20',
    `    uses: owner/repo/.github/workflows/ci.yml@${sha.slice(0, 7)} # v1`
  ].join('\n')
  assert.deepEqual(findUnpinned('x.yml', text).map(p => p.split(' ')[0]), ['x.yml:1', 'x.yml:3', 'x.yml:4', 'x.yml:7'])
})

test('all workflow actions are pinned to commit SHAs', () => {
  const files = workflowFiles()
  assert.ok(files.length > 0, 'no workflow files found')
  const problems = files.flatMap(f => findUnpinned(f, fs.readFileSync(path.join(WORKFLOWS_DIR, f), 'utf8')))
  assert.deepEqual(problems, [])
})
