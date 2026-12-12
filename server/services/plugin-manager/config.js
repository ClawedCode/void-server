/**
 * Plugin manager: paths, the plugin config (data/config/plugins.json), the plugin catalog,
 * install-location detection and name validation. Uses functional programming patterns (no classes).
 */

const fs = require('fs');
const path = require('path');
const { DATA_DIR, dataPath } = require('../../utils/data-dir');
const { writeJsonAtomicSync } = require('../../lib/atomic-json');
const { legacyAppDir, pluginConfigFile, readPluginConfig, dropInvalidMountPaths } = require('../../lib/plugin-config');

// Paths
const PROJECT_ROOT = path.resolve(__dirname, '../../..');
const CORE_PLUGINS_DIR = path.join(PROJECT_ROOT, 'plugins');
const USER_PLUGINS_DIR = dataPath('plugins');
const PLUGINS_CONFIG_PATH = pluginConfigFile(DATA_DIR);
const PLUGINS_MANIFEST_PATH = path.join(CORE_PLUGINS_DIR, 'manifest.json');

// ============================================================================
// Config Management
// ============================================================================

// Each ignored mount path is reported once per process, not on every read
const warned = new Set();
const warnOnce = (message) => {
  if (warned.has(message)) return;
  warned.add(message);
  console.warn(message);
};

/**
 * Load plugin configuration from disk (before core migration 008 has run, from the legacy
 * config/plugins.json). Saved mount paths that are not valid are left out, so the plugin uses its default.
 * @returns {Object} Plugin configuration object
 */
const loadConfig = () =>
  dropInvalidMountPaths(readPluginConfig({ dataDir: DATA_DIR, appDir: legacyAppDir() }), warnOnce);

/**
 * Save plugin configuration to disk
 * @param {Object} config - Configuration to save
 */
const saveConfig = (config) => {
  writeJsonAtomicSync(PLUGINS_CONFIG_PATH, config);
};

/**
 * Load the global plugin manifest (available plugins catalog)
 * @returns {Object} Manifest with version and plugins
 */
const loadManifest = () => {
  if (!fs.existsSync(PLUGINS_MANIFEST_PATH)) {
    return { version: null, plugins: {} };
  }
  return JSON.parse(fs.readFileSync(PLUGINS_MANIFEST_PATH, 'utf8'));
};

// ============================================================================
// Installation Type Detection
// ============================================================================

/**
 * Check if a path is a symlink
 * @param {string} pluginPath - Path to check
 * @returns {boolean}
 */
const isSymlink = (pluginPath) => {
  try {
    if (!fs.existsSync(pluginPath)) return false;
    return fs.lstatSync(pluginPath).isSymbolicLink();
  } catch {
    return false;
  }
};

/**
 * Get the directory where a plugin is installed
 * @param {string} pluginName - Plugin name
 * @returns {string|null} Full path to plugin directory, or null if not found
 */
const getPluginPath = (pluginName) => {
  // Check core plugins first
  const corePath = path.join(CORE_PLUGINS_DIR, pluginName);
  if (fs.existsSync(corePath)) return corePath;

  // Check user plugins
  const userPath = path.join(USER_PLUGINS_DIR, pluginName);
  if (fs.existsSync(userPath)) return userPath;

  return null;
};

/**
 * Whether a plugin ships with void-server: anything under plugins/ is core and updates with the
 * server; only data/plugins/ holds plugins the owner can uninstall or update.
 * @param {string} pluginName - Plugin name
 * @returns {boolean}
 */
const isCorePlugin = (pluginName) => fs.existsSync(path.join(CORE_PLUGINS_DIR, pluginName));

// ============================================================================
// Validation
// ============================================================================

/**
 * Validate plugin name format
 * @param {string} name - Plugin name to validate
 * @returns {{valid: boolean, error?: string}}
 */
const validatePluginName = (name) => {
  if (!name) {
    return { valid: false, error: 'Plugin name is required' };
  }
  if (!/^void-plugin-[a-z0-9-]+$/.test(name)) {
    return { valid: false, error: 'Plugin name must match pattern: void-plugin-[a-z0-9-]+' };
  }
  if (name.includes('..') || name.includes('/')) {
    return { valid: false, error: 'Plugin name contains invalid characters' };
  }
  return { valid: true };
};

/**
 * Validate git URL format
 * @param {string} url - URL to validate
 * @returns {{valid: boolean, error?: string}}
 */
const validateGitUrl = (url) => {
  if (!url) {
    return { valid: false, error: 'Git URL is required' };
  }

  // Host and path start with a letter or digit, so neither git nor ssh can read them as an option
  const sshPattern = /^git@[a-zA-Z0-9][a-zA-Z0-9.-]*:[a-zA-Z0-9][a-zA-Z0-9._/-]*\.git$/;
  const httpsPattern = /^https:\/\/[a-zA-Z0-9][a-zA-Z0-9.-]*\/[a-zA-Z0-9._/-]+(?:\.git)?$/;

  if (sshPattern.test(url) || httpsPattern.test(url)) {
    return { valid: true };
  }

  return { valid: false, error: 'Invalid git URL format. Use SSH (git@...) or HTTPS (https://...)' };
};

/**
 * Extract plugin name from git URL
 * @param {string} url - Git URL
 * @returns {string} Plugin name
 */
const extractPluginName = (url) => {
  // Remove .git suffix and get basename
  return path.basename(url.replace(/\.git$/, ''));
};

// ============================================================================
// Plugin Enable/Disable
// ============================================================================

/**
 * Enable or disable a plugin (keeps files, just toggles loading)
 * @param {string} pluginName - Plugin name
 * @param {boolean} enabled - Whether to enable or disable
 * @returns {{success: boolean, plugin?: string, enabled?: boolean, requiresRestart?: boolean, message?: string, error?: string}}
 */
const setPluginEnabled = (pluginName, enabled) => {
  // Validate name
  const nameValidation = validatePluginName(pluginName);
  if (!nameValidation.valid) {
    return { success: false, error: nameValidation.error };
  }

  // Find plugin in either directory
  const pluginPath = getPluginPath(pluginName);

  if (!pluginPath) {
    return { success: false, error: `Plugin "${pluginName}" is not installed` };
  }

  const config = loadConfig();
  config[pluginName] = config[pluginName] || {};
  config[pluginName].enabled = enabled;
  saveConfig(config);

  return {
    success: true,
    plugin: pluginName,
    enabled,
    requiresRestart: true,
    message: `Plugin "${pluginName}" ${enabled ? 'enabled' : 'disabled'}. Restart required.`
  };
};

module.exports = {
  CORE_PLUGINS_DIR,
  USER_PLUGINS_DIR,
  loadConfig,
  saveConfig,
  loadManifest,
  getPluginPath,
  isSymlink,
  isCorePlugin,
  validatePluginName,
  validateGitUrl,
  extractPluginName,
  setPluginEnabled
};
