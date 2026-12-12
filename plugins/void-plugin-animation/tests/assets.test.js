// Versioned code assets: loading and header checks, the lockfile that keeps a published id@N immutable,
// and expanding "// @use id@N" lines (dedupe, nesting, cycles, depth, unknown ids, language).
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const crypto = require('crypto')
const { loadAssetLibrary, expandUses, missingLockEntries, ASSETS_DIR, LOCK_FILE } = require('../server/assets')
require('./support/core-lib')

const tmpDir = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'animation-assets-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

const sha = (text) => crypto.createHash('sha256').update(text).digest('hex')

// Writes assets { 'a@1.js': body } with headers and a matching lockfile (unless lock is given)
const library = (t, files, { lock = null } = {}) => {
  const dir = tmpDir(t)
  const entries = {}
  for (const [name, body] of Object.entries(files)) {
    const ref = name.replace(/\.(js|glsl)$/, '')
    const text = body.startsWith('// @asset') ? body : `// @asset ${ref}\n// Test asset ${ref}.\n${body}\n`
    fs.writeFileSync(path.join(dir, name), text)
    entries[ref] = sha(text)
  }
  fs.writeFileSync(path.join(dir, 'assets.lock.json'), JSON.stringify(lock || entries))
  return loadAssetLibrary(dir)
}

test('the shipped library has exactly the four generic assets, all valid', () => {
  const lib = loadAssetLibrary()
  assert.deepEqual(lib.errors, [])
  assert.deepEqual([...lib.assets.keys()].sort(), ['easing@1', 'noise@1', 'palette@1', 'prng@1'])
  const noise = lib.assets.get('noise@1')
  assert.equal(noise.id, 'noise')
  assert.equal(noise.version, 1)
  assert.equal(noise.lang, 'glsl')
  assert.match(noise.description, /noise/i)
  assert.equal(lib.assets.get('prng@1').lang, 'js')
})

test('published assets are immutable: every file hash matches assets.lock.json and no locked version is missing', () => {
  const lock = JSON.parse(fs.readFileSync(LOCK_FILE, 'utf8'))
  const files = fs.readdirSync(ASSETS_DIR).filter(n => /\.(js|glsl)$/.test(n))
  const refs = files.map(n => n.replace(/\.(js|glsl)$/, ''))
  for (const name of files) {
    const ref = name.replace(/\.(js|glsl)$/, '')
    assert.equal(sha(fs.readFileSync(path.join(ASSETS_DIR, name))), lock[ref], `${name} changed after it was published: add a new version (${ref.split('@')[0]}@${Number(ref.split('@')[1]) + 1}) instead`)
  }
  for (const ref of Object.keys(lock)) assert.ok(refs.includes(ref), `${ref} is in the lockfile but its file is gone; published versions are never removed`)
})

test('an asset whose hash differs from the lock, or that is not locked, is refused with a clear error', (t) => {
  const lib = library(t, { 'a@1.js': 'const a = 1', 'b@1.js': 'const b = 1' }, { lock: { 'a@1': 'f'.repeat(64) } })
  assert.equal(lib.assets.size, 0)
  assert.match(lib.errors.find(e => e.file === 'a@1.js').message, /changed after it was published/)
  assert.match(lib.errors.find(e => e.file === 'b@1.js').message, /not in assets.lock.json/)
  assert.deepEqual(missingLockEntries(lib.dir).map(e => e.ref), ['b@1'])
})

test('a bad file name or header is refused', (t) => {
  const dir = tmpDir(t)
  fs.writeFileSync(path.join(dir, 'Bad Name@1.js'), '// @asset Bad Name@1\n// x\n')
  fs.writeFileSync(path.join(dir, 'c@1.js'), '// @asset c@2\n// wrong version in the header\n')
  fs.writeFileSync(path.join(dir, 'd@1.glsl'), '// @asset d@1\n\nfloat d() { return 1.0; }\n')
  fs.writeFileSync(path.join(dir, 'assets.lock.json'), '{}')
  const lib = loadAssetLibrary(dir)
  assert.equal(lib.assets.size, 0)
  assert.equal(lib.errors.length, 3)
  assert.match(lib.errors.find(e => e.file === 'c@1.js').message, /header/)
  assert.match(lib.errors.find(e => e.file === 'd@1.glsl').message, /description/)
})

test('expandUses inlines each asset once, keeps other lines and maps lines back to their origin', () => {
  const lib = loadAssetLibrary()
  const code = 'void mainImage(out vec4 c, in vec2 p) {}\n// @use noise@1\n// @use palette@1\n//   @use noise@1\nfloat x = 1.0;'
  const out = expandUses(code, { library: lib, lang: 'glsl' })
  assert.deepEqual(out.used, ['noise@1', 'palette@1'])
  assert.equal(out.code.split('\n').filter(l => l.startsWith('// @asset noise@1')).length, 1)
  assert.match(out.code, /float fbm\(vec2 p\)/)
  assert.match(out.code, /vec3 palette\(/)
  const lines = out.code.split('\n')
  assert.equal(lines[0], 'void mainImage(out vec4 c, in vec2 p) {}')
  assert.deepEqual(out.lineMap[0], { origin: 'code', line: 1 })
  const fbmLine = lines.findIndex(l => l.startsWith('float fbm('))
  assert.equal(out.lineMap[fbmLine].origin, 'noise@1')
  assert.equal(lines[out.lineMap.length - 1], 'float x = 1.0;')
  assert.deepEqual(out.lineMap.at(-1), { origin: 'code', line: 5 })
})

test('nested uses resolve; cycles and too-deep chains are 422s that name the chain', (t) => {
  const nested = library(t, { 'a@1.js': '// @use b@1\nconst a = b', 'b@1.js': 'const b = 2' })
  assert.deepEqual(expandUses('// @use a@1', { library: nested, lang: 'js' }).used, ['b@1', 'a@1'])

  const cyclic = library(t, { 'a@1.js': '// @use b@1\nconst a = 1', 'b@1.js': '// @use a@1\nconst b = 1' })
  assert.throws(() => expandUses('// @use a@1', { library: cyclic, lang: 'js' }), (err) => err.status === 422 && /a@1 -> b@1 -> a@1/.test(err.message))

  const deep = library(t, { 'a@1.js': '// @use b@1', 'b@1.js': '// @use c@1', 'c@1.js': '// @use d@1', 'd@1.js': 'const d = 1' })
  assert.throws(() => expandUses('// @use a@1', { library: deep, lang: 'js', maxDepth: 3 }), (err) => err.status === 422 && /deeper than 3/.test(err.message))
  assert.equal(expandUses('// @use a@1', { library: deep, lang: 'js', maxDepth: 4 }).used.length, 4)
})

test('unknown ids or versions, unpinned uses and the wrong language are clear 422s', () => {
  const lib = loadAssetLibrary()
  assert.throws(() => expandUses('// @use noise@9', { library: lib, lang: 'glsl' }), (err) => err.status === 422 && /noise@9/.test(err.message) && /noise@1/.test(err.message))
  assert.throws(() => expandUses('// @use nothing@1', { library: lib, lang: 'glsl' }), (err) => err.status === 422 && /Unknown asset nothing@1/.test(err.message))
  assert.throws(() => expandUses('// @use noise', { library: lib, lang: 'glsl' }), (err) => err.status === 422 && /version/.test(err.message))
  assert.throws(() => expandUses('// @use prng@1', { library: lib, lang: 'glsl' }), (err) => err.status === 422 && /JavaScript/.test(err.message))
  assert.throws(() => expandUses('// @use noise@1', { library: lib, lang: 'js' }), (err) => err.status === 422 && /GLSL/.test(err.message))
})
