/**
 * Plugin management: installing, removing, enabling/disabling, configuring and updating plugins.
 * Core plugins live under plugins/ and update with void-server; user plugins live in data/plugins/.
 *
 *   config.js   paths, config/plugins.json, the catalog, location detection, name validation, enable/disable
 *   catalog.js  installed and available plugin listings
 *   releases.js GitHub release lookups, release zip URLs, downloads, version comparison
 *   install.js  installs (release zip, zip URL, git), the hidden-content scan, uninstall
 *   updates.js  update checks and in-place updates
 */

const config = require('./config');
const catalog = require('./catalog');
const releases = require('./releases');
const install = require('./install');
const updates = require('./updates');

module.exports = {
  checkPluginContent: install.checkPluginContent,
  swapPluginDir: install.swapPluginDir,
  // Paths
  PROJECT_ROOT: config.PROJECT_ROOT,
  CONFIG_DIR: config.CONFIG_DIR,
  PLUGINS_DIR: config.PLUGINS_DIR,
  CORE_PLUGINS_DIR: config.CORE_PLUGINS_DIR,
  USER_PLUGINS_DIR: config.USER_PLUGINS_DIR,
  PLUGINS_CONFIG_PATH: config.PLUGINS_CONFIG_PATH,
  PLUGINS_MANIFEST_PATH: config.PLUGINS_MANIFEST_PATH,

  // Config
  loadConfig: config.loadConfig,
  saveConfig: config.saveConfig,
  loadManifest: config.loadManifest,
  loadPluginManifest: config.loadPluginManifest,

  // Detection
  isSymlink: config.isSymlink,
  isSubmodule: config.isSubmodule,
  getPluginPath: config.getPluginPath,
  isUserPlugin: config.isUserPlugin,
  isCorePlugin: config.isCorePlugin,
  getInstallationType: config.getInstallationType,
  isDevMode: config.isDevMode,

  // Validation
  validatePluginName: config.validatePluginName,
  validateGitUrl: config.validateGitUrl,
  extractPluginName: config.extractPluginName,

  // Listing
  listInstalledPlugins: catalog.listInstalledPlugins,
  listAvailablePlugins: catalog.listAvailablePlugins,

  // Operations
  installPlugin: install.installPlugin,
  resolveCatalogVersion: install.resolveCatalogVersion,
  uninstallPlugin: install.uninstallPlugin,
  setPluginEnabled: config.setPluginEnabled,

  // Version checking
  checkPluginUpdate: updates.checkPluginUpdate,
  checkAllPluginUpdates: updates.checkAllPluginUpdates,
  updatePlugin: updates.updatePlugin,
  compareVersions: releases.compareVersions
};
