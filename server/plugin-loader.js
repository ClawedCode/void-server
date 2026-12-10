/**
 * Plugin Loader
 *
 * Discovers plugins in the configured plugin directories (core plugins/ and
 * user-installed data/plugins/), builds each plugin's capability-scoped ctx and
 * runs its server entry. Plugins get only the services their manifest declares
 * in "capabilities"; everything else on ctx.services is undefined.
 */

const fs = require('fs');
const path = require('path');
const { rateLimit } = require('express-rate-limit');
const { HttpError, asyncRoute } = require('./lib/http-error');
const { isSafeId, assertSafeId, resolveInside } = require('./lib/safe-path');
const { requireOwner } = require('./middleware/require-owner');
const { broadcastToOwner } = require('./utils/broadcast');
const { createPluginAi } = require('./services/plugin-ai');

const CAPABILITIES = ['ai', 'render', 'broadcast', 'walkthrough'];
const PLUGIN_PREFIX = 'void-plugin-';

// Plugins that loaded successfully; same array instance for the process lifetime
const loadedPlugins = [];

const shortName = (pluginName) => pluginName.replace(PLUGIN_PREFIX, '');

// Declared capabilities limited to the known set (manifest order, no duplicates)
const normalizeCapabilities = (declared) =>
  Array.isArray(declared) ? [...new Set(declared.filter(c => CAPABILITIES.includes(c)))] : [];

// Load manifest.json from a plugin directory
function loadPluginManifest(pluginPath) {
  const manifestPath = path.join(pluginPath, 'manifest.json');
  if (fs.existsSync(manifestPath)) {
    return JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  }
  return null;
}

// render-service pulls in playwright; load it only when a plugin actually renders
const lazyHtmlToPng = (...args) => require('./services/render-service').htmlToPng(...args);

function buildPluginContext({ manifest, pluginName, mountPath, core }) {
  const short = shortName(pluginName);
  const capabilities = normalizeCapabilities(manifest?.capabilities);
  const has = (capability) => capabilities.includes(capability);
  const prefix = `[${short}]`;

  const dataDir = resolveInside(core.dataRoot, pluginName);
  fs.mkdirSync(dataDir, { recursive: true });

  return {
    mountPath,
    apiPath: `/api${mountPath}`,
    dataDir,
    services: {
      express: core.express,
      browserService: core.browserService,
      ffmpegService: core.ffmpegService,
      ai: has('ai') ? createPluginAi(core.aiProvider) : undefined,
      render: has('render') ? { htmlToPng: lazyHtmlToPng } : undefined,
      broadcast: has('broadcast')
        ? (event, payload) => broadcastToOwner(`${short}:${event}`, payload)
        : undefined
    },
    guards: { requireOwner },
    lib: { assertSafeId, isSafeId, resolveInside, asyncRoute, HttpError, rateLimit },
    log: {
      info: (...args) => console.log(prefix, ...args),
      warn: (...args) => console.warn(prefix, ...args),
      error: (...args) => console.error(prefix, ...args)
    }
  };
}

// Plugin directories directly under each scanned dir (symlinks to directories allowed, broken links skipped)
function findPluginPaths(dirs) {
  return dirs.filter(dir => fs.existsSync(dir)).flatMap(dir =>
    fs.readdirSync(dir, { withFileTypes: true })
      .filter(entry => entry.name.startsWith(PLUGIN_PREFIX))
      .map(entry => path.join(dir, entry.name))
      .filter(pluginPath => fs.existsSync(pluginPath) && fs.statSync(pluginPath).isDirectory())
  );
}

// Loaded-plugin entry as exposed over HTTP (no absolute filesystem paths)
const toPublicPlugin = ({ walkthroughsDir, ...plugin }) => plugin;

// Runs one plugin's server entry and returns its loaded-plugin entry, or null if it was skipped
async function loadPlugin(app, core, pluginPath) {
  const manifest = loadPluginManifest(pluginPath);
  const pluginName = manifest?.name || path.basename(pluginPath);
  const config = core.pluginConfig[pluginName] || {};

  if (config.enabled === false) {
    console.log(`⏸️ Skipping disabled plugin: ${pluginName}`);
    return null;
  }
  if (!isSafeId(pluginName)) {
    console.log(`❌ Skipping plugin with invalid name: ${JSON.stringify(pluginName)}`);
    return null;
  }

  // Fallback defaults if no manifest
  const defaultMountPath = manifest?.defaultMountPath || `/${shortName(pluginName)}`;
  const defaultNavConfig = manifest?.nav || {
    section: 'Plugins',
    title: shortName(pluginName).replace(/-/g, ' ').replace(/\b\w/g, l => l.toUpperCase()),
    icon: 'box'
  };
  const clientRoutes = manifest?.client?.routes || [];

  const declared = Array.isArray(manifest?.capabilities) ? manifest.capabilities : [];
  const unknown = declared.filter(c => !CAPABILITIES.includes(c));
  if (unknown.length) {
    console.log(`⚠️ ${pluginName} declares unknown capabilities (ignored): ${unknown.join(', ')}`);
  }
  const capabilities = normalizeCapabilities(declared);

  // Load the plugin module (wrapped to prevent one bad plugin from crashing the server)
  let plugin;
  try {
    plugin = require(pluginPath);
  } catch (err) {
    console.log(`❌ Failed to load ${pluginName}: ${err.message}`);
    return null;
  }
  if (typeof plugin !== 'function') {
    console.log(`⚠️ ${pluginName} found but does not export a function`);
    return null;
  }

  const mountPath = config.mountPath || defaultMountPath;
  const navConfig = {
    navSection: config.navConfig?.navSection !== undefined ? config.navConfig.navSection : defaultNavConfig.section,
    navTitle: config.navConfig?.navTitle || defaultNavConfig.title,
    navIcon: config.navConfig?.navIcon || defaultNavConfig.icon
  };

  // Apply route overrides from instance config
  const routeOverrides = config.routeOverrides || {};
  const resolvedRoutes = clientRoutes.map(route => ({
    ...route,
    enabled: routeOverrides[route.path]?.enabled !== false
  }));

  // Sync throws and async rejections both skip the plugin; async init is awaited
  const initError = await Promise.resolve()
    .then(() => plugin(app, buildPluginContext({ manifest, pluginName, mountPath, app, core })))
    .then(() => null, err => err);
  if (initError) {
    console.log(`❌ Failed to initialize ${pluginName}: ${initError?.message || initError}`);
    return null;
  }

  // Serve static assets from plugin's assets folder if it exists
  const assetsPath = path.join(pluginPath, 'assets');
  if (fs.existsSync(assetsPath)) {
    app.use(`${mountPath}/assets`, core.express.static(assetsPath));
    console.log(`📁 Serving assets at ${mountPath}/assets`);
  }

  const walkthroughsPath = path.join(fs.realpathSync(pluginPath), 'walkthroughs');
  const walkthroughsDir = capabilities.includes('walkthrough') && fs.existsSync(walkthroughsPath)
    ? walkthroughsPath
    : undefined;

  console.log(`✅ Loaded ${pluginName} at ${mountPath} with ${resolvedRoutes.length} client routes`);

  return {
    name: pluginName,
    mountPath,
    status: 'active',
    navSection: navConfig.navSection,
    navTitle: navConfig.navTitle,
    navIcon: navConfig.navIcon,
    navItems: Array.isArray(manifest?.nav?.items) ? manifest.nav.items : [],
    capabilities,
    clientRoutes: resolvedRoutes,
    clientEntry: manifest?.client?.entry || null,
    configurable: true,
    ...(walkthroughsDir && { walkthroughsDir })
  };
}

/**
 * Load every plugin found in core.pluginDirs, one at a time.
 * core: { dataRoot, pluginDirs, pluginConfig, express, browserService, ffmpegService, aiProvider }
 * Resolves with the loaded-plugin list (also available via getLoadedPlugins()).
 */
async function loadPlugins(app, core) {
  console.log('🔌 Loading plugins...');
  loadedPlugins.length = 0;

  for (const pluginPath of findPluginPaths(core.pluginDirs)) {
    const entry = await loadPlugin(app, core, pluginPath);
    if (entry) loadedPlugins.push(entry);
  }
  return loadedPlugins;
}

const getLoadedPlugins = () => loadedPlugins;

module.exports = {
  CAPABILITIES,
  normalizeCapabilities,
  loadPluginManifest,
  buildPluginContext,
  loadPlugins,
  getLoadedPlugins,
  toPublicPlugin
};
