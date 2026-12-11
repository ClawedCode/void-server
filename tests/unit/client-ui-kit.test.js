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
