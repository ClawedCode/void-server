/**
 * Plugin manager: installed plugins (plugins/ and data/plugins/) and the catalog entries not yet installed.
 */

const fs = require('fs');
const path = require('path');
const { normalizeCapabilities } = require('../../plugin-loader');
const {
  CORE_PLUGINS_DIR,
  USER_PLUGINS_DIR,
  loadConfig,
  loadManifest,
  getInstallationType
} = require('./config');
const { loadPluginManifest } = require('../../lib/plugin-manifest');

/**
 * Scan a directory for plugins and return their info
 * @param {string} dir - Directory to scan
 * @param {Object} config - Plugin config object
 * @param {Object} manifest - Plugin manifest object
 * @param {boolean} isUserDir - Whether this is the user plugins directory
 * @returns {Array} Array of plugin objects
 */
const scanPluginsDir = (dir, config, manifest, isUserDir = false) => {
  if (!fs.existsSync(dir)) return [];

  return fs.readdirSync(dir, { withFileTypes: true })
    .filter(entry => entry.name.startsWith('void-plugin-'))
    .map(entry => {
      const name = entry.name;
      const pluginPath = path.join(dir, name);

      // Skip if not a real directory (broken symlink, etc.)
      try {
        const lstat = fs.lstatSync(pluginPath);
        if (lstat.isSymbolicLink()) {
          // Try to resolve symlink - may fail on Windows
          try {
            const realPath = fs.realpathSync(pluginPath);
            if (!fs.existsSync(realPath)) return null;
          } catch {
            // Symlink resolution failed, skip this entry
            return null;
          }
        } else if (!lstat.isDirectory()) {
          return null;
        }
      } catch {
        // lstat failed, skip this entry
        return null;
      }

      try {
        const pluginManifest = loadPluginManifest(pluginPath);
        const pluginConfig = config[name] || {};
        const catalogEntry = manifest.plugins?.[name];

        return {
          name,
          installed: true,
          enabled: pluginConfig.enabled !== false, // default true
          builtIn: !isUserDir,
          userInstalled: isUserDir,
          installationType: getInstallationType(name),
          version: pluginManifest?.version || 'unknown',
          description: pluginManifest?.description || catalogEntry?.description || '',
          installedAt: pluginConfig.installedAt,
          installedFrom: pluginConfig.installedFrom || (isUserDir ? 'user' : 'core'),
          mountPath: pluginConfig.mountPath || pluginManifest?.defaultMountPath,
          capabilities: normalizeCapabilities(pluginManifest?.capabilities),
          navConfig: pluginConfig.navConfig || {
            navSection: pluginManifest?.nav?.section ?? null,
            navTitle: pluginManifest?.nav?.title || name.replace('void-plugin-', ''),
            navIcon: pluginManifest?.nav?.icon || 'box'
          }
        };
      } catch (err) {
        console.error(`Failed to load plugin ${name}:`, err.message);
        return null;
      }
    })
    .filter(Boolean);
};

/**
 * List all installed plugins with their status
 * @returns {Array} Array of installed plugin objects
 */
const listInstalledPlugins = () => {
  const config = loadConfig();
  const manifest = loadManifest();

  // Scan both core and user plugin directories
  const corePlugins = scanPluginsDir(CORE_PLUGINS_DIR, config, manifest, false);
  const userPlugins = scanPluginsDir(USER_PLUGINS_DIR, config, manifest, true);

  // Merge, with core plugins taking precedence if somehow duplicated
  const seen = new Set(corePlugins.map(p => p.name));
  const filteredUserPlugins = userPlugins.filter(p => !seen.has(p.name));

  return [...corePlugins, ...filteredUserPlugins];
};

/**
 * List available plugins from manifest that are not installed
 * @returns {Array} Array of available plugin objects
 */
const listAvailablePlugins = () => {
  const manifest = loadManifest();
  const installedNames = new Set(listInstalledPlugins().map(p => p.name));

  return Object.entries(manifest.plugins || {})
    .filter(([name]) => !installedNames.has(name))
    .map(([name, info]) => ({
      name,
      installed: false,
      description: info.description || '',
      repository: info.repository,
      branch: info.branch || 'main',
      category: info.category || 'plugins',
      icon: info.icon || 'box',
      author: info.author || 'unknown'
    }));
};

module.exports = { listInstalledPlugins, listAvailablePlugins };
