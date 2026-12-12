// A plugin's manifest.json, read the same way by the loader (server/plugin-loader.js) and the plugin
// manager (server/services/plugin-manager/).
const fs = require('fs');
const path = require('path');

/**
 * @param {string} pluginPath - Plugin directory
 * @returns {Object|null} The parsed manifest, or null when the plugin has none. Throws when it does not parse.
 */
const loadPluginManifest = (pluginPath) => {
  const manifestPath = path.join(pluginPath, 'manifest.json');
  if (!fs.existsSync(manifestPath)) return null;
  return JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
};

/**
 * The same read for callers that report a broken manifest instead of throwing.
 * @param {string} pluginPath - Plugin directory
 * @returns {{manifest: Object|null, error?: string}}
 */
const readPluginManifest = (pluginPath) => {
  try {
    return { manifest: loadPluginManifest(pluginPath) };
  } catch (err) {
    return { manifest: null, error: `manifest.json is not valid JSON: ${err.message}` };
  }
};

module.exports = { loadPluginManifest, readPluginManifest };
