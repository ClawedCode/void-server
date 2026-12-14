// Installs, checks and removes the owner's copy of Strudel in data/vendor/strudel/<version>/. The install
// fetches exactly the pinned tarball (release.js), refuses it unless its sha512 is the pinned integrity,
// reads only the listed files out of it (never writing a path taken from the archive), checks each file's
// sha256, and moves the finished directory into place in one rename. The directory also gets the license
// text, a SOURCE.txt naming the upstream source, and install.json. status() re-hashes the files every time,
// so a missing or edited file shows as damaged instead of being loaded.
const crypto = require('crypto')
const fs = require('fs')
const fsp = fs.promises
const path = require('path')
const { dataPath } = require('../../../utils/data-dir')
const { readTarFiles } = require('../../tar-read')
const { RELEASE } = require('./release')

const FETCH_TIMEOUT_MS = 60 * 1000
const MANIFEST = 'install.json'
const SOURCE_FILE = 'SOURCE.txt'

const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex')
const sha512Integrity = (bytes) => `sha512-${crypto.createHash('sha512').update(bytes).digest('base64')}`

const readJson = (file) => fsp.readFile(file, 'utf8').then(JSON.parse, () => null).catch(() => null)

const sourceText = (release, installedAt) => `${release.name} ${release.version} (${release.package} on npm)
License: ${release.license} (the full text is in LICENSE next to this file)
Source code: ${release.source}
Fetched from: ${release.tarball}
Package integrity: ${release.integrity}
Installed by Void Server: ${installedAt}

Void Server is MIT licensed and does not include Strudel: this copy was installed into your data directory
when you chose to install it. Remove it from Settings > AI > Software, or delete this directory.
`

const createStrudelInstall = ({
  root = dataPath('vendor', 'strudel'),
  release = RELEASE,
  fetch: fetchFn = (...args) => fetch(...args),
  timeoutMs = FETCH_TIMEOUT_MS
} = {}) => {
  const dir = path.join(root, release.version)
  const shown = `data/vendor/strudel/${release.version}`
  const base = { version: release.version, license: release.license, source: release.source, package: release.package, dir: shown }

  // -> { state: 'not-installed' | 'installed' | 'damaged' | 'outdated', installed, reason, installedAt, ...base }
  const status = async () => {
    const entries = await fsp.readdir(root).catch(() => [])
    const versions = entries.filter(name => !name.startsWith('.'))
    if (!versions.includes(release.version)) {
      if (!versions.length) return { ...base, state: 'not-installed', installed: false, reason: `${release.name} is not installed`, installedAt: null }
      return { ...base, state: 'outdated', installed: false, reason: `${release.name} ${versions.join(', ')} is installed; this version of Void Server uses ${release.version}: install it again`, installedAt: null }
    }
    const manifest = await readJson(path.join(dir, MANIFEST))
    const problem = !manifest || manifest.version !== release.version || manifest.integrity !== release.integrity
      ? `${MANIFEST} is missing or is not this release's`
      : await firstFileProblem()
    if (problem) return { ...base, state: 'damaged', installed: false, reason: `The installed files are damaged (${problem}): install again or remove`, installedAt: manifest?.installedAt || null }
    return { ...base, state: 'installed', installed: true, reason: null, installedAt: manifest.installedAt }
  }

  const firstFileProblem = async () => {
    for (const [name, { sha256: expected }] of Object.entries(release.files)) {
      const bytes = await fsp.readFile(path.join(dir, name)).catch(() => null)
      if (!bytes) return `${name} is missing`
      if (sha256(bytes) !== expected) return `${name} does not match the pinned release`
    }
    return null
  }

  // The verified browser build -> { version, source } | null
  const loadBuild = async () => {
    const bytes = await fsp.readFile(path.join(dir, 'strudel.js')).catch(() => null)
    if (!bytes || sha256(bytes) !== release.files['strudel.js'].sha256) return null
    return { version: release.version, source: bytes.toString('utf8') }
  }

  const download = async (signal) => {
    const signals = [AbortSignal.timeout(timeoutMs), ...(signal ? [signal] : [])]
    const res = await fetchFn(release.tarball, { signal: AbortSignal.any(signals), redirect: 'follow' })
    if (!res.ok) throw new Error(`The npm registry answered ${res.status} for ${release.tarball}`)
    const tooLarge = () => new Error(`The package is larger than ${release.maxTarballBytes} bytes`)
    if (Number(res.headers.get('content-length')) > release.maxTarballBytes) throw tooLarge()
    // The cap holds while reading, with or without a Content-Length: leaving the loop cancels the stream
    const chunks = []
    let total = 0
    for await (const chunk of res.body) {
      total += chunk.length
      if (total > release.maxTarballBytes) throw tooLarge()
      chunks.push(chunk)
    }
    return Buffer.concat(chunks, total)
  }

  // Install and uninstall run one at a time: a removal waits for an install in progress, and the reverse
  let queue = Promise.resolve()
  const exclusive = (fn) => {
    const run = queue.then(fn)
    queue = run.catch(() => {})
    return run
  }

  // emit(line) reports progress; resolves the new status. Nothing is left behind when a step fails.
  const install = ({ emit = () => {}, signal } = {}) => exclusive(async () => {
    emit(`Fetching ${release.package}@${release.version} (${release.license}) from ${release.tarball}`)
    const tarball = await download(signal)
    const integrity = sha512Integrity(tarball)
    if (integrity !== release.integrity) throw new Error(`Integrity check failed: the package's sha512 is ${integrity}, expected ${release.integrity}. Nothing was installed.`)
    emit(`Integrity verified: ${tarball.length} bytes, ${release.integrity.slice(0, 22)}...`)

    const wanted = Object.values(release.files).map(f => f.from)
    const found = readTarFiles(tarball, wanted)
    for (const [name, { from, sha256: expected }] of Object.entries(release.files)) {
      const bytes = found.get(from)
      if (!bytes) throw new Error(`The package has no ${from}. Nothing was installed.`)
      if (sha256(bytes) !== expected) throw new Error(`${from} does not match the pinned sha256. Nothing was installed.`)
      emit(`Verified ${name} (sha256 ${expected.slice(0, 12)}...)`)
    }
    const pkg = JSON.parse(found.get(release.files['package.json'].from).toString('utf8'))
    if (pkg.name !== release.package || pkg.version !== release.version || pkg.license !== release.license) {
      throw new Error(`The package says it is ${pkg.name}@${pkg.version} (${pkg.license}), expected ${release.package}@${release.version} (${release.license})`)
    }

    const installedAt = new Date().toISOString()
    await fsp.mkdir(root, { recursive: true })
    const temp = path.join(root, `.install-${crypto.randomBytes(4).toString('hex')}`)
    await fsp.mkdir(temp)
    const written = (async () => {
      for (const [name, { from }] of Object.entries(release.files)) await fsp.writeFile(path.join(temp, name), found.get(from))
      await fsp.writeFile(path.join(temp, SOURCE_FILE), sourceText(release, installedAt))
      const manifest = {
        name: release.name,
        package: release.package,
        version: release.version,
        license: release.license,
        source: release.source,
        tarball: release.tarball,
        integrity: release.integrity,
        files: Object.fromEntries(Object.entries(release.files).map(([name, f]) => [name, f.sha256])),
        installedAt
      }
      await fsp.writeFile(path.join(temp, MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`)
      await fsp.rm(dir, { recursive: true, force: true })
      await fsp.rename(temp, dir)
    })()
    await written.catch(async (err) => {
      await fsp.rm(temp, { recursive: true, force: true })
      throw err
    })
    // Other versions and stale temp directories go
    for (const name of await fsp.readdir(root)) {
      if (name !== release.version) await fsp.rm(path.join(root, name), { recursive: true, force: true })
    }
    emit(`Installed into ${shown} (license and source in LICENSE and ${SOURCE_FILE} there)`)
    return status()
  })

  // Removes every installed version -> the new status
  const uninstall = () => exclusive(async () => {
    await fsp.rm(root, { recursive: true, force: true })
    return status()
  })

  return { status, install, uninstall, loadBuild, release }
}

module.exports = { createStrudelInstall }
