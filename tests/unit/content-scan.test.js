const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { scanText, scanTree, summarize } = require('../../server/lib/content-scan')

const kinds = (findings) => findings.map(f => `${f.severity}:${f.kind}`)

test('bidirectional control characters are errors, with line and column', () => {
  const text = 'ok\nconst isAdmin = false; /* \u202E } \u2066if (isAdmin)\u2069 \u2066 begin admins only */\n'
  const findings = scanText(text, 'a.js')
  assert.deepEqual(kinds(findings), ['error:bidi-control', 'error:bidi-control', 'error:bidi-control', 'error:bidi-control'])
  assert.equal(findings[0].file, 'a.js')
  assert.equal(findings[0].line, 2)
  assert.equal(findings[0].column, 27)
  assert.match(findings[0].detail, /U\+202E/)
})

test('invisible characters are warnings, but emoji joiners and a leading BOM are fine', () => {
  assert.deepEqual(kinds(scanText('pass\u200Bword', 'a.js')), ['warn:invisible-char'])
  assert.deepEqual(kinds(scanText('a\u2060b\u00ADc', 'a.js')), ['warn:invisible-char', 'warn:invisible-char'])
  assert.deepEqual(scanText('\uFEFFconsole.log("\u{1F9D1}\u200D\u{1F4BB} \u{1F468}\u200D\u{1F469}\u200D\u{1F467} \u2764\uFE0F\u200D\u{1F525}")', 'a.js'), [])
  assert.deepEqual(kinds(scanText('x\uFEFFy', 'a.js')), ['warn:invisible-char'])
})

test('skin-tone joiners pass and Unicode tag characters (hidden ASCII) are flagged', () => {
  assert.deepEqual(scanText('\u{1F469}\u{1F3FD}\u200D\u{1F4BB}', 'a.js'), [])
  assert.deepEqual(kinds(scanText('ok\u{E0068}\u{E0069}', 'a.js')), ['warn:invisible-char', 'warn:invisible-char'])
})

test('long encoded payloads are warnings; ordinary long tokens are not', () => {
  const b64 = Buffer.from('x'.repeat(400)).toString('base64')
  assert.deepEqual(kinds(scanText(`const p = "${b64}"`, 'a.js')), ['warn:encoded-payload'])
  assert.deepEqual(kinds(scanText(`h = '${'ab12'.repeat(80)}'`, 'a.js')), ['warn:encoded-payload'])
  assert.deepEqual(scanText(`import x from 'node_modules/${'some-package/'.repeat(10)}index.js'`, 'a.js'), [])
  assert.deepEqual(scanText('const sha = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"', 'a.js'), [])
})

test('payload detection skips lockfiles and source maps', () => {
  const b64 = Buffer.from('y'.repeat(400)).toString('base64')
  assert.deepEqual(scanText(`"integrity": "sha512-${b64}"`, 'package-lock.json'), [])
  assert.deepEqual(scanText(`{"mappings":"${b64}"}`, 'dist/app.js.map'), [])
})

test('scanTree flags symlinks leaving the tree, binaries and submodules', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-'))
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-out-'))
  fs.mkdirSync(path.join(root, 'src'))
  fs.writeFileSync(path.join(root, 'src', 'index.js'), 'module.exports = 1\n')
  fs.writeFileSync(path.join(root, 'src', 'evil.js'), 'x\u202Ey\n')
  fs.writeFileSync(path.join(root, 'tool.bin'), Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0, 0, 1, 2]))
  fs.writeFileSync(path.join(root, 'logo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]))
  fs.writeFileSync(path.join(root, '.gitmodules'), '[submodule "x"]\n')
  fs.symlinkSync(outside, path.join(root, 'escape'))
  fs.symlinkSync('src/index.js', path.join(root, 'inside-link.js'))
  fs.mkdirSync(path.join(root, 'node_modules', 'dep'), { recursive: true })
  fs.writeFileSync(path.join(root, 'node_modules', 'dep', 'x.js'), 'x\u202Ey\n')

  const findings = scanTree(root)
  const byFile = Object.fromEntries(findings.map(f => [f.file, `${f.severity}:${f.kind}`]))
  assert.deepEqual(byFile, {
    'src/evil.js': 'error:bidi-control',
    'tool.bin': 'warn:binary-file',
    '.gitmodules': 'warn:submodule',
    escape: 'error:symlink-escape'
  })
  assert.deepEqual(summarize(findings), { errors: 2, warnings: 2 })
})

test('scanTree treats a symlink to an absolute path inside the tree as fine', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-'))
  fs.writeFileSync(path.join(root, 'a.js'), '1\n')
  fs.symlinkSync(path.join(root, 'a.js'), path.join(root, 'b.js'))
  fs.symlinkSync('../../etc/passwd', path.join(root, 'c'))
  assert.deepEqual(scanTree(root).map(f => f.file), ['c'])
})
