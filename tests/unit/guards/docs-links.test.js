// Guard: relative links in the docs point at files that exist.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')
const { execFileSync } = require('child_process')

const ROOT = path.join(__dirname, '../../..')

const markdownFiles = () => execFileSync('git', ['ls-files', '-z', '--', '*.md'], { cwd: ROOT, encoding: 'utf8' })
  .split('\0').filter(f => f && !f.startsWith('tests/e2e/reports/') && fs.existsSync(path.join(ROOT, f)))

test('relative markdown links resolve', () => {
  const broken = []
  for (const file of markdownFiles()) {
    const text = fs.readFileSync(path.join(ROOT, file), 'utf8').replace(/```[\s\S]*?```/g, '').replace(/`[^`\n]*`/g, '')
    for (const m of text.matchAll(/\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
      const target = m[1].split('#')[0]
      if (!target || /^[a-z][a-z0-9+.-]*:/i.test(target)) continue
      const resolved = target.startsWith('/') ? path.join(ROOT, target) : path.resolve(path.dirname(path.join(ROOT, file)), decodeURI(target))
      if (!fs.existsSync(resolved)) broken.push(`${file} -> ${m[1]}`)
    }
  }
  assert.deepEqual(broken, [])
})
