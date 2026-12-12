const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')

// User plugins live in a throwaway data directory, never the real one
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-core-'))
process.env.VOID_DATA_DIR = dataDir
test.after(() => fs.rmSync(dataDir, { recursive: true, force: true }))

const plugins = require('../../server/services/plugin-manager')

const corePluginNames = () => fs.readdirSync(plugins.CORE_PLUGINS_DIR, { withFileTypes: true })
  .filter(entry => entry.name.startsWith('void-plugin-'))
  .map(entry => entry.name)

// Any delete or network call fails the test instead of touching the checkout
const forbidSideEffects = (t) => {
  for (const name of ['rmSync', 'unlinkSync', 'renameSync']) {
    t.mock.method(fs, name, () => { throw new Error(`fs.${name} must not run for a core plugin`) })
  }
  t.mock.method(globalThis, 'fetch', () => { throw new Error('no network for a core plugin') })
}

test('every plugin under plugins/ is core and listed as built-in; a data/plugins/ plugin is not', (t) => {
  const userPlugin = path.join(plugins.USER_PLUGINS_DIR, 'void-plugin-zz-user-test')
  fs.mkdirSync(userPlugin, { recursive: true })
  t.after(() => fs.rmSync(userPlugin, { recursive: true, force: true }))

  const core = corePluginNames()
  assert.ok(core.length > 0)
  const listed = plugins.listInstalledPlugins()
  for (const name of core) {
    assert.equal(plugins.isCorePlugin(name), true, name)
    assert.equal(listed.find(p => p.name === name)?.builtIn, true, name)
  }
  assert.equal(plugins.isCorePlugin('void-plugin-zz-user-test'), false)
  assert.equal(listed.find(p => p.name === 'void-plugin-zz-user-test')?.builtIn, false)
  assert.equal(plugins.isCorePlugin('void-plugin-wallet'), false)
})

test('uninstall and update refuse core plugins before touching anything', async (t) => {
  forbidSideEffects(t)
  for (const name of corePluginNames()) {
    const removed = plugins.uninstallPlugin(name)
    assert.equal(removed.success, false, name)
    assert.match(removed.error, /built-in/)
    const updated = await plugins.updatePlugin(name)
    assert.equal(updated.success, false, name)
    assert.match(updated.error, /update with void-server/)
  }
})

test('a catalog install uses the latest release, falling back to the pin', async () => {
  const entry = { repository: 'https://github.com/example/void-plugin-x', version: '1.0.0' }
  assert.equal(await plugins.resolveCatalogVersion(entry, async () => ({ success: true, version: '1.4.2' })), '1.4.2')
  assert.equal(await plugins.resolveCatalogVersion(entry, async () => ({ success: false, error: 'rate limited' })), '1.0.0')
  assert.equal(await plugins.resolveCatalogVersion({ version: '2.0.0' }, async () => { throw new Error('not called') }), '2.0.0')
})

test('listing marks symlinked plugins, skips broken links and stray files', (t) => {
  const target = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-link-'))
  const linked = path.join(plugins.USER_PLUGINS_DIR, 'void-plugin-zz-linked')
  const broken = path.join(plugins.USER_PLUGINS_DIR, 'void-plugin-zz-broken')
  const stray = path.join(plugins.USER_PLUGINS_DIR, 'void-plugin-zz-file')
  fs.mkdirSync(plugins.USER_PLUGINS_DIR, { recursive: true })
  fs.symlinkSync(target, linked)
  fs.symlinkSync(path.join(target, 'gone'), broken)
  fs.writeFileSync(stray, '')
  t.after(() => [linked, broken, stray, target].forEach(p => fs.rmSync(p, { recursive: true, force: true })))

  const listed = plugins.listInstalledPlugins()
  assert.equal(listed.find(p => p.name === 'void-plugin-zz-linked')?.installationType, 'symlink')
  assert.equal(listed.some(p => p.name === 'void-plugin-zz-broken' || p.name === 'void-plugin-zz-file'), false)
  assert.ok(listed.filter(p => p.builtIn).every(p => p.installationType === 'directory' || p.installationType === 'symlink'))
})

test('listAvailablePlugins reuses an installed list instead of scanning again', (t) => {
  const catalog = Object.keys(plugins.loadManifest().plugins || {})
  t.mock.method(fs, 'readdirSync', () => { throw new Error('no second scan') })
  assert.deepEqual(plugins.listAvailablePlugins([]).map(p => p.name), catalog)
  assert.deepEqual(plugins.listAvailablePlugins(catalog.map(name => ({ name }))), [])
})

test('the plugin config is saved in data/config/plugins.json and an invalid saved mount path falls back to the default', (t) => {
  const file = path.join(dataDir, 'config', 'plugins.json')
  t.after(() => fs.rmSync(file, { force: true }))
  const warn = t.mock.method(console, 'warn', () => {})

  assert.equal(plugins.setPluginEnabled('void-plugin-mud', false).success, true)
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8'))['void-plugin-mud'].enabled, false)

  fs.writeFileSync(file, JSON.stringify({ 'void-plugin-mud': { enabled: true, mountPath: '/settings' } }))
  const mud = () => plugins.listInstalledPlugins().find(p => p.name === 'void-plugin-mud')
  assert.equal(mud().mountPath, '/mud')
  assert.equal(mud().enabled, true)
  assert.equal(warn.mock.callCount(), 1, 'warned once, not on every read')
  assert.match(warn.mock.calls[0].arguments[0], /"\/settings" of void-plugin-mud/)
})
