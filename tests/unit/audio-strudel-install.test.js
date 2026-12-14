// The Strudel install into data/vendor/strudel/<version>/: pinned release, integrity and per-file checks,
// what is written, the damaged and outdated states, removal. The registry is a stub serving a fixture
// package built here; nothing reaches the network.
const test = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('crypto')
const fs = require('fs')
const path = require('path')
const { createStrudelInstall } = require('../../server/lib/audio-render/strudel/install')
const { RELEASE } = require('../../server/lib/audio-render/strudel/release')
const { makeTar } = require('./helpers/tar')
const { tmpDir } = require('./helpers/tmp-dir')

const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex')
const integrityOf = (bytes) => `sha512-${crypto.createHash('sha512').update(bytes).digest('base64')}`

const BUILD = 'var strudel = (function () { return { fixture: true } })()\n'
const LICENSE = 'GNU AFFERO GENERAL PUBLIC LICENSE (fixture)\n'
const PKG = JSON.stringify({ name: '@strudel/web', version: '9.9.9', license: 'AGPL-3.0-or-later' })

// A package as the registry would serve it, and the release that pins it
const fixture = ({ build = BUILD, pkg = PKG, extra = [] } = {}) => {
  const tarball = makeTar([
    { name: 'package/package.json', body: pkg },
    { name: 'package/LICENSE', body: LICENSE },
    { name: 'package/dist/index.js', body: build },
    ...extra
  ])
  const release = {
    ...RELEASE,
    version: '9.9.9',
    tarball: 'https://registry.invalid/@strudel/web/-/web-9.9.9.tgz',
    integrity: integrityOf(tarball),
    files: {
      'strudel.js': { from: 'package/dist/index.js', sha256: sha256(BUILD) },
      LICENSE: { from: 'package/LICENSE', sha256: sha256(LICENSE) },
      'package.json': { from: 'package/package.json', sha256: sha256(PKG) }
    }
  }
  return { tarball, release }
}

// fetch stub: serves `body` for the release URL only, in 1 KiB chunks, and records every request and how
// many chunks were read
const stubRegistry = (body, { status = 200, headers = {} } = {}) => {
  const requests = []
  const served = { chunks: 0 }
  const fetch = async (url) => {
    requests.push(url)
    let offset = 0
    const stream = new ReadableStream({
      pull (controller) {
        if (offset >= body.length) return controller.close()
        served.chunks++
        controller.enqueue(new Uint8Array(body.subarray(offset, offset + 1024)))
        offset += 1024
      }
    })
    return new Response(stream, { status, headers })
  }
  return { fetch, requests, served }
}

const setup = (t, options) => {
  const root = path.join(tmpDir('strudel-install-', t), 'vendor', 'strudel')
  const { tarball, release } = fixture(options)
  const registry = stubRegistry(tarball)
  return { root, release, registry, installer: createStrudelInstall({ root, release, fetch: registry.fetch }) }
}

test('the pinned release: an exact npm version, sha512 integrity, sha256 per file, AGPL, its source', () => {
  assert.equal(RELEASE.package, '@strudel/web')
  assert.match(RELEASE.version, /^\d+\.\d+\.\d+$/)
  assert.equal(RELEASE.tarball, `https://registry.npmjs.org/@strudel/web/-/web-${RELEASE.version}.tgz`)
  assert.match(RELEASE.integrity, /^sha512-[A-Za-z0-9+/]{86}==$/)
  assert.equal(RELEASE.license, 'AGPL-3.0-or-later')
  assert.match(RELEASE.source, /^https:\/\//)
  assert.deepEqual(Object.keys(RELEASE.files).sort(), ['LICENSE', 'package.json', 'strudel.js'])
  for (const file of Object.values(RELEASE.files)) assert.match(file.sha256, /^[0-9a-f]{64}$/)
})

test('not installed until installed; the install writes the build, license, source note and manifest', async (t) => {
  const { root, release, registry, installer } = setup(t)
  assert.equal((await installer.status()).state, 'not-installed')
  assert.equal(await installer.loadBuild(), null)

  const lines = []
  const status = await installer.install({ emit: line => lines.push(line) })
  assert.deepEqual(registry.requests, [release.tarball])
  assert.equal(status.state, 'installed')
  assert.equal(status.installed, true)
  assert.equal(status.license, 'AGPL-3.0-or-later')
  assert.equal(status.dir, 'data/vendor/strudel/9.9.9')
  assert.ok(lines.some(l => /Integrity verified/.test(l)))

  const dir = path.join(root, '9.9.9')
  assert.deepEqual(fs.readdirSync(dir).sort(), ['LICENSE', 'SOURCE.txt', 'install.json', 'package.json', 'strudel.js'])
  assert.equal(fs.readFileSync(path.join(dir, 'strudel.js'), 'utf8'), BUILD)
  assert.equal(fs.readFileSync(path.join(dir, 'LICENSE'), 'utf8'), LICENSE)
  const source = fs.readFileSync(path.join(dir, 'SOURCE.txt'), 'utf8')
  assert.match(source, /AGPL-3\.0-or-later/)
  assert.ok(source.includes(release.source))
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'install.json'), 'utf8'))
  assert.equal(manifest.integrity, release.integrity)
  assert.equal(manifest.files['strudel.js'], release.files['strudel.js'].sha256)

  assert.deepEqual(await installer.loadBuild(), { version: '9.9.9', source: BUILD })
  assert.deepEqual(fs.readdirSync(root), ['9.9.9'], 'no temp directory left')
})

test('a package whose sha512 is not the pinned integrity installs nothing', async (t) => {
  const { root, release } = setup(t)
  const other = makeTar([{ name: 'package/dist/index.js', body: 'tampered' }])
  const installer = createStrudelInstall({ root, release, fetch: stubRegistry(other).fetch })
  await assert.rejects(installer.install(), /Integrity check failed/)
  assert.equal(fs.existsSync(path.join(root, '9.9.9')), false)
  assert.equal((await installer.status()).state, 'not-installed')
})

test('a file that does not match its pinned sha256, or a package that is not the one pinned, installs nothing', async (t) => {
  const root = path.join(tmpDir('strudel-install-', t), 'vendor', 'strudel')
  // The tarball matches its integrity, but the build inside is not the pinned file
  const swapped = fixture({ build: 'var strudel = { other: true }' })
  const release = { ...swapped.release, files: fixture().release.files }
  await assert.rejects(createStrudelInstall({ root, release, fetch: stubRegistry(swapped.tarball).fetch }).install(), /does not match the pinned sha256/)

  const wrongName = JSON.stringify({ name: 'not-strudel', version: '9.9.9', license: 'MIT' })
  const renamed = fixture({ pkg: wrongName })
  const pinned = { ...renamed.release, files: { ...renamed.release.files, 'package.json': { from: 'package/package.json', sha256: sha256(wrongName) } } }
  await assert.rejects(createStrudelInstall({ root, release: pinned, fetch: stubRegistry(renamed.tarball).fetch }).install(), /expected @strudel\/web@9\.9\.9/)
  assert.deepEqual(fs.existsSync(root) ? fs.readdirSync(root) : [], [])
})

test('registry errors and oversized packages are refused', async (t) => {
  const { root, release, tarball } = { ...setup(t), ...fixture() }
  await assert.rejects(createStrudelInstall({ root, release, fetch: stubRegistry(tarball, { status: 404 }).fetch }).install(), /answered 404/)
  const small = { ...release, maxTarballBytes: 10 }
  await assert.rejects(createStrudelInstall({ root, release: small, fetch: stubRegistry(tarball).fetch }).install(), /larger than 10 bytes/)
  await assert.rejects(createStrudelInstall({ root, release, fetch: stubRegistry(tarball, { headers: { 'content-length': '999999999' } }).fetch }).install(), /larger than/)

  // Without a Content-Length the cap holds while streaming: reading stops at the chunk that passes it
  const endless = stubRegistry(Buffer.alloc(64 * 1024))
  await assert.rejects(createStrudelInstall({ root, release: { ...release, maxTarballBytes: 4096 }, fetch: endless.fetch }).install(), /larger than 4096 bytes/)
  assert.ok(endless.served.chunks <= 6, `read ${endless.served.chunks} chunks`)
  assert.equal(fs.existsSync(root), false)
})

test('removing while an install runs waits for it, then removes', async (t) => {
  const { root, release, tarball } = { ...setup(t), ...fixture() }
  let release_
  const gate = new Promise(resolve => { release_ = resolve })
  const slow = stubRegistry(tarball)
  const installer = createStrudelInstall({ root, release, fetch: async (url) => { await gate; return slow.fetch(url) } })
  const installing = installer.install()
  const removing = installer.uninstall()
  release_()
  assert.equal((await installing).state, 'installed')
  assert.equal((await removing).state, 'not-installed')
  assert.equal(fs.existsSync(root), false)
})

test('missing or edited files show as damaged and are never loaded; reinstalling repairs', async (t) => {
  const { root, installer } = setup(t)
  await installer.install()
  const build = path.join(root, '9.9.9', 'strudel.js')

  fs.appendFileSync(build, '\nwindow.evil = 1\n')
  let status = await installer.status()
  assert.equal(status.state, 'damaged')
  assert.equal(status.installed, false)
  assert.match(status.reason, /strudel\.js does not match the pinned release/)
  assert.equal(await installer.loadBuild(), null)

  fs.rmSync(path.join(root, '9.9.9', 'LICENSE'))
  status = await installer.status()
  assert.match(status.reason, /strudel\.js does not match|LICENSE is missing/)

  fs.rmSync(path.join(root, '9.9.9', 'install.json'))
  assert.match((await installer.status()).reason, /install\.json is missing/)

  assert.equal((await installer.install()).state, 'installed')
  assert.equal(fs.readFileSync(build, 'utf8'), BUILD)
})

test('another version in the directory shows as outdated; installing replaces it', async (t) => {
  const { root, installer } = setup(t)
  fs.mkdirSync(path.join(root, '1.0.0'), { recursive: true })
  const status = await installer.status()
  assert.equal(status.state, 'outdated')
  assert.match(status.reason, /1\.0\.0 is installed; this version of Void Server uses 9\.9\.9/)
  await installer.install()
  assert.deepEqual(fs.readdirSync(root), ['9.9.9'])
})

test('uninstall removes every installed version', async (t) => {
  const { root, installer } = setup(t)
  await installer.install()
  const status = await installer.uninstall()
  assert.equal(status.state, 'not-installed')
  assert.equal(fs.existsSync(root), false)
  assert.equal((await installer.uninstall()).state, 'not-installed', 'removing twice is fine')
})
