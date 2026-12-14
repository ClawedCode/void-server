// Guard: Strudel (AGPL-3.0-or-later) is never part of Void Server (MIT). It is installed by the owner into
// data/vendor/strudel/ (ADR 0015), so no Strudel package may appear in any package.json or lockfile, no
// tracked file may be (or contain) its build, the client bundle must not carry it, and the Docker build
// context must keep data/ out.
const test = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('crypto')
const fs = require('fs')
const path = require('path')
const { execFileSync } = require('child_process')
const { RELEASE } = require('../../../server/lib/audio-render/strudel/release')

const ROOT = path.join(__dirname, '../../..')
// Package names of the Strudel project (all AGPL): the @strudel scope and its audio engine
const STRUDEL_PACKAGE = /^(?:@strudel\/|superdough$)/
// Text that only the Strudel build itself contains (its log lines), never code that talks to it
const BUILD_MARKERS = ['[superdough] AudioWorklets loaded', '@strudel/pattern loaded', 'renderPatternAudio']
const PINNED = new Set(Object.values(RELEASE.files).filter(f => f.from.endsWith('.js')).map(f => f.sha256))

const trackedFiles = () => execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' })
  .split('\0').filter(f => f && fs.existsSync(path.join(ROOT, f)) && fs.statSync(path.join(ROOT, f)).isFile())

const DEPENDENCY_FIELDS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies', 'bundleDependencies', 'bundledDependencies']

// Every Strudel package a package.json or package-lock.json names, as "file: name"
const strudelPackagesIn = (file) => {
  const json = JSON.parse(fs.readFileSync(path.join(ROOT, file), 'utf8'))
  const names = []
  for (const field of DEPENDENCY_FIELDS) {
    const deps = json[field]
    names.push(...(Array.isArray(deps) ? deps : Object.keys(deps || {})))
  }
  // Lockfile v2/v3: "packages" keyed by node_modules path, each with its own dependencies
  for (const [key, entry] of Object.entries(json.packages || {})) {
    names.push(key.replace(/^.*node_modules\//, ''))
    for (const field of DEPENDENCY_FIELDS) names.push(...Object.keys(entry?.[field] || {}))
  }
  // Lockfile v1: "dependencies" tree
  const walk = (deps) => {
    for (const [name, entry] of Object.entries(deps || {})) {
      names.push(name, ...Object.keys(entry?.requires || {}))
      walk(entry?.dependencies)
    }
  }
  if (json.lockfileVersion === 1) walk(json.dependencies)
  return [...new Set(names.filter(name => STRUDEL_PACKAGE.test(name)))].map(name => `${file}: ${name}`)
}

const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')

const filesUnder = (dir) => (fs.existsSync(dir)
  ? fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name)
    return entry.isDirectory() ? filesUnder(full) : [full]
  })
  : [])

test('no package.json or lockfile in the repository names a Strudel package', () => {
  const manifests = trackedFiles().filter(f => /(?:^|\/)(?:package|package-lock|npm-shrinkwrap)\.json$/.test(f))
  assert.ok(manifests.includes('package-lock.json') && manifests.includes('client/package-lock.json'), 'the lockfiles are checked')
  assert.deepEqual(manifests.flatMap(strudelPackagesIn), [])
})

test('no tracked file is or contains the Strudel build', () => {
  const found = []
  for (const file of trackedFiles()) {
    if (file.startsWith('data/vendor/')) found.push(`${file}: under data/vendor`)
    const full = path.join(ROOT, file)
    if (fs.statSync(full).size > 20 * 1024 * 1024) continue
    if (PINNED.has(sha256(full))) found.push(`${file}: is the pinned build`)
    const text = fs.readFileSync(full, 'latin1')
    const marker = BUILD_MARKERS.find(m => text.includes(m))
    // This guard names the markers itself
    if (marker && file !== 'tests/unit/guards/no-strudel-bundled.test.js') found.push(`${file}: contains "${marker}"`)
  }
  assert.deepEqual(found, [])
})

// CI's build job sets VOID_GUARD_CLIENT_DIST after building, so there the bundle must be present
test('the client bundle, when built, carries no Strudel code', () => {
  const dist = path.join(ROOT, 'client', 'dist')
  if (process.env.VOID_GUARD_CLIENT_DIST) assert.ok(fs.existsSync(path.join(dist, 'index.html')), 'client/dist is built')
  const found = []
  for (const full of filesUnder(dist)) {
    const text = fs.readFileSync(full, 'latin1')
    const marker = BUILD_MARKERS.find(m => text.includes(m))
    if (marker) found.push(`${path.relative(ROOT, full)}: contains "${marker}"`)
    if (PINNED.has(sha256(full))) found.push(`${path.relative(ROOT, full)}: is the pinned build`)
  }
  assert.deepEqual(found, [])
})

test('the Docker build context leaves data/ (and with it data/vendor/strudel) out of the image', () => {
  const lines = fs.readFileSync(path.join(ROOT, '.dockerignore'), 'utf8').split('\n').map(l => l.trim())
  assert.ok(lines.includes('data/'), '.dockerignore excludes data/')
  assert.ok(!lines.some(l => /^!.*data\//.test(l) && !l.includes('data_template')), 'nothing under data/ is re-included')
})
