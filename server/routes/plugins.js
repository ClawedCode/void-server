/**
 * Plugin management API (/api/plugins). Reads are owner-gated by middleware/owner-gate.js; changes
 * also name requireOwner and are audited.
 *
 * GET    /api/plugins                    installed (with runtime status), available and loaded plugins
 * GET    /api/plugins/manifest           the plugin catalog
 * POST   /api/plugins/install            { plugin } from the catalog or { gitUrl, branch?, name? }
 * DELETE /api/plugins/:name              uninstall a user plugin
 * PUT    /api/plugins/:name/enable       { enabled } (takes effect on restart; no client rebuild)
 * PUT    /api/plugins/:name/config       { mountPath?, navSection?, navTitle?, navIcon? }
 * GET    /api/plugins/updates            update check for every plugin
 * GET    /api/plugins/:name/check-update update check for one plugin
 * POST   /api/plugins/:name/update       update a user plugin
 *
 * deps: pluginManager (server/services/plugin-manager/; null in bootstrap mode, where only an empty list is served),
 * versionService, scheduler, getPlugins (loaded plugins; tests).
 */
const express = require('express');
const { requireOwner } = require('../middleware/require-owner');
const { unloadPlugin, getLoadedPlugins, toPublicPlugin, publicPlugins } = require('../plugin-loader');
const audit = require('../services/audit-log');
const { coreNotice } = require('../services/core-notices');
const { broadcastToOwner } = require('../utils/broadcast');

// Rebuilds the client bundle in the background and tells owner sockets how it went
// (plugin:rebuild:complete / plugin:rebuild:failed carry `payload`).
const rebuildClientInBackground = (versionService, payload, readyMessage) =>
  versionService.rebuildClient()
    .then(() => {
      console.log(`✅ Client rebuild complete - ${readyMessage}`);
      broadcastToOwner('plugin:rebuild:complete', payload);
    })
    .catch(err => {
      console.error('❌ Client rebuild failed:', err.message);
      broadcastToOwner('plugin:rebuild:failed', { ...payload, error: err.message });
    });

// A mount path is one URL segment: the plugin's pages live at /<segment>, its API at /api/<segment>
// and its static assets at /<segment>/assets (server/plugin-loader.js, client/src/App.jsx).
const MOUNT_PATH = /^\/[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

// Segments void-server itself answers at, compared lower-cased (Express and React Router match paths
// case-insensitively). tests/unit/plugin-routes.test.js keeps this in step with server/index.js,
// client/src/App.jsx and client/public.
const RESERVED_MOUNT_SEGMENTS = new Set([
  // Server paths, the built client's /assets, the Vite dev server's /src and /node_modules, client/public
  'api', 'health', 'wallet', 'assets', 'src', 'node_modules', 'icons', 'tokens',
  // Client pages
  'logs', 'plugins', 'settings', 'chat', 'prompts', 'memories', 'browsers', 'ipfs', 'federation',
  'audio', 'images', 'renders', 'walkthroughs',
  // Core API prefixes (/api/<segment>)
  'ai', 'audit', 'backup', 'client-errors', 'dashboard', 'features', 'imagegen', 'incidents', 'jobs', 'mcp',
  'media', 'notifications', 'owner', 'pm2', 'policy', 'queues', 'secrets', 'server', 'system', 'version'
]);

// Why a requested mount path is refused, or null when it is usable
const mountPathError = (mountPath) => {
  if (typeof mountPath !== 'string' || !MOUNT_PATH.test(mountPath)) {
    return 'mountPath must be "/" followed by one segment of letters, digits, "-" or "_" (at most 64 characters)';
  }
  if (RESERVED_MOUNT_SEGMENTS.has(mountPath.slice(1).toLowerCase())) {
    return `mountPath ${mountPath} is used by void-server itself`;
  }
  return null;
};

const createPluginRoutes = ({ pluginManager, versionService, scheduler, getPlugins = getLoadedPlugins }) => {
  const router = express.Router();

  // In Docker the bundle is rebuilt in the background so a new plugin's pages appear without a manual
  // rebuild; the response says so with `rebuilding: true`. Only installs need it: the bundle holds
  // every plugin on disk with a client entry, enabled or not (client/vite-plugin-discover-plugins.js).
  const rebuildClientIfDocker = (result) => {
    if (!versionService.isDocker()) return;
    console.log('🐳 Docker detected - auto-rebuilding client bundle...');
    result.rebuilding = true;
    rebuildClientInBackground(versionService, { plugin: result.plugin }, 'plugin ready to use');
  };

  // Refuses a mount path another installed or loaded plugin already has (case-insensitive)
  const mountPathTakenError = (name, mountPath) => {
    const wanted = mountPath.toLowerCase();
    const owner = [...pluginManager.listInstalledPlugins(), ...getPlugins()]
      .find(p => p.name !== name && typeof p.mountPath === 'string' && p.mountPath.toLowerCase() === wanted);
    return owner ? `mountPath ${mountPath} is already used by ${owner.name}` : null;
  };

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
    const available = pluginManager.listAvailablePlugins(installed);

    const loaded = getPlugins();

    const installedWithStatus = installed.map(plugin => ({
      ...plugin,
      loaded: loaded.some(p => p.name === plugin.name),
      status: loaded.find(p => p.name === plugin.name)?.status || 'stopped'
    }));

    res.json({
      installed: installedWithStatus,
      available,
      // A plugin disabled since boot keeps its routes until the restart but serves no dashboard widgets
      loadedPlugins: publicPlugins(loaded, {
        isEnabled: name => installedWithStatus.find(p => p.name === name)?.enabled !== false
      })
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

    rebuildClientIfDocker(result);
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

    // No client rebuild: the bundle does not depend on enabled state, and the change applies on restart
    res.json(result);
  });

  router.put('/:name/config', requireOwner, (req, res) => {
    const { name } = req.params;
    const { mountPath, navSection, navTitle, navIcon } = req.body;

    const plugin = getPlugins().find(p => p.name === name);
    if (!plugin) {
      return res.status(404).json({ error: 'Plugin not found' });
    }

    // A changed mount path must be one free segment; an unchanged one is kept as it is
    if (mountPath && mountPath !== plugin.mountPath) {
      const error = mountPathError(mountPath) || mountPathTakenError(name, mountPath);
      if (error) return res.status(400).json({ error });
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

module.exports = { createPluginRoutes, rebuildClientInBackground, RESERVED_MOUNT_SEGMENTS };
