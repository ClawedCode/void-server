/**
 * Which plugins may message federation peers (the `federation` capability), data/config/plugin-federation.json,
 * edited on the Plugins page (Connections):
 *
 *   plugins  { "<plugin-name>": true|false }: the owner's choice per plugin. Without one, in-tree plugins may
 *            and user-installed plugins may not: a plugin that sends speaks in this server's name.
 *
 * A plugin that may not sees federation as off: no identity, no peers, its sends refused (code not-allowed)
 * and messages for it answered as not accepted.
 */
const { dataPath } = require('../utils/data-dir')
const { readJsonSync, writeJsonAtomicSync } = require('../lib/atomic-json')
const { isPluginAllowed, validPlugins, MAX_PLUGINS } = require('./plugin-context-settings')

const settingsPath = () => dataPath('config', 'plugin-federation.json')
const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)

function getPluginFederationSettings () {
  const stored = readJsonSync(settingsPath(), {}) || {}
  return { plugins: validPlugins(stored.plugins) ? { ...stored.plugins } : {} }
}

/** Merges `patch.plugins` into the stored choices. { success, settings } or { success: false, error } */
function updatePluginFederationSettings (patch) {
  if (!isPlainObject(patch) || Object.keys(patch).some(k => k !== 'plugins') || !validPlugins(patch.plugins)) {
    return { success: false, error: 'send { plugins: { "void-plugin-...": true|false } }' }
  }
  const plugins = { ...getPluginFederationSettings().plugins, ...patch.plugins }
  if (Object.keys(plugins).length > MAX_PLUGINS) return { success: false, error: `at most ${MAX_PLUGINS} plugin choices are kept` }
  writeJsonAtomicSync(settingsPath(), { plugins })
  console.log(`✏️ Plugin federation messages: ${Object.entries(patch.plugins).map(([name, on]) => `${name} ${on ? 'allowed' : 'not allowed'}`).join(', ')}`)
  return { success: true, settings: { plugins } }
}

/** Whether `plugin` may message peers now: the owner's choice, else in-tree plugins only */
const isFederationAllowed = ({ plugin, inTree }) => isPluginAllowed(getPluginFederationSettings(), { plugin, inTree })

module.exports = { getPluginFederationSettings, updatePluginFederationSettings, isFederationAllowed }
