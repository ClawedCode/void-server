/**
 * Plugin chat context settings (data/config/plugin-context.json), edited on the Plugins page (Connections):
 *
 *   enabled      false: no provider runs and chat prompts carry no plugin context
 *   budgetTokens 50-4000 (default 400): estimated tokens all plugin context together may use, headings and
 *                untrusted-data wrappers included; separate from the memory budget, so plugins never crowd out
 *                recalled memories
 *   timeoutMs    100-10000 (default 1500): how long chat waits for the providers, which run side by side and
 *                alongside memory recall
 *   plugins      { "<plugin-name>": true|false }: the owner's choice per plugin. Without one, providers of in-tree
 *                plugins run and those of user-installed plugins do not.
 *
 * A missing or out-of-range stored value reads as its default; an update with one is refused.
 */
const { dataPath } = require('../utils/data-dir')
const { readJsonSync, writeJsonAtomicSync } = require('../lib/atomic-json')

const settingsPath = () => dataPath('config', 'plugin-context.json')
const PLUGIN_NAME = /^void-plugin-[A-Za-z0-9_-]{1,68}$/
const MAX_PLUGINS = 200

const DEFAULTS = Object.freeze({ enabled: true, budgetTokens: 400, timeoutMs: 1500, plugins: Object.freeze({}) })
const RANGES = { budgetTokens: [50, 4000], timeoutMs: [100, 10000] }

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const inRange = (key, value) => Number.isInteger(value) && value >= RANGES[key][0] && value <= RANGES[key][1]
const validPlugins = (value) => isPlainObject(value) && Object.keys(value).length <= MAX_PLUGINS &&
  Object.entries(value).every(([name, on]) => PLUGIN_NAME.test(name) && typeof on === 'boolean')

function getPluginContextSettings () {
  const stored = readJsonSync(settingsPath(), {}) || {}
  return {
    enabled: typeof stored.enabled === 'boolean' ? stored.enabled : DEFAULTS.enabled,
    budgetTokens: inRange('budgetTokens', stored.budgetTokens) ? stored.budgetTokens : DEFAULTS.budgetTokens,
    timeoutMs: inRange('timeoutMs', stored.timeoutMs) ? stored.timeoutMs : DEFAULTS.timeoutMs,
    plugins: validPlugins(stored.plugins) ? { ...stored.plugins } : {}
  }
}

function validatePatch (patch) {
  if (!isPlainObject(patch)) return 'settings must be an object'
  for (const [key, value] of Object.entries(patch)) {
    if (key === 'enabled') {
      if (typeof value !== 'boolean') return 'enabled must be true or false'
    } else if (Object.hasOwn(RANGES, key)) {
      if (!inRange(key, value)) return `${key} must be a whole number from ${RANGES[key][0]} to ${RANGES[key][1]}`
    } else if (key === 'plugins') {
      if (!validPlugins(value)) return 'plugins must map plugin names (void-plugin-...) to true or false'
    } else {
      return `unknown setting "${String(key).slice(0, 40)}"`
    }
  }
  return null
}

/** Applies a patch; `plugins` entries are merged into the stored choices. { success, settings } or { success: false, error } */
function updatePluginContextSettings (patch) {
  const error = validatePatch(patch)
  if (error) return { success: false, error }
  const current = getPluginContextSettings()
  const plugins = { ...current.plugins, ...(patch.plugins || {}) }
  if (Object.keys(plugins).length > MAX_PLUGINS) return { success: false, error: `at most ${MAX_PLUGINS} plugin choices are kept` }
  const settings = { ...current, ...patch, plugins }
  writeJsonAtomicSync(settingsPath(), settings)
  console.log(`✏️ Plugin chat context: ${settings.enabled ? 'on' : 'off'}, budget ${settings.budgetTokens} tokens, ${settings.timeoutMs} ms`)
  return { success: true, settings }
}

/** Whether a plugin's providers run: the owner's choice, else on for in-tree plugins only */
const isPluginAllowed = (settings, { plugin, inTree }) =>
  (Object.hasOwn(settings.plugins, plugin) ? settings.plugins[plugin] : Boolean(inTree))

module.exports = { getPluginContextSettings, updatePluginContextSettings, isPluginAllowed, validPlugins, MAX_PLUGINS }
