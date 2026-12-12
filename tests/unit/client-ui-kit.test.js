// Guard: every component in client/src/components/ui is exported from the barrel and listed in the
// README catalog, so the kit stays discoverable.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')

const dir = path.join(__dirname, '../../client/src/components/ui')
const components = fs.readdirSync(dir).filter(f => f.endsWith('.jsx')).map(f => f.replace(/\.jsx$/, ''))
const barrel = fs.readFileSync(path.join(dir, 'index.js'), 'utf8')
const readme = fs.readFileSync(path.join(dir, 'README.md'), 'utf8')

test('the kit has components', () => {
  assert.ok(components.length >= 10, `found ${components.join(', ')}`)
})

test('every ui component is exported from index.js', () => {
  const missing = components.filter(name =>
    !new RegExp(`export\\s*\\{\\s*default as ${name}\\s*\\}\\s*from\\s*'\\./${name}\\.jsx'`).test(barrel))
  assert.deepEqual(missing, [], `add to client/src/components/ui/index.js: ${missing.join(', ')}`)
})

test('every ui component has a README section', () => {
  const missing = components.filter(name => !new RegExp(`^###\\s+${name}\\b`, 'm').test(readme))
  assert.deepEqual(missing, [], `document in client/src/components/ui/README.md: ${missing.join(', ')}`)
})

test('the barrel only points at files that exist', () => {
  const targets = [...barrel.matchAll(/from\s*'\.\/([^']+)'/g)].map(m => m[1])
  const absent = targets.filter(t => !fs.existsSync(path.join(dir, t)))
  assert.deepEqual(absent, [])
})

test('confirm() is exported and documented', () => {
  assert.match(barrel, /\bconfirm\b/)
  assert.match(readme, /confirm\(/)
})

const src = path.join(__dirname, '../../client/src')
const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(entry => {
  const full = path.join(d, entry.name)
  return entry.isDirectory() ? walk(full) : /\.jsx$/.test(entry.name) ? [full] : []
})

// Dialogs are built on the kit Modal (role="dialog", focus trap, Escape, focus restore) or confirm().
// These full-screen layers are not dialogs or have their own layout, so they keep their own markup.
const OWN_OVERLAYS = new Set([
  'components/ui/Modal.jsx',
  'components/ui/MobileDrawer.jsx',
  'components/Navigation.jsx', // backdrop behind the mobile sidebar
  'components/chat/BranchTreeOverlay.jsx', // full-screen tree view
  'components/prompts/HistoryDrawer.jsx', // side drawer (dialog behaviour from useOverlay)
  'pages/walkthroughs/WalkthroughStreamPage.jsx', // full-screen stream page
])

test('no hand-rolled overlay dialogs outside the kit', () => {
  const offenders = walk(src)
    .map(file => path.relative(src, file).split(path.sep).join('/'))
    .filter(rel => !OWN_OVERLAYS.has(rel))
    .filter(rel => /\bfixed inset-0\b/.test(fs.readFileSync(path.join(src, rel), 'utf8')))
  assert.deepEqual(offenders, [], 'use Modal or confirm() from client/src/components/ui')
})

test('every role="dialog" gets its focus trap, Escape and focus restore from useOverlay', () => {
  const missing = walk(src)
    .map(file => ({ rel: path.relative(src, file).split(path.sep).join('/'), text: fs.readFileSync(file, 'utf8') }))
    .filter(({ text }) => /role="dialog"/.test(text) && !/\buseOverlay\(/.test(text))
    .map(({ rel }) => rel)
  assert.deepEqual(missing, [], 'use Modal, or call useOverlay')
})

test('Modal can leave Escape to its content (sign-in terminal)', () => {
  const modal = fs.readFileSync(path.join(dir, 'Modal.jsx'), 'utf8')
  const overlay = fs.readFileSync(path.join(dir, 'useOverlay.js'), 'utf8')
  const terminal = fs.readFileSync(path.join(src, 'components/ai/SigninTerminalModal.jsx'), 'utf8')
  assert.match(modal, /closeOnEscape/)
  assert.match(overlay, /if \(!closeOnEscape\) return/)
  assert.match(terminal, /<Modal\b[^>]*closeOnEscape=\{false\}/)
})
