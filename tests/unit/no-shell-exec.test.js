// Guard: server code must not build shell command strings. Use execFile/spawn with an
// argument array (no shell) so request or file values can never be read as shell syntax.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '../..')

// Known remaining usages, matched by file and the exact snippet at the finding.
const ALLOWLIST = [
  // gzip via a shell string; removed by the backup fix (separate branch).
  { file: 'server/services/backup-service.js', snippet: 'execAsync(`gzip' }
]

// exec / execSync / execAsync as a bare call or on a child_process object. RegExp#exec
// (`re.exec(str)`) is not matched: only the Sync/Async variants are matched after any dot.
const EXEC_CALL = String.raw`(?:(?<![\w$.])exec(?:Sync|Async)?|\.exec(?:Sync|Async)|\b(?:childProcess|child_process|cp)\.exec)\s*\(\s*`
const STRING_OR_NAME = String.raw`(?:'[^'\n]*'|"[^"\n]*"|` + '`[^`]*`' + String.raw`|[A-Za-z_$][\w$.]*)`

const RULES = [
  { name: 'shell: true option', pattern: /\bshell\s*:\s*true\b/g },
  { name: 'exec with template literal', pattern: new RegExp(EXEC_CALL + '`', 'g') },
  { name: 'exec with string concatenation', pattern: new RegExp(EXEC_CALL + STRING_OR_NAME + String.raw`\s*\+`, 'g') }
]

const findViolations = (source) => {
  const found = []
  for (const rule of RULES) {
    for (const match of source.matchAll(rule.pattern)) {
      const line = source.slice(0, match.index).split('\n').length
      found.push({ rule: rule.name, line, index: match.index, text: match[0].trim() })
    }
  }
  return found
}

const walk = (dir, out = []) => {
  if (!fs.existsSync(dir)) return out
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (!['node_modules', 'tests', '__tests__'].includes(entry.name)) walk(full, out)
    } else if (entry.name.endsWith('.js') && !entry.name.endsWith('.test.js')) {
      out.push(full)
    }
  }
  return out
}

const scannedFiles = () => {
  const pluginServers = fs.readdirSync(path.join(ROOT, 'plugins'), { withFileTypes: true })
    .filter(e => e.isDirectory() && e.name.startsWith('void-plugin-'))
    .map(e => path.join(ROOT, 'plugins', e.name, 'server'))
  return [path.join(ROOT, 'server'), ...pluginServers].flatMap(dir => walk(dir))
}

test('detector flags shell strings and ignores safe calls', () => {
  const bad = [
    "spawn('npx', ['pm2'], { shell: true })",
    'execSync(`tar -xf "${file}"`)',
    'await execAsync(`gzip "${p}"`)',
    "exec('rm -rf ' + dir)",
    'childProcess.exec(cmd + " --flag")',
    'cp.execSync(`ls ${x}`)'
  ]
  for (const src of bad) assert.ok(findViolations(src).length > 0, src)
  const ok = [
    "execFile('tar', ['-xf', file])",
    "spawn(process.execPath, [bin, 'restart', name], { shell: false })",
    'const m = /a(b)/.exec(`x${y}`)',
    "while ((m = re.exec(str)) !== null) {}",
    "execFileSync('git', ['status'])"
  ]
  for (const src of ok) assert.deepEqual(findViolations(src), [], src)
})

test('server code does not run shell command strings', () => {
  const violations = []
  for (const file of scannedFiles()) {
    const rel = path.relative(ROOT, file).split(path.sep).join('/')
    const source = fs.readFileSync(file, 'utf8')
    for (const v of findViolations(source)) {
      const allowed = ALLOWLIST.some(a => a.file === rel && source.startsWith(a.snippet, v.index))
      if (!allowed) violations.push(`${rel}:${v.line} ${v.rule}: ${v.text}`)
    }
  }
  assert.deepEqual(violations, [], `Use execFile/spawn with an argument array instead:\n${violations.join('\n')}`)
})
