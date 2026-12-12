// The owner's dashboard layout (data/config/dashboard-layout.json), so it follows them across devices:
//
//   { version: 1, widgets: [{ key, size, hidden }], updatedAt }
//
// key is core:<id> or <plugin name>:<id>; size is sm, md or lg. Entries are kept in the owner's order. Keys of
// widgets that are not loaded right now (a disabled plugin) are kept too: the dashboard ignores them and they
// come back with the plugin. No saved layout means the default (every widget, registry order, default sizes).
const fs = require('fs')
const { HttpError } = require('../lib/http-error')
const { readJson, writeJsonAtomic } = require('../lib/atomic-json')
const { dataPath } = require('../utils/data-dir')

const MAX_WIDGETS = 100
const SIZES = ['sm', 'md', 'lg']
const KEY = /^(core|void-plugin-[A-Za-z0-9_-]{1,64}):[a-z0-9][a-z0-9-]{0,63}$/
const ENTRY_FIELDS = new Set(['key', 'size', 'hidden'])

const isPlainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)

const checkEntry = (entry, i, seen) => {
  if (!isPlainObject(entry)) return `widgets[${i}] must be an object`
  const unknown = Object.keys(entry).filter(k => !ENTRY_FIELDS.has(k))
  if (unknown.length) return `widgets[${i}] has unknown fields: ${unknown.join(', ')}`
  if (typeof entry.key !== 'string' || !KEY.test(entry.key)) return `widgets[${i}].key must look like core:<id> or void-plugin-<name>:<id>`
  if (seen.has(entry.key)) return `widgets[${i}].key ${entry.key} is listed twice`
  if (!SIZES.includes(entry.size)) return `widgets[${i}].size must be one of ${SIZES.join(', ')}`
  if (entry.hidden !== undefined && typeof entry.hidden !== 'boolean') return `widgets[${i}].hidden must be true or false`
  return null
}

// { widgets } normalized, or { error } naming the first problem
const parseLayout = (body) => {
  if (!isPlainObject(body)) return { error: 'Layout must be an object' }
  const extra = Object.keys(body).filter(k => k !== 'widgets')
  if (extra.length) return { error: `Unknown layout fields: ${extra.join(', ')}` }
  if (!Array.isArray(body.widgets)) return { error: 'widgets must be an array' }
  if (body.widgets.length > MAX_WIDGETS) return { error: `At most ${MAX_WIDGETS} widgets` }
  const seen = new Set()
  for (const [i, entry] of body.widgets.entries()) {
    const error = checkEntry(entry, i, seen)
    if (error) return { error }
    seen.add(entry.key)
  }
  return { widgets: body.widgets.map(({ key, size, hidden }) => ({ key, size, hidden: hidden === true })) }
}

/** The normalized widget list of a layout body; a 400 HttpError naming the first problem otherwise. */
const validateLayout = (body) => {
  const { widgets, error } = parseLayout(body)
  if (error) throw new HttpError(400, error)
  return widgets
}

const createDashboardLayoutStore = ({ file = dataPath('config', 'dashboard-layout.json'), now = () => new Date() } = {}) => {
  // A file that does not parse or validate reads as no layout (the default), and the next save replaces it
  const get = async () => {
    const stored = await readJson(file, null).catch(err => {
      console.log(`⚠️ Dashboard layout unreadable, using the default: ${err.message}`)
      return null
    })
    const { widgets } = stored ? parseLayout({ widgets: stored.widgets }) : {}
    return widgets ? { widgets, updatedAt: stored.updatedAt ?? null } : null
  }

  const save = async (body) => {
    const layout = { widgets: validateLayout(body), updatedAt: now().toISOString() }
    await writeJsonAtomic(file, { version: 1, ...layout })
    return layout
  }

  const reset = () => fs.promises.rm(file, { force: true })

  return { get, save, reset }
}

let defaultStore = null
const getDashboardLayoutStore = () => {
  defaultStore ??= createDashboardLayoutStore()
  return defaultStore
}

module.exports = { validateLayout, createDashboardLayoutStore, getDashboardLayoutStore, MAX_WIDGETS, SIZES }
