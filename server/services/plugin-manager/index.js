/**
 * Plugin management: installing, removing, enabling/disabling, configuring and updating plugins.
 * Core plugins live under plugins/ and update with void-server; user plugins live in data/plugins/.
 *
 *   config.js   paths, data/config/plugins.json, the catalog, location detection, name validation, enable/disable
 *   catalog.js  installed and available plugin listings
 *   releases.js GitHub release lookups, release zip URLs, downloads, version comparison
 *   install.js  installs (release zip, zip URL, git, a confirmed signed listing), the hidden-content scan, uninstall
 *   updates.js  update checks and in-place updates
 *   statements/ signed plugin listings and reviews shared through federation, and the Discover directory (ADR 0023)
 */

const config = require('./config');
const catalog = require('./catalog');
const install = require('./install');
const updates = require('./updates');

module.exports = {
  // Paths
  CORE_PLUGINS_DIR: config.CORE_PLUGINS_DIR,
  USER_PLUGINS_DIR: config.USER_PLUGINS_DIR,

  // Config
  loadConfig: config.loadConfig,
  saveConfig: config.saveConfig,
  loadManifest: config.loadManifest,
  isCorePlugin: config.isCorePlugin,
  validatePluginName: config.validatePluginName,
  setPluginEnabled: config.setPluginEnabled,

  // Listing
  listInstalledPlugins: catalog.listInstalledPlugins,
  listAvailablePlugins: catalog.listAvailablePlugins,

  // Install and uninstall
  checkPluginContent: install.checkPluginContent,
  swapPluginDir: install.swapPluginDir,
  installPlugin: install.installPlugin,
  resolveCatalogVersion: install.resolveCatalogVersion,
  uninstallPlugin: install.uninstallPlugin,

  // Updates
  checkPluginUpdate: updates.checkPluginUpdate,
  checkAllPluginUpdates: updates.checkAllPluginUpdates,
  updatePlugin: updates.updatePlugin
};
