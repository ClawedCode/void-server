// server/lib/plugin-config.js: where the plugin config is read from (data/config/plugins.json, then
// the legacy config/plugins.json until migration 008 has run) and the mount path rules applied when
// it is loaded.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const {
  legacyAppDir, pluginConfigFile, legacyPluginConfigFile, findPluginConfigFile, readPluginConfig,
  mountPathError, dropInvalidMountPaths
} = require('../../server/lib/plugin-config')

const dirs = () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-config-'))
  return { dataDir: path.join(root, 'data'), appDir: path.join(root, 'app') }
}
const write = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(value))
}

test('the config lives in data/config/, not data/plugins/ where plugin directories go', () => {
  assert.equal(pluginConfigFile('/srv/data'), path.join('/srv/data', 'config', 'plugins.json'))
  assert.equal(legacyPluginConfigFile('/srv/app'), path.join('/srv/app', 'config', 'plugins.json'))
})

test('legacyAppDir is the checkout unless VOID_MIGRATIONS_APP_DIR points elsewhere', () => {
  assert.equal(legacyAppDir({}), path.resolve(__dirname, '../..'))
  assert.equal(legacyAppDir({ VOID_MIGRATIONS_APP_DIR: '/tmp/app' }), path.resolve('/tmp/app'))
})

test('readPluginConfig: {} with no file, the legacy file before the migration, the data dir file after', () => {
  const d = dirs()
  assert.deepEqual(readPluginConfig(d), {})
  assert.equal(findPluginConfigFile(d), null)

  write(legacyPluginConfigFile(d.appDir), { 'void-plugin-a': { enabled: false } })
  assert.deepEqual(readPluginConfig(d), { 'void-plugin-a': { enabled: false } })
  assert.equal(findPluginConfigFile(d), legacyPluginConfigFile(d.appDir))

  write(pluginConfigFile(d.dataDir), { 'void-plugin-a': { enabled: true } })
  assert.deepEqual(readPluginConfig(d), { 'void-plugin-a': { enabled: true } }, 'the data dir copy wins')
  assert.equal(findPluginConfigFile(d), pluginConfigFile(d.dataDir))
})

test('readPluginConfig throws on a file that is not JSON instead of reading it as empty', () => {
  const d = dirs()
  fs.mkdirSync(path.dirname(pluginConfigFile(d.dataDir)), { recursive: true })
  fs.writeFileSync(pluginConfigFile(d.dataDir), '{ nope')
  assert.throws(() => readPluginConfig(d), SyntaxError)
})

test('mountPathError accepts one free segment and refuses the rest', () => {
  assert.equal(mountPathError('/mud'), null)
  assert.equal(mountPathError('/My_Plugin-2'), null)
  for (const bad of ['mud', '/', '/a/b', '/../x', '/-x', `/${'a'.repeat(65)}`, '/a b', 42, null]) {
    assert.match(mountPathError(bad), /one segment/, String(bad))
  }
  assert.match(mountPathError('/Settings'), /used by void-server itself/)
  assert.match(mountPathError('/api'), /used by void-server itself/)
})

test('dropInvalidMountPaths drops bad saved mount paths with one warning each and keeps everything else', () => {
  const warnings = []
  const config = {
    'void-plugin-ok': { enabled: true, mountPath: '/ok' },
    'void-plugin-nested': { enabled: false, mountPath: '/a/b', navConfig: { navTitle: 'Nested' } },
    'void-plugin-reserved': { mountPath: '/chat' },
    'void-plugin-unset': { enabled: true },
    'void-plugin-empty': { mountPath: '' }
  }
  const result = dropInvalidMountPaths(config, (m) => warnings.push(m))

  assert.equal(result, config)
  assert.deepEqual(result, {
    'void-plugin-ok': { enabled: true, mountPath: '/ok' },
    'void-plugin-nested': { enabled: false, navConfig: { navTitle: 'Nested' } },
    'void-plugin-reserved': {},
    'void-plugin-unset': { enabled: true },
    'void-plugin-empty': { mountPath: '' }
  })
  assert.equal(warnings.length, 2)
  assert.match(warnings[0], /"\/a\/b" of void-plugin-nested .*default path/)
  assert.match(warnings[1], /"\/chat" of void-plugin-reserved/)
})
