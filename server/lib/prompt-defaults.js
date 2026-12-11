// Shipped prompt defaults (data_template/prompts/) and their content hashes.
//
// defaults-manifest.json lists, for every shipped template and variable, the hash of its current
// content and the hashes of every earlier shipped version. A stored item whose hash is one of those
// earlier versions was never customised, so it can be replaced with the current default; anything
// else is the user's own and is never touched. scripts/prompt-defaults-manifest.js regenerates the
// manifest, and a unit test fails when it is stale.
const crypto = require('crypto')
const fs = require('fs')
const path = require('path')

const TEMPLATE_DIR = path.resolve(__dirname, '../../data_template/prompts')
const MANIFEST_PATH = path.join(TEMPLATE_DIR, 'defaults-manifest.json')
const KINDS = ['templates', 'variables']
const MANIFEST_VERSION = 1
// When an item was saved is not part of what it says.
const IGNORED_FIELDS = new Set(['createdAt', 'updatedAt'])

// JSON with object keys sorted at every level, so formatting and key order never change a hash.
const canonicalJson = (value) => {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`
  }
  return JSON.stringify(value ?? null)
}

/** sha256 (hex) of an item's content: every field except its timestamps. */
const hashItem = (item) => {
  const content = Object.fromEntries(Object.entries(item || {}).filter(([key]) => !IGNORED_FIELDS.has(key)))
  return crypto.createHash('sha256').update(canonicalJson(content)).digest('hex')
}

/** The shipped defaults as { templates: { id: item }, variables: { id: item } }. */
const loadShippedDefaults = (dir = TEMPLATE_DIR) => {
  const read = (file, key) => {
    const full = path.join(dir, file)
    return fs.existsSync(full) ? JSON.parse(fs.readFileSync(full, 'utf8'))[key] || {} : {}
  }
  return { templates: read('templates.json', 'templates'), variables: read('variables.json', 'variables') }
}

const loadManifest = (file = MANIFEST_PATH) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null)

/**
 * The manifest for `shipped`, carrying forward what `previousManifest` knew: when an item's hash
 * changed, the old current hash joins its previous list. `extraPrevious` ({ kind: { id: [hash] } })
 * adds hashes recovered elsewhere (git history). A hash is never both current and previous.
 */
const buildManifest = (shipped, previousManifest, extraPrevious = {}) => {
  const manifest = {
    version: MANIFEST_VERSION,
    generatedBy: 'scripts/prompt-defaults-manifest.js',
    note: 'Content hashes of the shipped prompt defaults and of their earlier shipped versions. Regenerate, do not edit.'
  }
  for (const kind of KINDS) {
    manifest[kind] = {}
    for (const id of Object.keys(shipped[kind] || {}).sort()) {
      const current = hashItem(shipped[kind][id])
      const before = previousManifest?.[kind]?.[id]
      const previous = [
        ...(before?.previous || []),
        ...(before?.current ? [before.current] : []),
        ...(extraPrevious[kind]?.[id] || [])
      ]
      manifest[kind][id] = { current, previous: [...new Set(previous)].filter(hash => hash !== current) }
    }
  }
  return manifest
}

/**
 * Stored items that are untouched copies of an earlier shipped default: { id, previous, next } for
 * each one to replace with the current default. Pure; the caller writes the result and its history.
 */
const upgradeShippedDefaults = ({ kind, stored, defaults, manifest, log = console.log }) => {
  const upgrades = []
  for (const [id, item] of Object.entries(stored || {})) {
    const next = defaults?.[id]
    const known = manifest?.[id]?.previous
    if (!next || !known) continue
    const hash = hashItem(item)
    if (hash === hashItem(next) || !known.includes(hash)) continue
    upgrades.push({ id, previous: item, next: { ...next } })
    log(`🔄 Upgraded shipped default ${kind}/${id} to the current version (it was never customised)`)
  }
  return upgrades
}

module.exports = {
  KINDS,
  MANIFEST_PATH,
  hashItem,
  loadShippedDefaults,
  loadManifest,
  buildManifest,
  upgradeShippedDefaults
}
