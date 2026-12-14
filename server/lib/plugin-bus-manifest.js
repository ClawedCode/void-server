// The manifest's "bus" section: what a plugin offers on the plugin bus and what it uses from other plugins.
// Read by the loader (server/plugin-loader.js) and `npm run doctor`.
//
//   "bus": {
//     "provides":   { "<method>": { "description": "...", "input": <schema>, "output": <schema> } },
//     "emits":      { "<event>":  { "description": "...", "payload": <schema> } },
//     "requests":   ["<plugin-short-name>.<method>"],
//     "subscribes": ["<plugin-short-name>.<event>"]
//   }
//
// Method and event names are lower-case words joined by "-"; a reference names another plugin by its short name
// (void-plugin-cards is "cards"). Schemas use the subset in server/lib/json-shape.js. Malformed entries are
// dropped with a reason; the rest of the section still counts.
const { checkSchema } = require('./json-shape')

const NAME = /^[a-z][a-z0-9-]{0,47}$/
const SHORT_NAME = /^[A-Za-z0-9_-]{1,68}$/
const MAX_ENTRIES = 20
const MAX_DESCRIPTION = 200
const PLUGIN_PREFIX = 'void-plugin-'

/** `void-plugin-cards` -> `cards`: how plugins are named to each other and to the owner */
const shortName = (pluginName) => pluginName.replace(PLUGIN_PREFIX, '')

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const EMPTY = Object.freeze({ provides: {}, emits: {}, requests: [], subscribes: [] })

/** { plugin: 'void-plugin-<short>', name } for "<short>.<name>", or null */
function parseRef (ref) {
  if (typeof ref !== 'string') return null
  const dot = ref.lastIndexOf('.')
  if (dot <= 0) return null
  const short = ref.slice(0, dot)
  const name = ref.slice(dot + 1)
  if (!SHORT_NAME.test(short) || !NAME.test(name)) return null
  return { plugin: `${PLUGIN_PREFIX}${short}`, name }
}

const describe = (entry, what) => {
  if (!isPlainObject(entry)) return { problem: `${what} must be an object` }
  const { description } = entry
  if (typeof description !== 'string' || !description.trim() || description.length > MAX_DESCRIPTION) {
    return { problem: `${what}.description must be 1-${MAX_DESCRIPTION} characters` }
  }
  return { description: description.trim() }
}

// Named entries (provides or emits), each with the listed schema fields
function namedEntries (raw, kind, schemaFields, rejected) {
  const out = {}
  if (raw === undefined) return out
  if (!isPlainObject(raw)) { rejected.push(`${kind} must be an object`); return out }
  for (const [name, entry] of Object.entries(raw)) {
    const what = `${kind}.${name.slice(0, 48)}`
    if (!NAME.test(name)) { rejected.push(`${what}: names are lower-case words joined by "-"`); continue }
    if (Object.keys(out).length === MAX_ENTRIES) { rejected.push(`${what}: more than ${MAX_ENTRIES} ${kind}`); continue }
    const { problem, description } = describe(entry, what)
    if (problem) { rejected.push(problem); continue }
    const unknown = Object.keys(entry).filter(k => k !== 'description' && !schemaFields.includes(k))
    if (unknown.length) { rejected.push(`${what}: unknown fields ${unknown.join(', ').slice(0, 80)}`); continue }
    const schemaError = schemaFields.map(field =>
      (entry[field] === undefined ? `${what}.${field} is required` : checkSchema(entry[field], `${what}.${field}`))).find(Boolean)
    if (schemaError) { rejected.push(schemaError); continue }
    out[name] = { description, ...Object.fromEntries(schemaFields.map(f => [f, entry[f]])) }
  }
  return out
}

function refList (raw, kind, self, rejected) {
  if (raw === undefined) return []
  if (!Array.isArray(raw)) { rejected.push(`${kind} must be a list`); return [] }
  const out = []
  for (const ref of raw) {
    const parsed = parseRef(ref)
    if (!parsed) { rejected.push(`${kind}: ${JSON.stringify(ref).slice(0, 60)} is not "<plugin-short-name>.<name>"`); continue }
    if (parsed.plugin === self) { rejected.push(`${kind}: ${ref} names this plugin itself`); continue }
    if (out.includes(ref)) continue
    if (out.length === MAX_ENTRIES) { rejected.push(`${kind}: more than ${MAX_ENTRIES}`); continue }
    out.push(ref)
  }
  return out
}

/**
 * The normalized bus section of a manifest and the reasons for every entry left out.
 * @returns {{ bus: { provides, emits, requests, subscribes }, rejected: string[] }}
 */
function normalizeBusManifest (pluginName, raw) {
  if (raw === undefined) return { bus: { ...EMPTY }, rejected: [] }
  if (!isPlainObject(raw)) return { bus: { ...EMPTY }, rejected: ['bus must be an object'] }
  const rejected = []
  const unknown = Object.keys(raw).filter(k => !['provides', 'emits', 'requests', 'subscribes'].includes(k))
  if (unknown.length) rejected.push(`unknown bus fields ${unknown.join(', ').slice(0, 80)}`)
  return {
    bus: {
      provides: namedEntries(raw.provides, 'provides', ['input', 'output'], rejected),
      emits: namedEntries(raw.emits, 'emits', ['payload'], rejected),
      requests: refList(raw.requests, 'requests', pluginName, rejected),
      subscribes: refList(raw.subscribes, 'subscribes', pluginName, rejected)
    },
    rejected
  }
}

module.exports = { normalizeBusManifest, parseRef, shortName }
