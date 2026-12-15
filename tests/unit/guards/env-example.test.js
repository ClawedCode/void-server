// Guard: .env.example documents every environment variable the server, scripts and compose files
// read, and lists nothing they don't.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '../../..')
const CODE_DIRS = ['server', 'scripts', 'plugins/void-plugin-mud/server', 'plugins/void-plugin-discord/server', 'plugins/void-plugin-finetune/server', 'plugins/void-plugin-animation/server', 'plugins/void-plugin-ascii/server', 'plugins/void-plugin-cards/server', 'plugins/void-plugin-vocals/server', 'plugins/void-plugin-livecode/server', 'plugins/void-plugin-devtools/server', 'plugins/void-plugin-blender/server', 'plugins/void-plugin-chat/server', 'plugins/void-plugin-knowledge/server', 'plugins/void-plugin-calendar/server']
const CODE_FILES = ['ecosystem.config.js']
const COMPOSE_FILES = ['docker-compose.yml']
// Set by the OS, the shell, PM2 or Node's test runner (NODE_TEST_CONTEXT), not by the user
const SYSTEM = new Set(['NODE_TEST_CONTEXT', 'HOME', 'PATH', 'USER', 'LANG', 'SHELL', 'TMPDIR', 'TEMP', 'TMP', 'PATHEXT', 'PROGRAMFILES', 'LOCALAPPDATA', 'SystemRoot', 'ComSpec'])

const jsFiles = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
  const full = path.join(dir, entry.name)
  if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : jsFiles(full)
  return /\.(c|m)?js$/.test(entry.name) && !entry.name.endsWith('.test.js') ? [full] : []
})

const codeFiles = () => [...CODE_DIRS.flatMap(d => jsFiles(path.join(ROOT, d))), ...CODE_FILES.map(f => path.join(ROOT, f))]

// Helpers that read the variable named by their first parameter, such as
// `const boundedBytes = (envVar, ...) => ... process.env[envVar]`: [{ fn, param }]
const envHelpers = (text) => [...text.matchAll(/function\s+(\w+)\s*\(\s*(\w+)|(?:const|let)\s+(\w+)\s*=\s*(?:async\s*)?(?:\(\s*(\w+)|(\w+)\s*=>)/g)]
  .map(m => ({ fn: m[1] || m[3], param: m[2] || m[4] || m[5] }))
  .filter(({ param }) => new RegExp(`process\\.env\\[\\s*${param}\\s*\\]`).test(text))

// The names a file reads: process.env.NAME, process.env['NAME'], env.NAME, and helper('NAME', ...)
const varsIn = (text) => [
  ...[...text.matchAll(/process\.env\.([A-Z][A-Z0-9_]*)|process\.env\[['"]([A-Z][A-Z0-9_]*)['"]\]|\benv\.([A-Z][A-Z0-9_]{2,})\b/g)].map(m => m[1] || m[2] || m[3]),
  ...envHelpers(text).flatMap(({ fn }) => [...text.matchAll(new RegExp(`\\b${fn}\\(\\s*['"]([A-Z][A-Z0-9_]*)['"]`, 'g'))].map(m => m[1]))
]

const readVars = () => {
  const vars = new Set(codeFiles().flatMap(file => varsIn(fs.readFileSync(file, 'utf8'))))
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

// A computed read, process.env[key], hides its variable from the patterns above unless key is the
// parameter of a helper they understand. The others are listed here with why they need no entry.
const COMPUTED_READS = {
  'scripts/smoke-boot.js': 'passes OS variables (PATH, TMPDIR, ...) through to the server it boots'
}

test('every computed process.env[...] read is one this guard can see through', () => {
  const unexplained = codeFiles().flatMap((file) => {
    const text = fs.readFileSync(file, 'utf8')
    const params = new Set(envHelpers(text).map(h => h.param))
    const rel = path.relative(ROOT, file).split(path.sep).join('/')
    return [...text.matchAll(/process\.env\[\s*([^'"\s\]][^\]]*?)\s*\]/g)]
      .filter(m => !params.has(m[1]) && !COMPUTED_READS[rel])
      .map(m => `${rel}: process.env[${m[1]}]`)
  })
  assert.deepEqual(unexplained, [])
})
