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

// Dialogs are built on the kit Modal (role="dialog", focus trap, Escape, focus restore) or confirm().
// These full-screen layers are not dialogs, or cannot give up Escape and Tab, so they keep their own.
const OWN_OVERLAYS = new Set([
  'components/ui/Modal.jsx',
  'components/ui/MobileDrawer.jsx',
  'components/Navigation.jsx', // backdrop behind the mobile sidebar
  'components/chat/BranchTreeOverlay.jsx', // full-screen tree view
  'components/prompts/HistoryDrawer.jsx', // side drawer
  'components/ai/SigninTerminalModal.jsx', // the terminal needs Escape and Tab
  'pages/walkthroughs/WalkthroughStreamPage.jsx', // full-screen stream page
])

test('no hand-rolled overlay dialogs outside the kit', () => {
  const src = path.join(__dirname, '../../client/src')
  const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name)
    return entry.isDirectory() ? walk(full) : /\.jsx$/.test(entry.name) ? [full] : []
  })
  const offenders = walk(src)
    .map(file => path.relative(src, file).split(path.sep).join('/'))
    .filter(rel => !OWN_OVERLAYS.has(rel))
    .filter(rel => /\bfixed inset-0\b/.test(fs.readFileSync(path.join(src, rel), 'utf8')))
  assert.deepEqual(offenders, [], 'use Modal or confirm() from client/src/components/ui')
})
