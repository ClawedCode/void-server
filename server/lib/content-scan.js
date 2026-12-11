// Hidden-content scan for code we didn't write: third-party plugins on install or update, and PR diffs
// in CI (scripts/scan-diff.js). Looks for what a reviewer reading the code would miss:
//   error  bidi-control      Unicode direction overrides that make code read differently than it runs
//   error  symlink-escape    a symlink pointing outside the scanned tree
//   warn   invisible-char    zero-width and other invisible characters (emoji joiners are allowed)
//   warn   encoded-payload   a long base64 or hex run, the usual shape of a smuggled payload
//   warn   binary-file       a binary that isn't a known media or font type
//   warn   submodule         a .gitmodules file
const fs = require('fs')
const path = require('path')

const BIDI = /[\u202A-\u202E\u2066-\u2069]/g
const INVISIBLE = /[\u00AD\u180E\u200B-\u200D\u2060-\u2064\uFEFF]|\uDB40[\uDC00-\uDC7F]/g
const PICTOGRAPH = /\p{Extended_Pictographic}|\uFE0F|[\u{1F3FB}-\u{1F3FF}]/u
const PAYLOAD = /[A-Za-z0-9+/]{200,}={0,2}|[0-9A-Fa-f]{200,}/
const PAYLOAD_EXEMPT = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml)$|\.map$/
const MEDIA = /\.(png|jpe?g|gif|webp|avif|ico|bmp|svg|woff2?|ttf|otf|eot|mp3|wav|ogg|flac|m4a|mp4|webm|mov|pdf)$/i
const SKIP_DIRS = new Set(['node_modules', '.git'])
const MAX_TEXT_BYTES = 2 * 1024 * 1024

const codepoint = (ch) => `U+${ch.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}`

// A zero-width joiner between two pictographs is part of an emoji sequence, not hidden content.
const isEmojiJoiner = (line, index) => line[index] === '\u200D' &&
  PICTOGRAPH.test(line.slice(Math.max(0, index - 2), index)) &&
  PICTOGRAPH.test(line.slice(index + 1, index + 3))

const scanLine = (line, file, lineNumber, { leadingBom = false } = {}) => {
  const findings = []
  const at = (severity, kind, index, detail) =>
    findings.push({ severity, kind, file, line: lineNumber, column: index + 1, detail })
  for (const m of line.matchAll(BIDI)) at('error', 'bidi-control', m.index, `bidirectional control ${codepoint(m[0])}`)
  for (const m of line.matchAll(INVISIBLE)) {
    if (leadingBom && m.index === 0 && m[0] === '\uFEFF') continue
    if (isEmojiJoiner(line, m.index)) continue
    at('warn', 'invisible-char', m.index, `invisible character ${codepoint(m[0])}`)
  }
  if (!PAYLOAD_EXEMPT.test(file)) {
    const m = PAYLOAD.exec(line)
    if (m) at('warn', 'encoded-payload', m.index, `${m[0].length}-character encoded run`)
  }
  return findings
}

// Findings for one text; `firstLine` numbers lines when the text is an excerpt (e.g. added diff lines).
const scanText = (text, file, { firstLine = 1 } = {}) => text.split('\n').flatMap((line, i) =>
  scanLine(line, file, firstLine + i, { leadingBom: i === 0 && firstLine === 1 }))

const isInside = (root, target) => {
  const rel = path.relative(root, target)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

// roots: the tree as given and its real path (they differ when the tree sits under a symlinked dir)
const scanFile = (roots, abs, rel) => {
  const stat = fs.lstatSync(abs)
  if (stat.isSymbolicLink()) {
    const link = fs.readlinkSync(abs)
    const target = path.resolve(path.dirname(abs), link)
    return roots.some(root => isInside(root, target)) ? [] : [{ severity: 'error', kind: 'symlink-escape', file: rel, detail: `points outside the tree: ${link}` }]
  }
  if (!stat.isFile()) return []
  if (path.basename(rel) === '.gitmodules') return [{ severity: 'warn', kind: 'submodule', file: rel, detail: 'declares git submodules' }]
  if (stat.size > MAX_TEXT_BYTES) return []
  const bytes = fs.readFileSync(abs)
  if (bytes.subarray(0, 8000).includes(0)) {
    return MEDIA.test(rel) ? [] : [{ severity: 'warn', kind: 'binary-file', file: rel, detail: `${stat.size}-byte binary` }]
  }
  return scanText(bytes.toString('utf8'), rel)
}

// Walks `root` without following symlinks, skipping node_modules and .git.
const scanTree = (root) => {
  const base = fs.realpathSync(root)
  const roots = [base, path.resolve(root)]
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const abs = path.join(dir, entry.name)
    const rel = path.relative(base, abs).split(path.sep).join('/')
    if (entry.isDirectory()) return SKIP_DIRS.has(entry.name) ? [] : walk(abs)
    return scanFile(roots, abs, rel)
  })
  return walk(base).sort((a, b) => a.file.localeCompare(b.file) || (a.line ?? 0) - (b.line ?? 0))
}

const summarize = (findings) => ({
  errors: findings.filter(f => f.severity === 'error').length,
  warnings: findings.filter(f => f.severity === 'warn').length
})

const formatFinding = (f) => `${f.severity === 'error' ? 'ERROR' : 'warn '} ${f.kind.padEnd(16)} ${f.file}${f.line ? `:${f.line}:${f.column}` : ''}  ${f.detail}`

module.exports = { scanText, scanTree, summarize, formatFinding, isInside, MEDIA }
