const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const https = require('https')
const { EventEmitter } = require('events')
const { compareVersions } = require('../../server/lib/compare-versions')

// Throwaway data directory for the plugin-manager modules
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'compare-versions-'))
process.env.VOID_DATA_DIR = dataDir
test.after(() => fs.rmSync(dataDir, { recursive: true, force: true }))

test('numeric parts compare numerically; a leading v, build metadata and missing parts do not matter', () => {
  assert.equal(compareVersions('1.10.0', '1.9.9'), 1)
  assert.equal(compareVersions('1.9.9', '1.10.0'), -1)
  assert.equal(compareVersions('2.0', '2.0.0'), 0)
  assert.equal(compareVersions('v1.2.3', '1.2.3'), 0)
  assert.equal(compareVersions('1.2.3+build.5', '1.2.3'), 0)
  assert.equal(compareVersions('1.2.3.1', '1.2.3'), 1)
})

test('not a version gives null on either side', () => {
  assert.equal(compareVersions('abc', '1.0.0'), null)
  assert.equal(compareVersions('1.0.0', ''), null)
  assert.equal(compareVersions(undefined, '1.0.0'), null)
})

test('a prerelease is lower than its release and prereleases follow semver precedence', () => {
  assert.equal(compareVersions('1.2.0-beta.1', '1.2.0'), -1)
  assert.equal(compareVersions('1.2.0', '1.2.0-beta.1'), 1)
  assert.equal(compareVersions('1.2.0-beta.1', '1.1.9'), 1)
  assert.equal(compareVersions('1.2.0-beta.1', '1.2.0-beta.1'), 0)
  // the semver.org precedence chain
  const chain = ['1.0.0-alpha', '1.0.0-alpha.1', '1.0.0-alpha.beta', '1.0.0-beta', '1.0.0-beta.2', '1.0.0-beta.11', '1.0.0-rc.1', '1.0.0']
  for (let i = 0; i < chain.length - 1; i += 1) {
    assert.equal(compareVersions(chain[i], chain[i + 1]), -1, `${chain[i]} < ${chain[i + 1]}`)
    assert.equal(compareVersions(chain[i + 1], chain[i]), 1, `${chain[i + 1]} > ${chain[i]}`)
  }
})

// --- through each caller

test('update available (server): a prerelease of the running version, or older, is not an update', async (t) => {
  const versionService = require('../../server/services/version-service')
  t.mock.method(console, 'log', () => {})
  const current = versionService.getCurrentVersion()
  const [major] = current.split('.').map(Number)
  const latestIs = async (tag) => {
    versionService.clearCache()
    t.mock.method(https, 'get', (url, options, callback) => {
      const res = new EventEmitter()
      res.statusCode = 200
      setImmediate(() => {
        callback(res)
        res.emit('data', JSON.stringify({ tag_name: tag, html_url: 'https://example.com/r', name: tag }))
        res.emit('end')
      })
      return new EventEmitter()
    })
    const result = await versionService.checkForUpdate()
    https.get.mock.restore()
    return result.updateAvailable
  }
  assert.equal(await latestIs(`v${major + 1}.0.0`), true)
  assert.equal(await latestIs(`v${major + 1}.0.0-rc.1`), true)
  assert.equal(await latestIs(`v${current}`), false)
  assert.equal(await latestIs(`v${current}-beta.1`), false, 'a prerelease of the running version')
  assert.equal(await latestIs('v0.0.1'), false)
  versionService.clearCache()
})

test('update available (plugin): a latest prerelease of the installed version is not an update', async (t) => {
  const { checkPluginUpdate } = require('../../server/services/plugin-manager/updates')
  const { saveConfig } = require('../../server/services/plugin-manager/config')
  t.mock.method(console, 'log', () => {})
  // Each case is its own plugin: update checks are cached per plugin name
  const hasUpdate = async (installed, latestTag, name) => {
    const pluginPath = path.join(dataDir, 'plugins', name)
    fs.mkdirSync(pluginPath, { recursive: true })
    fs.writeFileSync(path.join(pluginPath, 'manifest.json'), JSON.stringify({ name, version: installed }))
    saveConfig({ [name]: { installedFrom: 'https://github.com/o/cmp' } })
    t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify({ tag_name: latestTag, html_url: 'https://example.com/r' })))
    const result = await checkPluginUpdate(name)
    globalThis.fetch.mock.restore()
    assert.equal(result.success, true, result.error)
    return result.hasUpdate
  }
  assert.equal(await hasUpdate('1.2.0', 'v1.3.0', 'void-plugin-cmp-a'), true)
  assert.equal(await hasUpdate('1.2.0-beta.1', 'v1.2.0', 'void-plugin-cmp-b'), true, 'the release of an installed prerelease')
  assert.equal(await hasUpdate('1.2.0', 'v1.2.0-beta.1', 'void-plugin-cmp-c'), false, 'a prerelease of the installed release')
  assert.equal(await hasUpdate('1.2.0', 'v1.2.0', 'void-plugin-cmp-d'), false)
})

test('minServerVersion: a prerelease of the required version is too old', () => {
  const { minServerVersionError } = require('../../server/lib/plugin-manifest')
  assert.equal(minServerVersionError({ minServerVersion: '1.2.0' }, '1.2.0'), null)
  assert.equal(minServerVersionError({ minServerVersion: '1.2.0' }, '1.3.0-rc.1'), null)
  assert.match(minServerVersionError({ minServerVersion: '1.2.0' }, '1.2.0-rc.1'), /Requires void-server 1\.2\.0/)
  assert.equal(minServerVersionError({ minServerVersion: '1.2.0-beta.1' }, '1.2.0-beta.2'), null)
  assert.equal(minServerVersionError({ minServerVersion: 'not-a-version' }, '1.2.0'), null)
})
