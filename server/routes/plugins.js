/**
 * Plugin management API (/api/plugins). Reads are owner-gated by middleware/owner-gate.js; changes
 * also name requireOwner and are audited.
 *
 * GET    /api/plugins                    installed (with runtime status), available and loaded plugins
 * GET    /api/plugins/manifest           the plugin catalog
 * POST   /api/plugins/install            { plugin } from the catalog or { gitUrl, branch?, name? }
 * DELETE /api/plugins/:name              uninstall a user plugin
 * PUT    /api/plugins/:name/enable       { enabled } (takes effect on restart)
 * PUT    /api/plugins/:name/config       { mountPath?, navSection?, navTitle?, navIcon? }
 * GET    /api/plugins/updates            update check for every plugin
 * GET    /api/plugins/:name/check-update update check for one plugin
 * POST   /api/plugins/:name/update       update a user plugin
 *
 * deps: pluginManager (server/plugins.js; null in bootstrap mode, where only an empty list is served),
 * versionService, scheduler, io (socket.io server for rebuild events), getPlugins (loaded plugins; tests).
 */
const express = require('express');
const { requireOwner } = require('../middleware/require-owner');
const { unloadPlugin, getLoadedPlugins, toPublicPlugin } = require('../plugin-loader');
const audit = require('../services/audit-log');
const { coreNotice } = require('../services/core-notices');

const createPluginRoutes = ({ pluginManager, versionService, scheduler, io, getPlugins = getLoadedPlugins }) => {
  const router = express.Router();

  if (!pluginManager) {
    // Bootstrap mode: no plugin functionality
    router.get('/', (req, res) => {
      res.json({ installed: [], available: [], loadedPlugins: [], bootstrapMode: true });
    });
    return router;
  }

  // Installed and available plugins, merged with the in-memory loaded plugins for runtime status
  router.get('/', (req, res) => {
    const installed = pluginManager.listInstalledPlugins();
    const available = pluginManager.listAvailablePlugins();

    const loaded = getPlugins();

    const installedWithStatus = installed.map(plugin => ({
      ...plugin,
      loaded: loaded.some(p => p.name === plugin.name),
      status: loaded.find(p => p.name === plugin.name)?.status || 'stopped'
    }));

    res.json({
      installed: installedWithStatus,
      available,
      loadedPlugins: loaded.map(toPublicPlugin)
    });
  });

  router.get('/manifest', (req, res) => {
    const manifest = pluginManager.loadManifest();
    res.json(manifest);
  });

  router.post('/install', requireOwner, async (req, res) => {
    const { plugin, gitUrl, branch, name } = req.body;

    // Either plugin name from manifest or gitUrl required
    const source = gitUrl || plugin;
    if (!source) {
      return res.status(400).json({ error: 'Plugin name or gitUrl required' });
    }

    const result = await pluginManager.installPlugin(source, { branch, name });

    if (!result.success) {
      return res.status(400).json({ error: result.error });
    }
    audit.record(req, 'plugin.install', result.plugin || name || source, { source, branch });

    // In Docker, auto-rebuild client to include new plugin
    if (versionService.isDocker()) {
      console.log('🐳 Docker detected - auto-rebuilding client bundle...');
      result.rebuilding = true;

      // Send response first, then rebuild in background
      res.json(result);

      // Rebuild client asynchronously
      versionService.rebuildClient()
        .then(() => {
          console.log('✅ Client rebuild complete - plugin ready to use');
          // Notify connected clients via WebSocket
          io.emit('plugin:rebuild:complete', { plugin: result.plugin });
        })
        .catch(err => {
          console.error('❌ Client rebuild failed:', err.message);
          io.emit('plugin:rebuild:failed', { plugin: result.plugin, error: err.message });
        });
      return;
    }

    res.json(result);
  });

  router.delete('/:name', requireOwner, (req, res) => {
    const { name } = req.params;

    // Validate plugin name format
    const validation = pluginManager.validatePluginName(name);
    if (!validation.valid) {
      return res.status(400).json({ error: validation.error });
    }

    const result = pluginManager.uninstallPlugin(name);

    if (!result.success) {
      return res.status(404).json({ error: result.error });
    }
    audit.record(req, 'plugin.uninstall', name);
    // Its routes stay mounted until restart, but its scheduled jobs, MCP tools and worker go now
    unloadPlugin(name, { scheduler }).catch(err => console.log(`⚠️ ${name} worker stop failed: ${err.message}`));

    res.json(result);
  });

  router.put('/:name/enable', requireOwner, (req, res) => {
    const { name } = req.params;
    const { enabled } = req.body;

    if (typeof enabled !== 'boolean') {
      return res.status(400).json({ error: 'enabled (boolean) required' });
    }

    const result = pluginManager.setPluginEnabled(name, enabled);

    if (!result.success) {
      return res.status(404).json({ error: result.error });
    }
    audit.record(req, enabled ? 'plugin.enable' : 'plugin.disable', name);
    // A disabled plugin's scheduled jobs, MCP tools and worker go now; enabling it registers them again on restart
    if (!enabled) unloadPlugin(name, { scheduler }).catch(err => console.log(`⚠️ ${name} worker stop failed: ${err.message}`));

    // In Docker, auto-rebuild client to include/exclude plugin
    if (versionService.isDocker()) {
      console.log(`🐳 Docker detected - auto-rebuilding client after ${enabled ? 'enabling' : 'disabling'} plugin...`);
      result.rebuilding = true;

      // Send response first, then rebuild in background
      res.json(result);

      // Rebuild client asynchronously
      versionService.rebuildClient()
        .then(() => {
          console.log('✅ Client rebuild complete - plugin change ready');
          io.emit('plugin:rebuild:complete', { plugin: name });
        })
        .catch(err => {
          console.error('❌ Client rebuild failed:', err.message);
          io.emit('plugin:rebuild:failed', { plugin: name, error: err.message });
        });
      return;
    }

    res.json(result);
  });

  router.put('/:name/config', requireOwner, (req, res) => {
    const { name } = req.params;
    const { mountPath, navSection, navTitle, navIcon } = req.body;

    const plugin = getPlugins().find(p => p.name === name);
    if (!plugin) {
      return res.status(404).json({ error: 'Plugin not found' });
    }

    const savedConfig = pluginManager.loadConfig();

    savedConfig[name] = {
      ...(savedConfig[name] || {}),
      mountPath: mountPath || plugin.mountPath,
      navConfig: {
        navSection: navSection !== undefined ? navSection : plugin.navSection,
        navTitle: navTitle || plugin.navTitle,
        navIcon: navIcon || plugin.navIcon
      }
    };

    pluginManager.saveConfig(savedConfig);
    audit.record(req, 'config.plugin', name, { mountPath: savedConfig[name].mountPath, ...savedConfig[name].navConfig });

    // Update in-memory plugin (note: mountPath changes require restart)
    plugin.navSection = savedConfig[name].navConfig.navSection;
    plugin.navTitle = savedConfig[name].navConfig.navTitle;
    plugin.navIcon = savedConfig[name].navConfig.navIcon;

    // Notify if mountPath changed (requires restart)
    const mountPathChanged = mountPath && mountPath !== plugin.mountPath;

    res.json({
      success: true,
      plugin: toPublicPlugin(plugin),
      requiresRestart: mountPathChanged,
      message: mountPathChanged
        ? 'Configuration saved. Restart required for mount path change to take effect.'
        : 'Configuration saved.'
    });
  });

  router.get('/updates', async (req, res) => {
    const updates = await pluginManager.checkAllPluginUpdates();
    const hasUpdates = updates.some(u => u.hasUpdate);
    updates.filter(u => u.hasUpdate).forEach(u => coreNotice('plugin-update', u));
    res.json({ success: true, hasUpdates, plugins: updates });
  });

  router.get('/:name/check-update', async (req, res) => {
    const { name } = req.params;
    const result = await pluginManager.checkPluginUpdate(name);
    res.json(result);
  });

  router.post('/:name/update', requireOwner, async (req, res) => {
    const { name } = req.params;
    const result = await pluginManager.updatePlugin(name);
    audit.record(req, 'plugin.update', name, { success: result?.success === true });
    res.json(result);
  });

  return router;
};

module.exports = { createPluginRoutes };
