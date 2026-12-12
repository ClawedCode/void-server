// A plugin's manifest.json, read the same way by the loader (server/plugin-loader.js) and the plugin
// manager (server/services/plugin-manager/). Fields the server does not know are ignored.
const fs = require('fs');
const path = require('path');
const { isInside } = require('./safe-path');
const { compareVersions } = require('./compare-versions');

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

// What require() finds for the (absolute) plugin directory (package.json "main", else index.js), or null
const nodeEntry = (pluginPath) => {
  try {
    return require.resolve(pluginPath);
  } catch (err) {
    if (err.code === 'MODULE_NOT_FOUND') return null;
    throw err;
  }
};

const packageMain = (pluginPath) => {
  const file = path.join(pluginPath, 'package.json');
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')).main : undefined;
};

/**
 * The plugin's server entry file. manifest "server.entry" (a path inside the plugin directory) comes first;
 * without it (or when the file it names is missing) the entry is what require() finds for the directory,
 * package.json "main" or a root index.js, as plugins written before server.entry existed expect.
 * @param {string} pluginPath - Plugin directory
 * @param {Object|null} manifest - Its manifest
 * @returns {{entry: string|null, error?: string, note?: string}} entry null without error: a client-only plugin
 */
const resolveServerEntry = (pluginPath, manifest) => {
  const declared = manifest?.server?.entry;
  const base = path.resolve(pluginPath);
  let note;
  if (typeof declared === 'string' && declared.trim()) {
    const file = path.resolve(base, declared);
    if (!isInside(base, file)) return { entry: null, error: `server.entry ${JSON.stringify(declared)} is outside the plugin directory` };
    if (fs.existsSync(file) && fs.statSync(file).isFile()) return { entry: file };
    note = `server.entry ${JSON.stringify(declared)} not found`;
  }
  const entry = nodeEntry(base);
  if (entry) return { entry, ...(note && { note: `${note}, using ${path.relative(base, entry)}` }) };
  if (note) return { entry: null, error: note };
  const main = packageMain(pluginPath);
  if (main !== undefined) return { entry: null, error: `package.json "main" ${JSON.stringify(main)} not found` };
  return { entry: null };
};

/**
 * Why the running server is too old for the plugin, or null. A missing or unreadable manifest
 * "minServerVersion", or an unknown app version, never blocks loading.
 * @param {Object|null} manifest
 * @param {string|null} appVersion - The running void-server version
 */
const minServerVersionError = (manifest, appVersion) => {
  const min = manifest?.minServerVersion;
  if (min === undefined || !appVersion) return null;
  return compareVersions(appVersion, min) === -1
    ? `Requires void-server ${min} or later (this is ${appVersion}); update void-server or install an older version of the plugin`
    : null;
};

module.exports = { loadPluginManifest, readPluginManifest, resolveServerEntry, minServerVersionError };
