const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { checkText, BUILTIN_PATTERNS, literalPatterns, scanFiles } = require('../../scripts/leak-check')

test('checkText flags /Users/ path and localhost:9222', () => {
  const text = [
    'const ok = 1',
    "const p = '/Users/someone/projects/x'",
    'fetch("http://localhost:9222/json")',
    'const port = 4401'
  ].join('\n')
  const hits = checkText(text, BUILTIN_PATTERNS)
  assert.deepEqual(hits.map(h => h.line), [2, 3])
})

test('checkText flags base58 strings next to wallet words only', () => {
  const addr = '7Xq9mZt4kB2wR8vN3cH6pJ5fK1gD9sYaE4uK2rTzW8xQ'
  const hits = checkText([`wallet: "${addr}"`, `id: "${addr}"`, `${addr} deposit`].join('\n'), BUILTIN_PATTERNS)
  assert.deepEqual(hits.map(h => h.line), [1, 3])
})

test('checkText flags literal from local list', () => {
  const patterns = literalPatterns('# comment\n\nSecretHandle42\n4321\n')
  const hits = checkText('hello secrethandle42 there\nseed 1743219\nport 4321', patterns)
  assert.deepEqual(hits.map(h => h.line), [1, 3])
  assert.equal(hits[0].pattern, '.leakcheck.local:3')
})

test('scanFiles applies local literals only inside the MUD plugin', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'leak-check-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const files = {
    'plugins/void-plugin-mud/starter/themes.json': '{"author": "SecretHandle42"}',
    'server/index.js': '// SecretHandle42 is fine here\nconst home = "/Users/someone/x"',
    'docs/clean.md': 'nothing to see'
  }
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true })
    fs.writeFileSync(path.join(root, rel), content)
  }
  const hits = scanFiles(root, Object.keys(files), literalPatterns('SecretHandle42'))
  assert.deepEqual(hits.map(h => `${h.file}:${h.line}`), [
    'plugins/void-plugin-mud/starter/themes.json:1',
    'server/index.js:2'
  ])
})
