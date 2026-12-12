/**
 * Plugin manager: paths, config/plugins.json, the plugin catalog, install-location detection and name
 * validation. Uses functional programming patterns (no classes).
 */

const fs = require('fs');
const path = require('path');
const { dataPath } = require('../../utils/data-dir');
const { writeJsonAtomicSync } = require('../../lib/atomic-json');

// Paths
const PROJECT_ROOT = path.resolve(__dirname, '../../..');
const CONFIG_DIR = path.join(PROJECT_ROOT, 'config');
const CORE_PLUGINS_DIR = path.join(PROJECT_ROOT, 'plugins');
const USER_PLUGINS_DIR = dataPath('plugins');
const PLUGINS_DIR = CORE_PLUGINS_DIR; // Backward compatibility alias
const PLUGINS_CONFIG_PATH = path.join(CONFIG_DIR, 'plugins.json');
const PLUGINS_MANIFEST_PATH = path.join(CORE_PLUGINS_DIR, 'manifest.json');

// Ensure config directory exists
if (!fs.existsSync(CONFIG_DIR)) {
  fs.mkdirSync(CONFIG_DIR, { recursive: true });
}

// ============================================================================
// Config Management
// ============================================================================

/**
 * Load plugin configuration from disk
 * @returns {Object} Plugin configuration object
 */
const loadConfig = () => {
  if (!fs.existsSync(PLUGINS_CONFIG_PATH)) {
    return {};
  }
  return JSON.parse(fs.readFileSync(PLUGINS_CONFIG_PATH, 'utf8'));
};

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

/**
 * Load manifest.json from a specific plugin directory
 * @param {string} pluginPath - Path to plugin directory
 * @returns {Object|null} Plugin manifest or null if not found
 */
const loadPluginManifest = (pluginPath) => {
  const manifestPath = path.join(pluginPath, 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    return null;
  }
  return JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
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
 * Check if a plugin is a git submodule
 * @param {string} pluginName - Plugin name
 * @returns {boolean}
 */
const isSubmodule = (pluginName) => {
  const gitmodulesPath = path.join(PROJECT_ROOT, '.gitmodules');
  if (!fs.existsSync(gitmodulesPath)) return false;
  const gitmodules = fs.readFileSync(gitmodulesPath, 'utf8');
  return gitmodules.includes(`plugins/${pluginName}`);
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
 * Check if a plugin is a user-installed plugin (in data/plugins)
 * @param {string} pluginName - Plugin name
 * @returns {boolean}
 */
const isUserPlugin = (pluginName) => {
  const userPath = path.join(USER_PLUGINS_DIR, pluginName);
  return fs.existsSync(userPath);
};

/**
 * Whether a plugin ships with void-server: anything under plugins/ is core and updates with the
 * server; only data/plugins/ holds plugins the owner can uninstall or update.
 * @param {string} pluginName - Plugin name
 * @returns {boolean}
 */
const isCorePlugin = (pluginName) => fs.existsSync(path.join(CORE_PLUGINS_DIR, pluginName));

/**
 * Get the installation type of a plugin
 * @param {string} pluginName - Plugin name
 * @returns {'symlink'|'submodule'|'directory'|null}
 */
const getInstallationType = (pluginName) => {
  const pluginPath = getPluginPath(pluginName);
  if (!pluginPath) return null;
  if (isSymlink(pluginPath)) return 'symlink';
  if (isSubmodule(pluginName)) return 'submodule';
  return 'directory';
};

/**
 * Check if plugins directory has any symlinks (dev mode indicator)
 * @returns {boolean}
 */
const isDevMode = () => {
  try {
    if (!fs.existsSync(PLUGINS_DIR)) return false;
    const entries = fs.readdirSync(PLUGINS_DIR, { withFileTypes: true });
    return entries.some(entry => {
      if (!entry.name.startsWith('void-plugin-')) return false;
      try {
        return fs.lstatSync(path.join(PLUGINS_DIR, entry.name)).isSymbolicLink();
      } catch {
        return false;
      }
    });
  } catch {
    return false;
  }
};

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
  PROJECT_ROOT,
  CONFIG_DIR,
  PLUGINS_DIR,
  CORE_PLUGINS_DIR,
  USER_PLUGINS_DIR,
  PLUGINS_CONFIG_PATH,
  PLUGINS_MANIFEST_PATH,
  loadConfig,
  saveConfig,
  loadManifest,
  loadPluginManifest,
  isSymlink,
  isSubmodule,
  getPluginPath,
  isUserPlugin,
  isCorePlugin,
  getInstallationType,
  isDevMode,
  validatePluginName,
  validateGitUrl,
  extractPluginName,
  setPluginEnabled
};
