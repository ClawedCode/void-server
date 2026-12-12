// Guard: .env.example documents every environment variable the server, scripts and compose files
// read, and lists nothing they don't.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '../../..')
const CODE_DIRS = ['server', 'scripts', 'plugins/void-plugin-mud/server', 'plugins/void-plugin-discord/server', 'plugins/void-plugin-finetune/server', 'plugins/void-plugin-animation/server', 'plugins/void-plugin-ascii/server', 'plugins/void-plugin-cards/server', 'plugins/void-plugin-vocals/server', 'plugins/void-plugin-livecode/server', 'plugins/void-plugin-devtools/server', 'plugins/void-plugin-blender/server']
const CODE_FILES = ['ecosystem.config.js']
const COMPOSE_FILES = ['docker-compose.yml']
// Set by the OS, the shell or PM2, not by the user
const SYSTEM = new Set(['HOME', 'PATH', 'USER', 'LANG', 'SHELL', 'TMPDIR', 'TEMP', 'TMP', 'PATHEXT', 'PROGRAMFILES', 'LOCALAPPDATA', 'SystemRoot', 'ComSpec'])

const jsFiles = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
  const full = path.join(dir, entry.name)
  if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : jsFiles(full)
  return /\.(c|m)?js$/.test(entry.name) && !entry.name.endsWith('.test.js') ? [full] : []
})

const readVars = () => {
  const vars = new Set()
  const files = [...CODE_DIRS.flatMap(d => jsFiles(path.join(ROOT, d))), ...CODE_FILES.map(f => path.join(ROOT, f))]
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8')
    for (const m of text.matchAll(/process\.env\.([A-Z][A-Z0-9_]*)|process\.env\[['"]([A-Z][A-Z0-9_]*)['"]\]|\benv\.([A-Z][A-Z0-9_]{2,})\b/g)) {
      vars.add(m[1] || m[2] || m[3])
    }
  }
  for (const file of COMPOSE_FILES) {
    for (const m of fs.readFileSync(path.join(ROOT, file), 'utf8').matchAll(/\$\{([A-Z][A-Z0-9_]*)/g)) vars.add(m[1])
  }
  return [...vars].filter(v => !SYSTEM.has(v)).sort()
}

const documentedVars = () => [...fs.readFileSync(path.join(ROOT, '.env.example'), 'utf8')
  .matchAll(/^#?\s*([A-Z][A-Z0-9_]*)=/gm)].map(m => m[1]).sort()

test('every variable the code reads is in .env.example', () => {
  const documented = new Set(documentedVars())
  assert.deepEqual(readVars().filter(v => !documented.has(v)), [])
})

test('.env.example lists only variables the code reads, once each', () => {
  const read = new Set(readVars())
  const documented = documentedVars()
  assert.deepEqual(documented.filter(v => !read.has(v)), [])
  assert.deepEqual(documented.filter((v, i) => documented.indexOf(v) !== i), [])
})
