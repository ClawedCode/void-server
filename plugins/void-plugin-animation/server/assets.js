// Versioned code assets: assets/<id>@<N>.js|.glsl, each starting with "// @asset id@N" and a one-line
// "// description". A published id@N never changes: its sha256 is in assets/assets.lock.json, and a
// file that is missing from the lock or no longer matches it is refused. Code pulls an asset in with
// a "// @use id@N" line, which expandUses replaces with the asset's source (each asset once, nested
// uses first, no cycles, limited depth).
//
// `node plugins/void-plugin-animation/server/assets.js --lock` adds lock entries for new assets; it
// never changes an existing entry.
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const { unprocessable } = require('./errors')

const ASSETS_DIR = path.join(__dirname, '..', 'assets')
const LOCK_FILE = path.join(ASSETS_DIR, 'assets.lock.json')
const FILE_PATTERN = /^([a-z][a-z0-9-]{0,39})@([1-9][0-9]{0,3})\.(js|glsl)$/
const USE_LINE = /^\s*\/\/\s*@use\b\s*(\S*)\s*$/
const REF = /^[a-z][a-z0-9-]{0,39}@[1-9][0-9]{0,3}$/
const MAX_DEPTH = 4
const LANG_NAMES = { glsl: 'GLSL', js: 'JavaScript' }

const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex')

const readLock = (dir) => {
  const file = path.join(dir, 'assets.lock.json')
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {}
}

// One asset file -> { asset } or { error }
const readAsset = (dir, name, lock) => {
  const match = FILE_PATTERN.exec(name)
  if (!match) return { error: 'File names must look like id@N.js or id@N.glsl (lower-case id, version from 1)' }
  const [, id, version, ext] = match
  const ref = `${id}@${version}`
  const bytes = fs.readFileSync(path.join(dir, name))
  const source = bytes.toString('utf8')
  const [first = '', second = ''] = source.split('\n')
  if (first.trim() !== `// @asset ${ref}`) return { error: `The first line must be the header "// @asset ${ref}"` }
  const description = /^\/\/\s*(\S.*)$/.exec(second.trim())
  if (!description || description[1].startsWith('@')) return { error: 'The second line must be a "// description" comment' }
  const hash = sha256(bytes)
  if (!Object.hasOwn(lock, ref)) return { error: `${ref} is not in assets.lock.json; add it with: node plugins/void-plugin-animation/server/assets.js --lock` }
  if (lock[ref] !== hash) return { error: `${ref} changed after it was published; restore it and publish the change as ${id}@${Number(version) + 1}` }
  return { asset: { ref, id, version: Number(version), lang: ext, description: description[1].trim(), source: source.replace(/\n+$/, ''), sha256: hash } }
}

// -> { dir, assets: Map<ref, asset>, errors: [{ file, message }] }
const loadAssetLibrary = (dir = ASSETS_DIR) => {
  const assets = new Map()
  const errors = []
  const names = fs.existsSync(dir) ? fs.readdirSync(dir).filter(n => /\.(js|glsl)$/.test(n)).sort() : []
  const lock = readLock(dir)
  for (const name of names) {
    const { asset, error } = readAsset(dir, name, lock)
    if (asset) assets.set(asset.ref, asset)
    else errors.push({ file: name, message: error })
  }
  return { dir, assets, errors }
}

// Assets with a valid name whose ref is not locked yet: [{ ref, sha256 }]
const missingLockEntries = (dir = ASSETS_DIR) => {
  const lock = readLock(dir)
  return fs.readdirSync(dir).map(name => FILE_PATTERN.exec(name)).filter(Boolean)
    .map(([name, id, version]) => ({ ref: `${id}@${version}`, sha256: sha256(fs.readFileSync(path.join(dir, name))) }))
    .filter(entry => !Object.hasOwn(lock, entry.ref))
}

const unknownAsset = (ref, library) => {
  const id = ref.split('@')[0]
  const versions = [...library.assets.values()].filter(a => a.id === id).map(a => a.ref)
  return versions.length
    ? unprocessable(`Unknown asset version ${ref}; available: ${versions.join(', ')}`)
    : unprocessable(`Unknown asset ${ref}`)
}

// Replaces "// @use id@N" lines in code (language lang: 'glsl' | 'js') with the asset sources.
// -> { code, used: [ref] (dependencies first), lineMap: [{ origin: 'code' | ref, line }] per output line }
const expandUses = (code, { library, lang, maxDepth = MAX_DEPTH }) => {
  const used = []
  const out = []
  const lineMap = []

  const expand = (text, origin, chain) => {
    text.split('\n').forEach((line, index) => {
      const use = USE_LINE.exec(line)
      if (!use) {
        out.push(line)
        lineMap.push({ origin, line: index + 1 })
        return
      }
      const ref = use[1]
      if (!REF.test(ref)) throw unprocessable(`"${line.trim()}" must name a pinned version, such as // @use noise@1`)
      if (chain.includes(ref)) throw unprocessable(`Assets use each other in a cycle: ${[...chain, ref].join(' -> ')}`)
      if (used.includes(ref)) return
      const asset = library.assets.get(ref)
      if (!asset) throw unknownAsset(ref, library)
      if (asset.lang !== lang) throw unprocessable(`${ref} is ${LANG_NAMES[asset.lang]} and cannot be used in ${LANG_NAMES[lang]} code`)
      if (chain.length >= maxDepth) throw unprocessable(`Asset uses nest deeper than ${maxDepth}: ${[...chain, ref].join(' -> ')}`)
      expand(asset.source, ref, [...chain, ref])
      used.push(ref)
    })
  }

  expand(code, 'code', [])
  return { code: out.join('\n'), used, lineMap }
}

if (require.main === module && process.argv.includes('--lock')) {
  const added = missingLockEntries()
  const lock = { ...readLock(ASSETS_DIR), ...Object.fromEntries(added.map(e => [e.ref, e.sha256])) }
  const sorted = Object.fromEntries(Object.keys(lock).sort().map(ref => [ref, lock[ref]]))
  fs.writeFileSync(LOCK_FILE, `${JSON.stringify(sorted, null, 2)}\n`)
  console.log(added.length ? `Locked ${added.map(e => e.ref).join(', ')}` : 'Nothing to lock')
}

module.exports = { loadAssetLibrary, expandUses, missingLockEntries, ASSETS_DIR, LOCK_FILE }
