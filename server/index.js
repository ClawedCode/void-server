require('dotenv').config();
// Secrets never reach stdout or stored logs: console output is scrubbed from here on (server/lib/scrub.js)
const { scrubConsole, registerEnvSecrets } = require('./lib/scrub');
registerEnvSecrets();
scrubConsole(console);
const express = require('express');
require('./lib/async-routes'); // async handler rejections go to the error handler instead of stopping the server
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const http = require('http');
const { Server } = require('socket.io');
const { createProxyMiddleware } = require('http-proxy-middleware');

// Lite mode: 60-second sovereign node (federation relay + wallet/ritual signer, no Docker/Neo4j/Ollama)
// Bootstrap mode: lightweight DHT/relay node (no Neo4j, IPFS, Ollama, memories)
const { LITE_MODE, BOOTSTRAP_MODE } = require('./lib/run-mode');
if (LITE_MODE) {
  console.log('✨ Starting in LITE MODE (Relay Federation + Local Ritual Signer — no Docker/Neo4j/Ollama required)');
} else if (BOOTSTRAP_MODE) {
  console.log('🌐 Starting in BOOTSTRAP MODE (DHT routing only)');
}

// Pending core data migrations run to completion before any service module loads (and reads) its
// data. A failure does not crash-loop: the server comes up degraded (server/lib/boot-migrations.js).
const bootMigrations = require('./lib/boot-migrations').runBootMigrations();

// Plugin management module (skip in bootstrap mode)
const pluginManager = BOOTSTRAP_MODE ? null : require('./plugins');

// Federation management (always loaded - core of bootstrap mode)
const federationRoutes = require('./routes/federation');

// Wallet management (core functionality for federation auth)
const walletRoutes = require('./services/wallet/routes');
const { registerSigninTerminal } = require('./sockets/signin-terminal');

// Owner key: guards plugin management, server restart and plugin APIs (all modes)
const ownerKeyService = require('./services/owner-key-service');
const ownerPasswordService = require('./services/owner-password-service');
const { requireOwner, authenticateOwnerSocket, parseTrustProxy } = require('./middleware/require-owner');
const ownerRoutes = require('./routes/owner');
const { createPm2Routes } = require('./routes/pm2');
const { createSystemRoutes, createDefaultHealthService } = require('./routes/system');
const { ownerGate } = require('./middleware/owner-gate');
const { createDegradedGate } = require('./middleware/degraded-gate');
const pm2Service = require('./services/pm2-service');
const walkthroughRoutes = require('./routes/walkthroughs');
const { setIO } = require('./utils/broadcast');
const { createLogRelay } = require('./utils/log-relay');
const { loadPlugins, unloadPlugin, stopWorkers, getLoadedPlugins, toPublicPlugin, publicPlugins, createJsonBodyParser } = require('./plugin-loader');
const { getScheduler, stop: stopScheduler } = require('./services/scheduler');
const { createJobsRoutes } = require('./routes/jobs');
const { createMcpRoutes } = require('./routes/mcp');
const { writeJsonAtomicSync } = require('./lib/atomic-json');
const { errorHandler } = require('./middleware/error-handler');
const { requestId } = require('./middleware/request-id');
const audit = require('./services/audit-log');
const auditRoutes = require('./routes/audit');
const secretsRoutes = require('./routes/secrets');
const { createClientErrorRoutes } = require('./routes/client-errors');
const { createIncidentRoutes } = require('./routes/incidents');
const { createNotificationRoutes } = require('./routes/notifications');
const { createPolicyRoutes } = require('./routes/policy');
const { createDashboardRoutes } = require('./routes/dashboard');
const { coreNotice } = require('./services/core-notices');
const { getFeatureRegistry } = require('./services/feature-registry');
const { createFeatureRoutes } = require('./routes/features');
const { createFeatureGate } = require('./middleware/feature-gate');

// The following services are skipped in bootstrap mode
let aiProvider, aiRoutes, promptExecutor, promptsRoutes, chatRoutes;
let memoriesRoutes, neo4jLauncher, backupRoutes, browsersRoutes, browserService, ffmpegService;
let versionRoutes, versionService, ipfsRoutes, ollamaRoutes, ollamaService;
let audioRoutes;

if (!BOOTSTRAP_MODE) {
  // Provider system
  aiProvider = require('./services/ai-provider');
  aiRoutes = require('./routes/ai');

  // Prompt and Chat system
  promptExecutor = require('./services/prompt-executor');
  promptsRoutes = require('./routes/prompts');
  chatRoutes = require('./routes/chat');

  // Memory system
  memoriesRoutes = require('./routes/memories');
  neo4jLauncher = require('./services/neo4j-launcher');

  // Backup system
  backupRoutes = require('./routes/backup');

  // Browser management
  browsersRoutes = require('./routes/browsers');
  browserService = require('./services/browser-service');

  // FFmpeg service (for plugins that need video processing)
  ffmpegService = require('./services/ffmpeg-service');

  // Version management
  versionRoutes = require('./routes/version').createVersionRoutes();
  versionService = require('./services/version-service');

  // IPFS management
  ipfsRoutes = require('./routes/ipfs');

  // Ollama management
  ollamaRoutes = require('./routes/ollama');
  ollamaService = require('./services/ollama-service');

  // Audio management
  audioRoutes = require('./routes/audio');
}

const PORT = process.env.PORT || 4401;

const app = express();
// Opt-in: only behind a reverse proxy should req.ip (and loopback checks) honor X-Forwarded-For.
// Same parser as isLoopback; throws at startup on the unsafe TRUST_PROXY=true.
const trustProxy = parseTrustProxy(process.env.TRUST_PROXY);
if (trustProxy !== false) {
  app.set('trust proxy', trustProxy);
}
const server = http.createServer(app);
const ALLOWED_ORIGINS = process.env.ALLOWED_ORIGINS
  ? process.env.ALLOWED_ORIGINS.split(',').map(o => o.trim())
  : [
      `http://localhost:${PORT}`, `http://127.0.0.1:${PORT}`,
      'http://localhost:4401', 'http://localhost:4480',
      'http://127.0.0.1:4401', 'http://127.0.0.1:4480'
    ];

const io = new Server(server, {
  cors: {
    origin: ALLOWED_ORIGINS,
    methods: ["GET", "POST"]
  }
});

// Set up broadcast utility with socket.io instance
setIO(io);

// Owner key lives in data/.owner-key; the key itself is never logged (logs are streamed to sockets)
const { DATA_DIR } = require('./utils/data-dir');

// Scheduler for recurring core and plugin jobs (data/scheduler/). Services register their jobs as
// they start; jobs registered before the state has loaded are armed once it has.
const scheduler = getScheduler();
scheduler.start().catch(err => console.log(`❌ Scheduler failed to start: ${err.message}`));
ownerKeyService.loadOrCreateKey(DATA_DIR);
console.log('🔑 Owner key ready: open void-server on this machine to unlock automatically, or paste the key from data/.owner-key');
// Optional owner password (data/.owner-password.json) lets other devices sign in as the owner
ownerPasswordService.init(DATA_DIR);
console.log(`🔑 Owner password ${ownerPasswordService.isPasswordSet() ? 'set: other devices can sign in with it' : 'not set (Settings → Owner access)'}`);

// Sockets that present the owner key join the owner room; others still connect as guests
io.use(authenticateOwnerSocket);

if (!process.env.CONTENT_DIR) {
  // Point to the existing void-server content directory for development
  process.env.CONTENT_DIR = path.resolve(__dirname, '../../void-server/content');
}
const CONTENT_DIR = process.env.CONTENT_DIR;
const CONFIG_DIR = path.resolve(__dirname, '../config');
const PLUGINS_CONFIG_PATH = path.join(CONFIG_DIR, 'plugins.json');

// Read version from package.json
const packageJson = JSON.parse(fs.readFileSync(path.join(__dirname, '../package.json'), 'utf8'));
const APP_VERSION = packageJson.version;

// Ensure config directory exists
if (!fs.existsSync(CONFIG_DIR)) {
  fs.mkdirSync(CONFIG_DIR, { recursive: true });
}

// Server log lines go to owner sockets only (buffered for owners who connect later)
const logRelay = createLogRelay();
const broadcastLog = (type, message) => logRelay.push(type, message);

// Send buffered logs and app info to new clients
io.on('connection', (socket) => {
  registerSigninTerminal(socket);

  // Send app info (version, etc.) to the client
  socket.emit('app-info', {
    version: APP_VERSION,
    name: packageJson.name
  });

  // Send buffered logs if this socket authenticated as the owner
  logRelay.replay(socket);
});

// Capture console logs and broadcast (for non-PM2 mode)
const originalLog = console.log;
const originalError = console.error;

console.log = function (...args) {
  originalLog.apply(console, args);
  // Only broadcast if not in PM2 mode (PM2 mode uses tail -F on log files)
  if (!process.env.PM2_HOME) {
    broadcastLog('log', args.map(a => String(a)).join(' '));
  }
};

console.error = function (...args) {
  originalError.apply(console, args);
  if (!process.env.PM2_HOME) {
    broadcastLog('error', args.map(a => String(a)).join(' '));
  }
};

// PM2 log streaming setup (cross-platform, works on Windows)
let logStreamer = null;

const setupLogStreaming = () => {
  const logPath = path.join(__dirname, '../logs/server-out.log');

  // Check if log file exists, create it if not
  if (!fs.existsSync(logPath)) {
    const logsDir = path.dirname(logPath);
    if (!fs.existsSync(logsDir)) {
      fs.mkdirSync(logsDir, { recursive: true });
    }
    fs.writeFileSync(logPath, '');
  }

  // Cross-platform log streaming using fs.watch + file reading
  let lastSize = 0;
  let lastLines = [];

  // Initial read of last 50 lines
  const content = fs.readFileSync(logPath, 'utf8');
  lastLines = content.split('\n').slice(-50).filter(line => line.trim());
  lastSize = fs.statSync(logPath).size;

  // Broadcast initial lines
  lastLines.forEach(line => broadcastLog('info', line));

  // Watch for file changes (with Windows error handling)
  let watcher;
  try {
    watcher = fs.watch(logPath, (eventType) => {
      if (eventType !== 'change') return;

      try {
        // Check if file still exists
        if (!fs.existsSync(logPath)) return;

        const stats = fs.statSync(logPath);
        if (stats.size <= lastSize) {
          // File was truncated, reset
          lastSize = stats.size;
          return;
        }

        // Read only new content
        const fd = fs.openSync(logPath, 'r');
        const buffer = Buffer.alloc(stats.size - lastSize);
        fs.readSync(fd, buffer, 0, buffer.length, lastSize);
        fs.closeSync(fd);

        const newContent = buffer.toString('utf8');
        const lines = newContent.split('\n').filter(line => line.trim());
        lines.forEach(line => broadcastLog('info', line));

        lastSize = stats.size;
      } catch (err) {
        // Silently ignore file access errors (common on Windows)
      }
    });

    watcher.on('error', (error) => {
      // Silently ignore - log streaming is non-critical
    });
  } catch (err) {
    console.log('📋 Log streaming not available (non-critical)');
    return { close: () => {} };
  }

  return { close: () => watcher?.close() };
};

// req.id and the X-Request-Id header, named in error log lines
app.use(requestId);
app.use(cors({ origin: ALLOWED_ORIGINS }));
// 100 kB JSON bodies for core routes (a few listed exceptions); plugins may raise their own cap with manifest "bodyLimit"
app.use(createJsonBodyParser(express));

// Security headers
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('X-XSS-Protection', '0');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  next();
});

// Every /api/* and /wallet/* route needs the owner (key or password session) unless it is on the
// public list in middleware/owner-gate.js. Mounted before all routes, plugins included.
app.use(ownerGate);

// Startup migrations failed: data APIs answer 503 until they succeed and the server restarts
if (!bootMigrations.ok) {
  app.use(createDegradedGate(bootMigrations.reason));
}

// Optional features turned off in Settings › Features: their API routes answer 404 (one gate for all
// route files; services/feature-registry.js lists each feature's prefixes). Switching federation off
// or on also drops or restores the relay connection; the scheduler suspends feature jobs by itself.
const features = getFeatureRegistry();
app.use(createFeatureGate(features));
features.subscribe(({ id, enabled }) => {
  if (id === 'federation') require('./services/federation-service').setActive(enabled);
});
const featuresOff = features.list().filter(f => !f.enabled).map(f => f.id);
if (featuresOff.length) console.log(`🔌 Features turned off: ${featuresOff.join(', ')} (Settings › Features)`);

// Basic health check
app.get('/health', (req, res) => {
  res.json({ status: bootMigrations.ok ? 'ok' : 'degraded', version: APP_VERSION });
});

// Owner key API (always mounted - guards restart in every mode)
app.use('/api/owner', ownerRoutes);

// Operator audit log and encrypted named secrets (owner only, all modes; secrets never leave in a response)
app.use('/api/audit', auditRoutes);
app.use('/api/secrets', secretsRoutes);

// Browser error reports, recurring-failure incidents and the notification center (owner only, all modes)
app.use('/api/client-errors', createClientErrorRoutes());
app.use('/api/incidents', createIncidentRoutes());
app.use('/api/notifications', createNotificationRoutes());

// Output policy rules, test, stats and violations (owner only, all modes; rule changes audited)
app.use('/api/policy', createPolicyRoutes());

// Dashboard layout: widget order, sizes and hidden widgets (owner only, all modes)
app.use('/api/dashboard', createDashboardRoutes());

// Federation API (always mounted - core of bootstrap mode)
app.use('/api/federation', federationRoutes);

// Scheduled jobs API (always mounted; owner-only)
app.use('/api/jobs', createJobsRoutes({ scheduler }));

// Optional features (always mounted; owner-only, audited)
app.use('/api/features', createFeatureRoutes({ registry: features }));

// Wallet API (core functionality - not a plugin)
app.use('/wallet', walletRoutes);

// The following routes are skipped in bootstrap mode
if (!BOOTSTRAP_MODE) {
  // AI API (catalog, presets, assignments, system)
  app.use('/api/ai', aiRoutes);

  // Prompts and Chat API
  app.use('/api/prompts', promptsRoutes);
  app.use('/api/chat', chatRoutes);

  // Memories API
  // POST /api/memories/neo4j/start - One-click start of Neo4j (runs docker/neo4j on the host)
  app.post('/api/memories/neo4j/start', requireOwner, async (req, res) => {
    console.log('🧠 POST /api/memories/neo4j/start');
    const result = await neo4jLauncher.startNeo4j();
    res.status(result.success ? 200 : 503).json(result);
  });
  app.use('/api/memories', memoriesRoutes);

  // MCP memory tools for coding agents. The endpoint takes the MCP key, not the owner key
  // (middleware/owner-gate.js -> middleware/mcp-auth.js); its settings routes are owner-only.
  app.use('/api/mcp', createMcpRoutes({ version: APP_VERSION, port: PORT }));

  // Backup API
  app.use('/api/backup', backupRoutes);

  // Browsers API
  app.use('/api/browsers', browsersRoutes);

  // Version API
  app.use('/api/version', versionRoutes);

  // IPFS API
  app.use('/api/ipfs', ipfsRoutes);

  // Ollama API
  app.use('/api/ollama', ollamaRoutes);

  // Audio API
  app.use('/api/audio', audioRoutes);

  // Offline audio rendering: library track code to WAV, plus code checks (owner only; jobs in the background)
  app.use('/api/audio', require('./routes/audio-render').createAudioRenderRoutes());

  // Media quality checks: GLSL static checks and video flash/quality analysis (owner only)
  app.use('/api/media/quality', require('./routes/media-quality').createMediaQualityRoutes());

  // Rendered media: GLSL, canvas and three.js code to MP4/WebM/GIF/PNG (owner only; jobs in the background)
  app.use('/api/media/renders', require('./routes/media-renders').createMediaRenderRoutes());

  // Walkthroughs API (scenarios + sessions; writes require owner key)
  app.use('/api/walkthroughs', walkthroughRoutes);

  // Image generation: settings, adapters, generation jobs and the gallery (owner only; docs/IMAGEGEN.md)
  app.use('/api/imagegen', require('./routes/imagegen').createImagegenRoutes());
}

// Plugins API
// Note: Plugin routes are defined inline below for enhanced functionality
// (Docker auto-rebuild, runtime status, etc.)

// Initialize services (skip in bootstrap mode, and in degraded mode after failed migrations)
if (!BOOTSTRAP_MODE && bootMigrations.ok) {
  // Initialize Provider system
  aiProvider.initialize();

  // Pull configured Ollama models on startup (non-blocking)
  if (process.env.OLLAMA_MODELS) {
    ollamaService.pullConfiguredModels().then(results => {
      const success = results.filter(r => r.success).length;
      console.log(`🦙 Ollama: pulled ${success}/${results.length} models`);
    }).catch(() => {});
  }

  // Initialize Prompt Executor (which initializes prompt and chat services)
  promptExecutor.initialize();

  // Register the automated-backup job from data/backup.json
  backupRoutes.start().catch(err => console.log(`❌ Backup schedule failed to start: ${err.message}`));
}

// Bootstrap mode skips all plugin functionality
if (BOOTSTRAP_MODE) {
  // Minimal API for bootstrap mode - just return empty plugins
  app.get('/api/plugins', (req, res) => {
    res.json({ installed: [], available: [], loadedPlugins: [], bootstrapMode: true });
  });
}

// Load saved plugin configurations
function loadPluginConfig() {
  if (fs.existsSync(PLUGINS_CONFIG_PATH)) {
    const config = JSON.parse(fs.readFileSync(PLUGINS_CONFIG_PATH, 'utf8'));
    return config;
  }
  return {};
}

// Save plugin configurations
function savePluginConfig(config) {
  writeJsonAtomicSync(PLUGINS_CONFIG_PATH, config);
}

// Get default nav config for a plugin
function getDefaultNavConfig(pluginName) {
  return {
    navSection: 'Plugins',  // Default section
    navTitle: pluginName.replace('void-plugin-', '').replace(/-/g, ' ').replace(/\b\w/g, l => l.toUpperCase()),
    navIcon: 'box'  // Default icon
  };
}

// Load plugins BEFORE defining the catch-all route (skip in bootstrap mode).
// Async plugin init is awaited: the client catch-all and listen() wait on this.
const pluginsLoaded = BOOTSTRAP_MODE || !bootMigrations.ok
  ? Promise.resolve()
  : loadPlugins(app, {
      dataRoot: DATA_DIR,
      appVersion: APP_VERSION,
      pluginDirs: [path.resolve(__dirname, '../plugins'), path.join(DATA_DIR, 'plugins')],
      pluginConfig: loadPluginConfig(),
      express,
      browserService,
      ffmpegService,
      aiProvider,
      scheduler
    });

// API to get plugins (enhanced to include installed and available) - skip in bootstrap mode
if (!BOOTSTRAP_MODE) {
app.get('/api/plugins', (req, res) => {
  const installed = pluginManager.listInstalledPlugins();
  const available = pluginManager.listAvailablePlugins();

  const loaded = getLoadedPlugins();

  // Merge with in-memory loaded plugins for runtime status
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

// API to get plugin manifest (catalog)
app.get('/api/plugins/manifest', (req, res) => {
  const manifest = pluginManager.loadManifest();
  res.json(manifest);
});

// API to install a plugin
app.post('/api/plugins/install', requireOwner, async (req, res) => {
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

// API to uninstall a plugin
app.delete('/api/plugins/:name', requireOwner, (req, res) => {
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

// API to enable/disable a plugin
app.put('/api/plugins/:name/enable', requireOwner, (req, res) => {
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

// API to update plugin configuration
app.put('/api/plugins/:name/config', requireOwner, (req, res) => {
  const { name } = req.params;
  const { mountPath, navSection, navTitle, navIcon } = req.body;

  const plugin = getLoadedPlugins().find(p => p.name === name);
  if (!plugin) {
    return res.status(404).json({ error: 'Plugin not found' });
  }

  // Load current config
  const savedConfig = loadPluginConfig();

  // Update config
  savedConfig[name] = {
    ...(savedConfig[name] || {}),
    mountPath: mountPath || plugin.mountPath,
    navConfig: {
      navSection: navSection !== undefined ? navSection : plugin.navSection,
      navTitle: navTitle || plugin.navTitle,
      navIcon: navIcon || plugin.navIcon
    }
  };

  // Save config
  savePluginConfig(savedConfig);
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

// API to check for plugin updates
app.get('/api/plugins/updates', async (req, res) => {
  const updates = await pluginManager.checkAllPluginUpdates();
  const hasUpdates = updates.some(u => u.hasUpdate);
  updates.filter(u => u.hasUpdate).forEach(u => coreNotice('plugin-update', u));
  res.json({ success: true, hasUpdates, plugins: updates });
});

// API to check single plugin for updates
app.get('/api/plugins/:name/check-update', async (req, res) => {
  const { name } = req.params;
  const result = await pluginManager.checkPluginUpdate(name);
  res.json(result);
});

// API to update a plugin
app.post('/api/plugins/:name/update', requireOwner, async (req, res) => {
  const { name } = req.params;
  const result = await pluginManager.updatePlugin(name);
  audit.record(req, 'plugin.update', name, { success: result?.success === true });
  res.json(result);
});
} // End of !BOOTSTRAP_MODE block for plugin routes

// API to restart the server
app.post('/api/server/restart', requireOwner, (req, res) => {
  console.log('🔄 Server restart requested via API');
  res.json({ success: true, message: 'Server restarting...' });

  // Delay restart slightly to allow response to be sent. Detached pm2 CLI (no shell) restarts
  // both apps on the same daemon that manages this process.
  setTimeout(() => pm2Service.restartApps(['void-server', 'void-client']), 500);
});

// ============================================================================
// PM2 Logs API (owner-only)
// ============================================================================

app.use('/api/pm2', createPm2Routes({ pm2: pm2Service }));

// ============================================================================
// System health API (owner-only): aggregate subsystem report + warning dismissals
// ============================================================================

app.use('/api/system', createSystemRoutes({ health: createDefaultHealthService({ bootstrap: BOOTSTRAP_MODE }) }));

// ============================================================================
// Static Files / Dev Proxy
// ============================================================================

const isDev = process.env.NODE_ENV !== 'production';
const VITE_DEV_PORT = 4480;
const clientDistPath = path.join(__dirname, '../client/dist');

// Client routes, error handler and listen() run only after every plugin finished loading,
// so plugin routes always precede the SPA catch-all.
const startHttp = () => {
  if (isDev) {
    // In development, proxy to Vite dev server for HMR
    // Note: ws: false because Vite's HMR WebSocket connects directly to Vite (port 4480)
    // and we need Socket.IO WebSocket connections to stay on Express (port 4401)
    const viteProxy = createProxyMiddleware({
      target: `http://127.0.0.1:${VITE_DEV_PORT}`,
      changeOrigin: true,
      ws: false,
      // Don't proxy API routes
      filter: (pathname) => {
        return !pathname.startsWith('/api') &&
               !pathname.startsWith('/health') &&
               !pathname.startsWith('/socket.io');
      }
    });

    app.use(viteProxy);
    console.log(`🔧 Development mode: Proxying client requests to Vite dev server at port ${VITE_DEV_PORT}`);
  } else if (fs.existsSync(clientDistPath)) {
    // In production, serve static files from client/dist
    app.use(express.static(clientDistPath));

    // Handle SPA routing - return index.html for any unknown route that isn't an API
    app.get('*', (req, res) => {
      if (req.path.startsWith('/api') || req.path.startsWith('/health')) {
        return res.status(404).json({ error: 'Not found' });
      }
      res.sendFile(path.join(clientDistPath, 'index.html'));
    });
  } else {
    console.log('⚠️ Client build not found. Please run "npm run build" in the client directory.');
    app.get('/', (req, res) => {
      res.send('Void Server Core is running. Client build not found. Please build the client.');
    });
  }

  // Global async error handler - catches unhandled errors in async route handlers (messages scrubbed)
  app.use(errorHandler);

  server.listen(PORT, '0.0.0.0', () => {
    if (LITE_MODE) {
      console.log(`✨ Void Server Lite running on port ${PORT}`);
      console.log(`🔗 Federation relay: /api/federation/relay/status`);
      console.log(`✍️ Ritual signer: POST /wallet/api/wallet/sign-ritual`);
    } else if (BOOTSTRAP_MODE) {
      console.log(`🌐 Void Bootstrap Node running on port ${PORT}`);
      console.log(`🔗 Federation endpoints: /api/federation/*`);
      console.log(`💡 Connect peers to this node for DHT discovery`);
    } else {
      console.log(`🚀 Void Server Core running on port ${PORT}`);
      console.log(`📂 Content Directory: ${CONTENT_DIR}`);
    }
    console.log(`🔌 WebSocket server ready`);
    if (!bootMigrations.ok) {
      console.warn(`⚠️ DEGRADED MODE: ${bootMigrations.reason}; data APIs answer 503 until "npm run migrations" succeeds and the server restarts`);
    }

    // Start PM2 log streaming if running under PM2
    if (process.env.PM2_HOME) {
      logStreamer = setupLogStreaming();
      console.log(`📋 PM2 log streaming initialized`);
    }

    // Check if user plugins need to be rebuilt into client bundle (production only, skip in bootstrap mode)
    if (!isDev && !BOOTSTRAP_MODE && versionService) {
      const pluginsNeedingRebuild = versionService.getPluginsNeedingRebuild();
      if (pluginsNeedingRebuild.length > 0) {
        console.log(`🔧 User plugins not in client bundle: ${pluginsNeedingRebuild.join(', ')}`);
        console.log(`🔨 Auto-rebuilding client to include user plugins...`);

        versionService.rebuildClient()
          .then(() => {
            console.log('✅ Client rebuild complete - user plugins now available');
            io.emit('plugin:rebuild:complete', { plugins: pluginsNeedingRebuild });
          })
          .catch(err => {
            console.error('❌ Client rebuild failed:', err.message);
            io.emit('plugin:rebuild:failed', { plugins: pluginsNeedingRebuild, error: err.message });
          });
      }
    }

    // Send ready signal to PM2
    if (process.send) {
      process.send('ready');
    }
  });
};

pluginsLoaded
  .catch(err => console.error(`❌ Plugin loading failed: ${err.message}`))
  .then(startHttp);

// Graceful shutdown. Running jobs get SHUTDOWN_DRAIN_MS, inside the 10 s forced-exit bound.
const SHUTDOWN_DRAIN_MS = 6000;
const gracefulShutdown = () => {
  console.log('🛑 Received shutdown signal, closing gracefully...');

  // Only touch services that were actually loaded; requiring one here would start it.
  const loadedModule = (name) => require.cache[require.resolve(name)]?.exports;

  // Close shared html-to-png renderer and the media and audio renderers' browsers
  loadedModule('./services/render-service')?.close().catch(() => {});
  loadedModule('./services/media-render-service')?.close().catch(() => {});
  loadedModule('./services/audio-render-service')?.close().catch(() => {});

  // Scheduled jobs: start nothing new and give running jobs a bounded drain (exit waits for it)
  const jobsDrained = stopScheduler({ timeoutMs: SHUTDOWN_DRAIN_MS })
    .catch(error => console.log(`⚠️ Scheduler drain failed: ${error.message}`));

  // Plugin workers (bot connections and the like): each stop is bounded by its supervisor (exit waits for it)
  const workersStopped = stopWorkers()
    .catch(error => console.log(`⚠️ Plugin worker stop failed: ${error.message}`));

  // Remove the services' jobs and one-shot timers: backup schedule, federation bootstrap/relay,
  // peer health checks, DHT refresh
  backupRoutes?.stop();
  ['./services/federation-service', './services/peer-service', './services/dht-service']
    .forEach(name => loadedModule(name)?.stop());

  // Close the Neo4j driver once running jobs (a backup, say) are done with it; exit waits for it
  // (bounded by the forced-shutdown timer below)
  const neo4jClosed = jobsDrained
    .then(() => loadedModule('./services/neo4j-service')?.closeNeo4j())
    .catch(error => console.log(`⚠️ Neo4j driver close failed: ${error.message}`));

  // Close log streamer
  if (logStreamer) {
    logStreamer.close();
    console.log('📋 Log streaming stopped');
  }

  server.close(() => {
    console.log('✅ HTTP server closed');

    // Close WebSocket connections
    io.close(() => {
      console.log('✅ WebSocket server closed');
      Promise.all([neo4jClosed, workersStopped]).then(() => process.exit(0));
    });
  });

  // Force close after 10 seconds (ecosystem.config.js kill_timeout must stay above this)
  setTimeout(() => {
    console.error('❌ Forced shutdown after 10 seconds');
    process.exit(1);
  }, 10000);
};

process.on('SIGINT', gracefulShutdown);
process.on('SIGTERM', gracefulShutdown);
