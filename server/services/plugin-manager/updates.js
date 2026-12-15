/**
 * Plugin manager: update checks against the latest GitHub release and updating user plugins in place. A plugin
 * installed from a signed listing (config `listing`) is left to the plugin directory: it updates only from a newer
 * listing the owner confirms, never from the latest release.
 */

const fs = require('fs');
const path = require('path');
const {
  USER_PLUGINS_DIR,
  loadConfig,
  saveConfig,
  loadManifest,
  getPluginPath,
  isCorePlugin
} = require('./config');
const { readPluginManifest } = require('../../lib/plugin-manifest');
const { listInstalledPlugins } = require('./catalog');
const { buildReleaseUrl, fetchLatestVersion } = require('./releases');
const { compareVersions } = require('../../lib/compare-versions');
const { installFromZip, swapPluginDir } = require('./install');

// Cache for plugin version checks (avoid rate limiting)
const pluginVersionCache = new Map();
const PLUGIN_CACHE_DURATION = 5 * 60 * 1000; // 5 minutes
const LISTING_UPDATES = 'Installed from a signed listing: it updates only from a newer listing you confirm on the Discover tab';

/**
 * Check a single plugin for updates
 * @param {string} pluginName - Plugin name
 * @returns {Promise<{success: boolean, hasUpdate?: boolean, currentVersion?: string, latestVersion?: string, error?: string}>}
 */
const checkPluginUpdate = async (pluginName) => {
  const pluginPath = getPluginPath(pluginName);
  if (!pluginPath) {
    return { success: false, error: 'Plugin not found' };
  }

  const { manifest: pluginManifest, error: manifestError } = readPluginManifest(pluginPath);
  if (manifestError) {
    return { success: false, error: manifestError };
  }
  if (!pluginManifest) {
    return { success: false, error: 'Plugin manifest not found' };
  }

  const currentVersion = pluginManifest.version;

  // A plugin installed from a signed listing is updated only from a newer listing the owner confirms (Discover)
  if (loadConfig()[pluginName]?.listing) {
    return { success: true, hasUpdate: false, currentVersion, fromListing: true, message: LISTING_UPDATES };
  }

  // Check cache first
  const cached = pluginVersionCache.get(pluginName);
  if (cached && (Date.now() - cached.timestamp) < PLUGIN_CACHE_DURATION) {
    const hasUpdate = compareVersions(cached.latestVersion, currentVersion) > 0;
    return {
      success: true,
      hasUpdate,
      currentVersion,
      latestVersion: cached.latestVersion,
      releaseUrl: cached.releaseUrl,
      cached: true
    };
  }

  // Get repository URL from config or manifest
  const config = loadConfig();
  const pluginConfig = config[pluginName] || {};
  let repoUrl = pluginConfig.installedFrom;

  // If no repo URL in config, try to find it in global manifest
  if (!repoUrl) {
    const globalManifest = loadManifest();
    repoUrl = globalManifest.plugins?.[pluginName]?.repository;
  }

  if (!repoUrl || (!repoUrl.includes('github.com') && !repoUrl.startsWith('git@github.com:'))) {
    return { success: false, error: 'No GitHub repository URL found for plugin' };
  }

  const latestResult = await fetchLatestVersion(repoUrl);
  if (!latestResult.success) {
    // On failure, return cached data if available (even if stale)
    if (cached) {
      const hasUpdate = compareVersions(cached.latestVersion, currentVersion) > 0;
      return {
        success: true,
        hasUpdate,
        currentVersion,
        latestVersion: cached.latestVersion,
        releaseUrl: cached.releaseUrl,
        cached: true,
        stale: true
      };
    }
    return { success: false, error: latestResult.error };
  }

  // Update cache
  pluginVersionCache.set(pluginName, {
    latestVersion: latestResult.version,
    releaseUrl: latestResult.releaseUrl,
    timestamp: Date.now()
  });

  const hasUpdate = compareVersions(latestResult.version, currentVersion) > 0;

  return {
    success: true,
    hasUpdate,
    currentVersion,
    latestVersion: latestResult.version,
    releaseUrl: latestResult.releaseUrl
  };
};

/**
 * Check all installed plugins for updates
 * @returns {Promise<Array<{name: string, hasUpdate: boolean, currentVersion: string, latestVersion?: string, error?: string}>>}
 */
const checkAllPluginUpdates = async () => {
  const plugins = listInstalledPlugins();
  const results = [];

  for (const plugin of plugins) {
    // Skip built-in plugins (they update with void-server)
    if (plugin.builtIn) continue;

    const check = await checkPluginUpdate(plugin.name);
    results.push({
      name: plugin.name,
      hasUpdate: check.hasUpdate || false,
      currentVersion: check.currentVersion || plugin.version,
      latestVersion: check.latestVersion,
      releaseUrl: check.releaseUrl,
      error: check.error
    });
  }

  return results;
};

/**
 * Update a plugin to the latest version
 * @param {string} pluginName - Plugin name to update
 * @returns {Promise<{success: boolean, plugin?: string, oldVersion?: string, newVersion?: string, requiresRestart?: boolean, message?: string, error?: string}>}
 */
const updatePlugin = async (pluginName) => {
  const pluginPath = getPluginPath(pluginName);
  if (!pluginPath) {
    return { success: false, error: 'Plugin not found' };
  }

  // Core plugins update with void-server
  if (isCorePlugin(pluginName)) {
    return { success: false, error: 'Built-in plugins update with void-server' };
  }

  const oldVersion = readPluginManifest(pluginPath).manifest?.version || 'unknown';

  // Get repository URL
  const config = loadConfig();
  const pluginConfig = config[pluginName] || {};
  // Never from the latest GitHub release: that archive has no signed hash and may ask for more capabilities
  if (pluginConfig.listing) return { success: false, fromListing: true, error: LISTING_UPDATES };
  let repoUrl = pluginConfig.installedFrom;

  if (!repoUrl) {
    const globalManifest = loadManifest();
    repoUrl = globalManifest.plugins?.[pluginName]?.repository;
  }

  if (!repoUrl) {
    return { success: false, error: 'No repository URL found for plugin' };
  }

  // Fetch latest version
  const latestResult = await fetchLatestVersion(repoUrl);
  if (!latestResult.success) {
    return { success: false, error: `Could not fetch latest version: ${latestResult.error}` };
  }

  // Build release URL
  const releaseUrl = buildReleaseUrl(repoUrl, latestResult.version);

  // Install the new version beside the live one; the live plugin is untouched unless this succeeds
  const stagingPath = path.join(USER_PLUGINS_DIR, `.staging-${pluginName}`);
  fs.rmSync(stagingPath, { recursive: true, force: true });
  console.log(`📥 Installing ${pluginName} v${latestResult.version}...`);
  const installResult = await installFromZip(releaseUrl, pluginName, stagingPath);

  if (!installResult.success) {
    fs.rmSync(stagingPath, { recursive: true, force: true });
    return { success: false, error: `Update failed: ${installResult.error}` };
  }

  console.log(`🔁 Replacing old version (keeping its data/)...`);
  swapPluginDir(stagingPath, pluginPath);

  // Update config with new version
  config[pluginName] = config[pluginName] || {};
  config[pluginName].installedVersion = latestResult.version;
  config[pluginName].installedFrom = releaseUrl;
  config[pluginName].updatedAt = new Date().toISOString();
  saveConfig(config);

  console.log(`✅ Plugin "${pluginName}" updated to v${latestResult.version}`);

  return {
    success: true,
    plugin: pluginName,
    oldVersion,
    newVersion: latestResult.version,
    requiresRestart: true,
    warnings: installResult.warnings,
    message: `Plugin "${pluginName}" updated from v${oldVersion} to v${latestResult.version}. Restart required.`
  };
};

module.exports = { checkPluginUpdate, checkAllPluginUpdates, updatePlugin };
