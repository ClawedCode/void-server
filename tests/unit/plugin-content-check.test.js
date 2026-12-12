const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { checkPluginContent, swapPluginDir } = require('../../server/services/plugin-manager')

const tmp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-check-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('checkPluginContent refuses bidi controls and escaping symlinks, and lists warnings', (t) => {
  const dir = tmp(t)
  fs.writeFileSync(path.join(dir, 'index.js'), 'module.exports = 1\n')
  fs.writeFileSync(path.join(dir, 'blob.bin'), Buffer.from([1, 0, 2]))
  const clean = checkPluginContent(dir)
  assert.equal(clean.ok, true)
  assert.equal(clean.warnings.length, 1)
  assert.match(clean.warnings[0], /binary-file.*blob\.bin/)

  fs.symlinkSync('/etc/passwd', path.join(dir, 'leak'))
  const bad = checkPluginContent(dir)
  assert.equal(bad.ok, false)
  assert.match(bad.error, /hidden-content scan/)
  assert.match(bad.error, /symlink-escape.*leak/)
})

test('swapPluginDir replaces the code and carries the old data directory across', (t) => {
  const root = tmp(t)
  const live = path.join(root, 'void-plugin-x')
  const staging = path.join(root, '.staging-void-plugin-x')
  fs.mkdirSync(path.join(live, 'data'), { recursive: true })
  fs.writeFileSync(path.join(live, 'index.js'), 'old')
  fs.writeFileSync(path.join(live, 'stale.js'), 'old only')
  fs.writeFileSync(path.join(live, 'data', 'state.json'), '{"keep":true}')
  fs.mkdirSync(path.join(staging, 'data'), { recursive: true })
  fs.writeFileSync(path.join(staging, 'index.js'), 'new')
  fs.writeFileSync(path.join(staging, 'data', 'state.json'), '{"shipped":true}')

  swapPluginDir(staging, live)
  assert.equal(fs.readFileSync(path.join(live, 'index.js'), 'utf8'), 'new')
  assert.equal(fs.existsSync(path.join(live, 'stale.js')), false)
  assert.equal(fs.readFileSync(path.join(live, 'data', 'state.json'), 'utf8'), '{"keep":true}')
  assert.equal(fs.existsSync(staging), false)
})
