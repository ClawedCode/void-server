const test = require('node:test')
const assert = require('node:assert/strict')
const childProcess = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')

// User plugins live in a throwaway data directory, never the real one
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-install-'))
process.env.VOID_DATA_DIR = dataDir
test.after(() => fs.rmSync(dataDir, { recursive: true, force: true }))

const install = require('../../server/services/plugin-manager/install')
const { validateGitUrl } = require('../../server/services/plugin-manager/config')

const tmp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-git-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

// Fake git: records each call and answers through the execFile callback, as the real one does
const fakeGit = (t, onClone) => {
  const calls = []
  t.mock.method(childProcess, 'execFile', (file, args, options, callback) => {
    calls.push({ file, args, options })
    setImmediate(() => onClone(args, callback))
  })
  return calls
}

test('a git install clones asynchronously with "--" before the URL and strips .git', async (t) => {
  const dest = path.join(tmp(t), 'void-plugin-x')
  const calls = fakeGit(t, (args, callback) => {
    const target = args[args.length - 1]
    fs.mkdirSync(path.join(target, '.git'), { recursive: true })
    fs.writeFileSync(path.join(target, 'index.js'), 'module.exports = () => {}\n')
    callback(null, '', '')
  })

  const pending = install.installFromGitToPath('https://github.com/example/void-plugin-x', 'void-plugin-x', 'main', dest)
  assert.ok(pending instanceof Promise)
  const result = await pending

  assert.equal(result.success, true)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].file, 'git')
  assert.deepEqual(calls[0].args, ['clone', '--depth', '1', '-b', 'main', '--', 'https://github.com/example/void-plugin-x', dest])
  assert.equal(calls[0].options.env.GIT_TERMINAL_PROMPT, '0')
  assert.equal(fs.existsSync(path.join(dest, '.git')), false)
  assert.equal(fs.existsSync(path.join(dest, 'index.js')), true)
})

test('a failed clone reports git stderr', async (t) => {
  fakeGit(t, (args, callback) => callback(new Error('exit 128'), '', 'fatal: repository not found\n'))
  const result = await install.installFromGitToPath('https://github.com/example/void-plugin-x', 'void-plugin-x', 'main', path.join(tmp(t), 'void-plugin-x'))
  assert.deepEqual(result, { success: false, error: 'fatal: repository not found' })
})

test('installPlugin refuses option-like branches and malformed git URLs before running git', async (t) => {
  const calls = fakeGit(t, () => { throw new Error('git must not run') })
  const cases = [
    ['https://github.com/example/void-plugin-x', { branch: '--upload-pack=touch pwned' }, /branch/],
    ['https://github.com/example/void-plugin-x', { branch: 'a..b' }, /branch/],
    ['https://github.com/example/void-plugin-x', { branch: 'main lol' }, /branch/],
    ['https://github.com/example/void-plugin-x;id', {}, /git URL/],
    ['git@-oProxyCommand=id:x/void-plugin-x.git', {}, /git URL/],
    ['http://github.com/example/void-plugin-x', {}, /git URL/]
  ]
  for (const [source, options, error] of cases) {
    const result = await install.installPlugin(source, options)
    assert.equal(result.success, false, source)
    assert.match(result.error, error, source)
  }
  assert.equal(calls.length, 0)
  assert.equal(fs.existsSync(path.join(dataDir, 'plugins', 'void-plugin-x')), false)
})

test('validateGitUrl accepts the usual SSH and HTTPS forms only', () => {
  for (const url of ['git@github.com:example/void-plugin-x.git', 'https://github.com/example/void-plugin-x', 'https://gitlab.example.org/group/void-plugin-x.git']) {
    assert.equal(validateGitUrl(url).valid, true, url)
  }
  for (const url of ['', 'file:///etc', 'ext::sh -c id', 'git@host:-x.git', 'https://-host/x', 'https://github.com/a b']) {
    assert.equal(validateGitUrl(url).valid, false, url)
  }
})

test('a cloned plugin whose manifest.json does not parse is removed, not half-installed', async (t) => {
  const pluginPath = path.join(dataDir, 'plugins', 'void-plugin-broken')
  fakeGit(t, (args, callback) => {
    fs.mkdirSync(pluginPath, { recursive: true })
    fs.writeFileSync(path.join(pluginPath, 'manifest.json'), '{ not json')
    callback(null, '', '')
  })
  const result = await install.installPlugin('https://github.com/example/void-plugin-broken')
  assert.equal(result.success, false)
  assert.match(result.error, /manifest\.json is not valid JSON/)
  assert.equal(fs.existsSync(pluginPath), false)
})

test('an update check reports a broken manifest instead of throwing', async (t) => {
  const { checkPluginUpdate } = require('../../server/services/plugin-manager/updates')
  const pluginPath = path.join(dataDir, 'plugins', 'void-plugin-garbled')
  fs.mkdirSync(pluginPath, { recursive: true })
  t.after(() => fs.rmSync(pluginPath, { recursive: true, force: true }))
  fs.writeFileSync(path.join(pluginPath, 'manifest.json'), '{ nope')
  const result = await checkPluginUpdate('void-plugin-garbled')
  assert.equal(result.success, false)
  assert.match(result.error, /not valid JSON/)
})
