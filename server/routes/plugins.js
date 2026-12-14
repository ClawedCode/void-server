/**
 * Plugin management API (/api/plugins). Reads are owner-gated by middleware/owner-gate.js; changes
 * also name requireOwner and are audited.
 *
 * GET    /api/plugins                    installed (with runtime status), available and loaded plugins
 * GET    /api/plugins/manifest           the plugin catalog
 * GET    /api/plugins/connections        chat context providers and the plugin bus (declarations, links, counters)
 * PUT    /api/plugins/connections/context { enabled?, budgetTokens?, timeoutMs?, plugins?: { <name>: bool } }
 * PUT    /api/plugins/connections/federation { plugins: { <name>: bool } }  which plugins may message peers
 * POST   /api/plugins/install            { plugin } from the catalog or { gitUrl, branch?, name? }
 * DELETE /api/plugins/:name              uninstall a user plugin
 * PUT    /api/plugins/:name/enable       { enabled } (takes effect on restart; no client rebuild)
 * PUT    /api/plugins/:name/config       { mountPath?, navSection?, navTitle?, navIcon? }
 * GET    /api/plugins/updates            update check for every plugin
 * GET    /api/plugins/:name/check-update update check for one plugin
 * POST   /api/plugins/:name/update       update a user plugin
 *
 * deps: pluginManager (server/services/plugin-manager/; null in bootstrap mode, where only an empty list is served),
 * versionService, scheduler, getPlugins (loaded plugins; tests), bus, chatContext and federationMessages (the shared plugin bus,
 * chat context registry and plugin federation message registry; tests).
 */
const express = require('express');
const { requireOwner } = require('../middleware/require-owner');
const { unloadPlugin, getLoadedPlugins, toPublicPlugin, publicPlugins } = require('../plugin-loader');
const audit = require('../services/audit-log');
const { coreNotice } = require('../services/core-notices');
const { broadcastToOwner } = require('../utils/broadcast');
const { RESERVED_MOUNT_SEGMENTS, mountPathError } = require('../lib/plugin-config');
const { getPluginBus } = require('../services/plugin-api/plugin-bus');
const { getChatContextRegistry } = require('../services/plugin-api/plugin-chat-context');
const contextSettings = require('../services/plugin-context-settings');
const federationSettings = require('../services/plugin-federation-settings');
const { getFederationMessages } = require('../services/plugin-api/plugin-federation');

// The Connections view: every chat context provider with the owner's switch and its last run, the bus, and
// the plugins that message federation peers with the owner's switch
const connectionsView = (bus, chatContext, federationMessages) => {
  const settings = contextSettings.getPluginContextSettings();
  return {
    context: {
      settings,
      providers: chatContext.providers().map(({ provide, ...p }) => ({
        ...p,
        allowed: contextSettings.isPluginAllowed(settings, p),
        lastRun: chatContext.lastRun(p.plugin, p.id)
      }))
    },
    bus: bus.snapshot(),
    federation: { plugins: federationMessages.list() }
  };
};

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

const createPluginRoutes = ({ pluginManager, versionService, scheduler, getPlugins = getLoadedPlugins, bus = getPluginBus(), chatContext = getChatContextRegistry(), federationMessages = getFederationMessages() }) => {
  const router = express.Router();

  router.get('/connections', (req, res) => {
    res.json({ success: true, ...connectionsView(bus, chatContext, federationMessages) });
  });

  // Plugin chat context switches and limits; applies from the next chat turn
  router.put('/connections/context', requireOwner, (req, res) => {
    const patch = req.body || {};
    const result = contextSettings.updatePluginContextSettings(patch);
    if (!result.success) return res.status(400).json(result);
    audit.record(req, 'plugins.context.update', null, {
      keys: Object.keys(patch).filter(k => k !== 'plugins'),
      ...(patch.plugins && { plugins: patch.plugins })
    });
    res.json({ success: true, ...connectionsView(bus, chatContext, federationMessages) });
  });

  // Which plugins may message federation peers in this server's name; applies to their next send or message
  router.put('/connections/federation', requireOwner, (req, res) => {
    const result = federationSettings.updatePluginFederationSettings(req.body || {});
    if (!result.success) return res.status(400).json(result);
    audit.record(req, 'plugins.federation.update', null, { plugins: req.body.plugins });
    res.json({ success: true, ...connectionsView(bus, chatContext, federationMessages) });
  });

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
