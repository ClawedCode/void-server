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
const { HttpError } = require('./lib/http-error');
const { isSafeId, assertSafeId, resolveInside } = require('./lib/safe-path');
const { readJson, writeJsonAtomic, writeFileAtomic, updateJson, withLock } = require('./lib/atomic-json');
const { runMigrations } = require('./lib/migrations');
const { wrapUntrusted, detectInjection } = require('./lib/input-sanitizer');
const { scrub, secretKinds } = require('./lib/scrub');
const { cleanPluginText } = require('./services/plugin-context');
const { parseJsonFromModel } = require('./lib/fenced-json');
const { loadPluginManifest, resolveServerEntry, minServerVersionError } = require('./lib/plugin-manifest');
const agentSafety = require('./lib/agent-safety');
const { parseLimit, parsePage, pageResult } = require('./lib/pagination');

// ctx.lib.asyncRoute, kept for existing plugins. Core routes need no wrapper (lib/async-routes.js forwards a rejected
// handler to the error handler), but a plugin may build its router from its own copy of express, which is not patched.
const asyncRoute = (fn) => (req, res, next) => Promise.resolve().then(() => fn(req, res, next)).catch(next);
const { requireOwner } = require('./middleware/require-owner');
const { createErrorHandler } = require('./middleware/error-handler');
const { broadcastToOwner } = require('./utils/broadcast');
const { createPluginAi } = require('./services/plugin-api/plugin-ai');
const { createPluginSchedule } = require('./services/plugin-api/plugin-schedule');
const { createPluginMemory } = require('./services/plugin-api/plugin-memory');
const { createPluginDatasets } = require('./services/plugin-api/plugin-datasets');
const { createPluginNotify } = require('./services/plugin-api/plugin-notify');
const { createPluginImagegen } = require('./services/plugin-api/plugin-imagegen');
const { createPluginMedia } = require('./services/plugin-api/plugin-media');
const { createPluginIpfs } = require('./services/plugin-api/plugin-ipfs');
const { createPluginAudio } = require('./services/plugin-api/plugin-audio');
const { createPluginQueue } = require('./services/plugin-api/plugin-queue');
const { createPluginCheckout } = require('./services/plugin-api/plugin-checkout');
const { createWorkerSupervisor } = require('./services/plugin-api/plugin-worker');
const { getPluginBus } = require('./services/plugin-api/plugin-bus');
const { getChatContextRegistry } = require('./services/plugin-api/plugin-chat-context');
const { createPluginWeb } = require('./services/plugin-api/plugin-web');
const { createPluginMemoryScope } = require('./services/plugin-api/plugin-memory-scope');
const { getFederationMessages } = require('./services/plugin-api/plugin-federation');
const { normalizeBusManifest, shortName } = require('./lib/plugin-bus-manifest');
const { defaultRegistry: defaultToolRegistry } = require('./services/mcp/tool-registry');
const { getIncidents } = require('./services/incident-service');
const { SIZES: WIDGET_SIZES } = require('./services/dashboard-layout');
const { createJsonBodyParser: createCoreJsonBodyParser } = require('./middleware/body-parser');
const { openPluginRoutes, closePluginRoutes, closeAllPluginRoutes } = require('./middleware/owner-gate');

// Core plugins shipped in this repository. Only these may open the public routes listed for them in
// middleware/owner-gate.js (PLUGIN_PUBLIC_ROUTES); a symlink into this directory counts, a copy elsewhere does not.
const IN_TREE_DIR = path.resolve(__dirname, '../plugins');
const isInTree = (pluginPath) => path.dirname(fs.realpathSync(pluginPath)) === IN_TREE_DIR;

const CAPABILITIES = ['ai', 'render', 'broadcast', 'walkthrough', 'secrets', 'schedule', 'tools', 'memory', 'notify', 'worker', 'imagegen', 'datasets', 'media', 'ipfs', 'queue', 'audio', 'checkout', 'chatContext', 'bus', 'federation', 'web', 'memoryScope'];
const PLUGIN_PREFIX = 'void-plugin-';

// Manifest "bodyLimit" (e.g. "4mb"): JSON body cap for requests under the plugin's apiPath
const BODY_LIMIT_PATTERN = /^(\d{1,5})(kb|mb)$/;
const MAX_BODY_LIMIT_BYTES = 16 * 1024 * 1024;

// Plugins that loaded successfully; same array instance for the process lifetime
const loadedPlugins = [];
// Plugins that were found but failed to load: { name, reason } (shown by GET /api/system/health)
const loadFailures = [];

// Records a failure; the reason never carries the absolute plugin directory.
const recordFailure = (pluginPath, name, reason) => {
  const parent = path.dirname(pluginPath) + path.sep;
  loadFailures.push({ name, reason: String(reason).split(parent).join('') });
};


// Declared capabilities limited to the known set (manifest order, no duplicates)
const normalizeCapabilities = (declared) =>
  Array.isArray(declared) ? [...new Set(declared.filter(c => CAPABILITIES.includes(c)))] : [];

// Normalized manifest bodyLimit ("512kb", "4mb", at most 16 MB), or null when absent or invalid
const normalizeBodyLimit = (value) => {
  const match = typeof value === 'string' ? BODY_LIMIT_PATTERN.exec(value.trim().toLowerCase()) : null;
  if (!match) return null;
  const bytes = Number(match[1]) * (match[2] === 'mb' ? 1024 * 1024 : 1024);
  return bytes > 0 && bytes <= MAX_BODY_LIMIT_BYTES ? `${Number(match[1])}${match[2]}` : null;
};

// Manifest "actions": command palette entries. Each is { id, label, keywords?, path?, event? } with a
// path (relative to the mount path; the palette navigates there) and/or an event name (the palette
// dispatches a "void:plugin-action" DOM event carrying it). Malformed entries are dropped.
const MAX_ACTIONS = 20;
const MAX_KEYWORDS = 10;
const ACTION_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const ACTION_EVENT = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,63}$/;
const isActionPath = (p) => typeof p === 'string' && p.length <= 200 && (p === '' || p.startsWith('/')) &&
  !p.includes('//') && !p.split(/[/?#]/).includes('..');

const checkAction = (raw, seen) => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'not an object';
  const { id, label, keywords = [], path: actionPath, event } = raw;
  if (typeof id !== 'string' || !ACTION_ID.test(id)) return `invalid id ${JSON.stringify(id)}`;
  if (seen.has(id)) return `duplicate id ${id}`;
  if (typeof label !== 'string' || !label.trim() || label.length > 80) return `${id}: label must be 1-80 characters`;
  if (!Array.isArray(keywords) || !keywords.every(k => typeof k === 'string' && k.length <= 40)) return `${id}: keywords must be short strings`;
  if (actionPath === undefined && event === undefined) return `${id}: needs a path or an event`;
  if (actionPath !== undefined && !isActionPath(actionPath)) return `${id}: path must be relative to the mount path`;
  if (event !== undefined && !(typeof event === 'string' && ACTION_EVENT.test(event))) return `${id}: invalid event name`;
  return null;
};

function normalizeActions(declared) {
  const actions = [];
  const rejected = [];
  const seen = new Set();
  for (const raw of Array.isArray(declared) ? declared : []) {
    const problem = checkAction(raw, seen);
    if (problem) { rejected.push(problem); continue; }
    if (actions.length === MAX_ACTIONS) { rejected.push(`${raw.id}: more than ${MAX_ACTIONS} actions`); continue; }
    seen.add(raw.id);
    actions.push({
      id: raw.id,
      label: raw.label.trim(),
      keywords: (raw.keywords || []).slice(0, MAX_KEYWORDS),
      ...(raw.path !== undefined && { path: raw.path }),
      ...(raw.event !== undefined && { event: raw.event })
    });
  }
  return { actions, rejected };
}

// Manifest "widgets": dashboard widgets. Each is { id, title, component, defaultSize, description? }; component
// names an entry of the client entry's componentMap (or a direct export), found the way plugin pages are, so it
// is a component name, never a file path. Malformed entries are dropped; the plugin still loads.
const MAX_WIDGETS = 10;
const WIDGET_FIELDS = new Set(['id', 'title', 'component', 'defaultSize', 'description']);
const WIDGET_COMPONENT = /^[A-Z][A-Za-z0-9_]{0,63}$/;

const checkWidget = (raw, seen) => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'not an object';
  const { id, title, component, defaultSize, description } = raw;
  if (typeof id !== 'string' || !ACTION_ID.test(id)) return `invalid id ${JSON.stringify(id)}`;
  if (seen.has(id)) return `duplicate id ${id}`;
  const unknown = Object.keys(raw).filter(k => !WIDGET_FIELDS.has(k));
  if (unknown.length) return `${id}: unknown fields ${unknown.join(', ')}`;
  if (typeof title !== 'string' || !title.trim() || title.length > 80) return `${id}: title must be 1-80 characters`;
  if (typeof component !== 'string' || !WIDGET_COMPONENT.test(component)) return `${id}: component must be a component name such as "SummaryWidget"`;
  if (!WIDGET_SIZES.includes(defaultSize)) return `${id}: defaultSize must be one of ${WIDGET_SIZES.join(', ')}`;
  if (description !== undefined && !(typeof description === 'string' && description.length <= 200)) return `${id}: description must be at most 200 characters`;
  return null;
};

function normalizeWidgets(declared) {
  if (declared === undefined) return { widgets: [], rejected: [] };
  if (!Array.isArray(declared)) return { widgets: [], rejected: ['widgets must be an array'] };
  const widgets = [];
  const rejected = [];
  const seen = new Set();
  for (const raw of declared) {
    const problem = checkWidget(raw, seen);
    if (problem) { rejected.push(problem); continue; }
    if (widgets.length === MAX_WIDGETS) { rejected.push(`${raw.id}: more than ${MAX_WIDGETS} widgets`); continue; }
    seen.add(raw.id);
    widgets.push({
      id: raw.id,
      title: raw.title.trim(),
      component: raw.component,
      defaultSize: raw.defaultSize,
      ...(raw.description !== undefined && { description: raw.description })
    });
  }
  return { widgets, rejected };
}

// Widgets resolve their component from the client entry, so a plugin without one serves none
function pluginWidgets(pluginName, manifest) {
  if (manifest?.widgets === undefined) return [];
  if (!manifest.client?.entry) {
    console.log(`⚠️ ${pluginName} declares widgets but no client entry (ignored)`);
    return [];
  }
  const { widgets, rejected } = normalizeWidgets(manifest.widgets);
  if (rejected.length) {
    console.log(`⚠️ ${pluginName} declares invalid widgets (ignored): ${rejected.join('; ')}`);
  }
  return widgets;
}

// render-service pulls in playwright; load it only when a plugin actually renders
const lazyHtmlToPng = (...args) => require('./services/render-service').htmlToPng(...args);

// Named secrets scoped to "<plugin>/<name>"; core.secrets overrides the store (tests)
const pluginSecrets = (core, pluginName) =>
  require('./services/secrets-service').createPluginSecrets(core.secrets || require('./services/secrets-service'), pluginName);

// The scheduler plugins register jobs with: core.scheduler, else the shared server scheduler
const schedulerFor = (core) => core.scheduler || require('./services/scheduler').getScheduler();

// Removes every scheduled job a plugin registered (on failed init, disable, uninstall or reload).
// Returns how many jobs were removed.
const unloadPluginJobs = (pluginName, core = {}) => schedulerFor(core).unregisterOwner(pluginName);

// MCP tools registered by plugins; core.toolRegistry overrides the shared registry (tests)
const toolRegistryOf = (core = {}) => core.toolRegistry || defaultToolRegistry;

// The plugin bus and the chat context providers; core.bus / core.chatContext override the shared ones (tests)
const busOf = (core = {}) => core.bus || getPluginBus();
const chatContextOf = (core = {}) => core.chatContext || getChatContextRegistry();
// Plugin messages to and from federation peers; core.federationMessages overrides the shared registry (tests)
const federationMessagesOf = (core = {}) => core.federationMessages || getFederationMessages();

// Everything a plugin offers other parts of the server through capabilities goes when it unloads
const dropConnections = (pluginName, core) => {
  busOf(core).unregister(pluginName);
  chatContextOf(core).unregisterPlugin(pluginName);
  federationMessagesOf(core).unregisterPlugin(pluginName);
};

// Puts a plugin that declares the bus capability on the bus with its manifest's "bus" section (normalized), so
// it can register handlers and listeners while its entry runs, and returns its endpoint
function connectBus(core, pluginName, manifest) {
  const { bus, rejected } = normalizeBusManifest(pluginName, manifest?.bus);
  if (rejected.length) console.log(`⚠️ ${pluginName} declares invalid bus entries (ignored): ${rejected.join('; ')}`);
  busOf(core).register(pluginName, bus);
  return busOf(core).forPlugin(pluginName);
}

// ---- workers (the "worker" capability) ----
// A plugin registers { start, stop } from its server entry; the loader runs it under a supervisor once the
// plugin has loaded, while the plugin-workers feature is on, and stops it on unload, reload and shutdown.
const WORKER_FEATURE = 'plugin-workers';
const workerDefs = new Map(); // plugin name -> { start, stop } registered during init
const workers = new Map(); // plugin name -> { supervisor, core, saved } (saved: the latest status write)
let unsubscribeFeatures = null;

const STOPPED_STATUS = { state: 'stopped', lastErrorCode: null, lastErrorAt: null, restarts: 0, startedAt: null, nextRestartAt: null, gaveUp: false };
const workerStatus = (pluginName) => workers.get(pluginName)?.supervisor.status() || { ...STOPPED_STATUS };
const featuresOf = (core) => core.features || require('./services/feature-registry').getFeatureRegistry();

const createPluginWorker = (pluginName) => ({
  register: ({ start, stop } = {}) => {
    if (typeof start !== 'function' || typeof stop !== 'function') throw new HttpError(400, 'worker.register needs start and stop functions');
    workerDefs.set(pluginName, { start, stop });
  },
  status: () => workerStatus(pluginName)
});

// data/plugin-workers/status.json: last known status per worker, for `npm run doctor` (which only reads files)
const saveWorkerStatus = (core, pluginName, status) => {
  const file = resolveInside(core.dataRoot, 'plugin-workers', 'status.json');
  return updateJson(file, { version: 1, workers: {} }, (current) => ({
    version: 1,
    workers: { ...(current?.workers || {}), [pluginName]: { ...status, updatedAt: new Date().toISOString() } }
  })).catch(err => console.log(`⚠️ ${pluginName}: worker status not saved: ${err.message}`));
};

const crashNotice = (pluginName, { code, restarts, gaveUp, restartInMs }) => ({
  title: `${shortName(pluginName)} worker crashed`,
  body: gaveUp
    ? `Error code ${code}. Gave up after ${restarts} restart${restarts === 1 ? '' : 's'}; disable and enable the plugin, or restart the server, to try again.`
    : `Error code ${code}. Restarting in ${Math.ceil(restartInMs / 1000)}s.`,
  priority: 'high',
  dedupKey: 'worker-crash'
});

function createWorker(core, pluginName, mountPath) {
  const notify = createPluginNotify(core.notifications, pluginName);
  const entry = { core, saved: Promise.resolve() };
  entry.supervisor = createWorkerSupervisor({
    pluginName,
    worker: workerDefs.get(pluginName),
    backoff: core.workerBackoff,
    onStatus: (status) => { entry.saved = saveWorkerStatus(core, pluginName, status); },
    onCrash: (info) => notify({ ...crashNotice(pluginName, info), link: mountPath })
  });
  workers.set(pluginName, entry);
}

// Stops a worker and waits until its final status is on disk.
const stopEntry = async (entry) => {
  await entry.supervisor.stop();
  await entry.saved;
};

// Starts or stops every worker to match the plugin-workers feature.
const syncWorkers = () => Promise.all([...workers.values()].map(({ supervisor, core }) =>
  (featuresOf(core).isEnabled(WORKER_FEATURE) ? supervisor.start() : supervisor.stop())));

const stopWorker = async (pluginName) => {
  const entry = workers.get(pluginName);
  workers.delete(pluginName);
  workerDefs.delete(pluginName);
  if (entry) await stopEntry(entry);
};

/** Stops every plugin worker (shutdown); each stop is bounded by the supervisor's timeout. */
const stopWorkers = () => Promise.all([...workers.values()].map(stopEntry));

const watchWorkerFeature = (core) => {
  unsubscribeFeatures?.();
  unsubscribeFeatures = workers.size
    ? featuresOf(core).subscribe(({ id }) => {
      if (id === WORKER_FEATURE) syncWorkers().catch(err => console.log(`⚠️ Plugin workers: ${err.message}`));
    })
    : null;
};

// Agent-safety helpers for a plugin: a trust store's file always resolves inside the plugin's data directory.
// The store's operator object (tier changes) is for the plugin's owner-only routes, never its message handling.
const pluginAgentSafety = (dataDir) => ({
  createTrustStore: (options = {}) => agentSafety.createTrustStore({ ...options, file: resolveInside(dataDir, options.file || 'trust.json') }),
  createSender: agentSafety.createSender,
  createSafetyLog: agentSafety.createSafetyLog,
  fingerprint: agentSafety.fingerprint,
  normalizeText: agentSafety.normalizeText,
  isStableId: agentSafety.isStableId,
  TIERS: agentSafety.TIERS
});

// ctx.audit(req, action, target, detail): the owner's actions in a plugin's routes, as plugin.<short>.<action>
// core.audit overrides the audit log (tests)
const auditOf = (core) => core.audit || require('./services/audit-log');
const AUDIT_ACTION = /^[a-z][a-z0-9_.-]{0,63}$/;
const pluginAudit = (core, short) => (req, action, target = null, detail = {}) => {
  if (typeof action !== 'string' || !AUDIT_ACTION.test(action)) throw new TypeError('audit action must be a short lower-case name such as "settings.update"');
  return auditOf(core).record(req, `plugin.${short}.${action}`, target, detail);
};

function buildPluginContext({ manifest, pluginName, mountPath, core, inTree = false }) {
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
      ai: has('ai') ? createPluginAi(core.aiProvider, pluginName) : undefined,
      render: has('render') ? { htmlToPng: lazyHtmlToPng } : undefined,
      broadcast: has('broadcast')
        ? (event, payload) => broadcastToOwner(`${short}:${event}`, payload)
        : undefined,
      secrets: has('secrets') ? pluginSecrets(core, pluginName) : undefined,
      schedule: has('schedule') ? createPluginSchedule(schedulerFor(core), pluginName) : undefined,
      tools: has('tools') ? toolRegistryOf(core).forPlugin(pluginName) : undefined,
      // Read-only recall; core.memory overrides the memory facade (tests)
      memory: has('memory') ? createPluginMemory({ memory: core.memory }) : undefined,
      notify: has('notify') ? createPluginNotify(core.notifications, pluginName) : undefined,
      worker: has('worker') ? createPluginWorker(pluginName) : undefined,
      // core.imagegen overrides the shared image generation service (tests)
      imagegen: has('imagegen')
        ? createPluginImagegen(core.imagegen || require('./services/imagegen/service').getImagegenService(), pluginName)
        : undefined,
      // Read-only bulk export of the owner's chats and memories; core.datasets overrides the stores (tests)
      datasets: has('datasets') ? createPluginDatasets(core.datasets) : undefined,
      // core.mediaRender / core.mediaAnalysis / core.ipfs override the shared services (tests)
      media: has('media')
        ? createPluginMedia({
          service: core.mediaRender || require('./services/media-render-service').getMediaRenderService(),
          quality: require('./lib/media-quality'),
          ffmpeg: core.ffmpegService || require('./services/ffmpeg-service'),
          analysis: () => core.mediaAnalysis || require('./services/media-analysis-service').getMediaAnalysis(),
          dataDir,
          isEnabled: (id) => featuresOf(core).isEnabled(id),
          audit: auditOf(core),
          pluginName
        })
        : undefined,
      ipfs: has('ipfs')
        ? createPluginIpfs({
          ipfs: core.ipfs || require('./services/ipfs-service'),
          isEnabled: (id) => featuresOf(core).isEnabled(id),
          audit: auditOf(core),
          dataRoot: core.dataRoot,
          pluginName
        })
        : undefined,
      // Time-slotted queues in data/queues/<plugin-name>/; core.queues overrides the store (tests)
      queue: has('queue') ? createPluginQueue(core.queues, pluginName) : undefined,
      // The audio library and WAV codec; core.audioLibrary overrides the library service (tests)
      audio: has('audio')
        ? createPluginAudio({
          library: core.audioLibrary || require('./services/audio-library-service'),
          isEnabled: (id) => featuresOf(core).isEnabled(id),
          audit: auditOf(core),
          pluginName
        })
        : undefined,
      // The install directory and the owner's CLI harness presets run in it; core.checkout overrides it (tests)
      checkout: has('checkout') ? (core.checkout || createPluginCheckout()) : undefined,
      // Context providers for chat prompts; providers of user-installed plugins wait for the owner's go-ahead
      chatContext: has('chatContext') ? chatContextOf(core).forPlugin(pluginName, { inTree }) : undefined,
      // Typed messages to and from other plugins, as both manifests declare
      bus: has('bus') ? connectBus(core, pluginName, manifest) : undefined,
      // Sealed messages to and from this server's federation peers, under the plugin's short name; a
      // user-installed plugin's wait for the owner's go-ahead
      federation: has('federation') ? federationMessagesOf(core).forPlugin(pluginName, { inTree }) : undefined,
      // Public web pages as text through the SSRF-safe fetch; core.safeFetch overrides the fetch (tests)
      web: has('web') ? createPluginWeb(pluginName, { version: core.appVersion || '', ...(core.safeFetch && { safeFetch: core.safeFetch }) }) : undefined,
      // Memories in the plugin's own scope (plugin:<name>), append-only; core.memoryStore overrides the facade (tests)
      memoryScope: has('memoryScope') ? createPluginMemoryScope(pluginName, core.memoryStore ? { store: core.memoryStore } : {}) : undefined
    },
    guards: { requireOwner },
    lib: {
      assertSafeId, isSafeId, resolveInside, asyncRoute, HttpError, createErrorHandler, rateLimit,
      readJson, writeJsonAtomic, writeFileAtomic, updateJson, withLock,
      wrapUntrusted, detectInjection, parseJsonFromModel, agentSafety: pluginAgentSafety(dataDir),
      scrubSecrets: scrub, secretKinds, neutralizeText: cleanPluginText,
      parseLimit, parsePage, pageResult
    },
    audit: pluginAudit(core, short),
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

// True for a manifest name the loader accepts: void-plugin-*, and safe as a data directory name
const isPluginName = (name) => typeof name === 'string' && name.startsWith(PLUGIN_PREFIX) && isSafeId(name);

// runMigrations/getMigrationStatus options for a plugin's migrations/ directory. Ledger entries
// are namespaced by plugin name; ctx.dataDir is the plugin's data/<name>/ and ctx.pluginDir its code.
function pluginMigrationOptions({ pluginName, pluginPath, manifest, dataRoot }) {
  return {
    dir: path.join(pluginPath, 'migrations'),
    dataDir: dataRoot,
    namespace: pluginName,
    context: { dataDir: resolveInside(dataRoot, pluginName), pluginDir: pluginPath },
    entry: typeof manifest?.version === 'string' ? { pluginVersion: manifest.version } : {}
  };
}

// Plugins the loader would load (valid name, not disabled) that ship a migrations/ directory.
// A plugin that needs a newer server than appVersion is skipped (logged), as loadPlugin skips it.
// A manifest.json that does not parse throws, naming the file.
function findMigratablePlugins({ pluginDirs, pluginConfig = {}, appVersion = null, log = console }) {
  return findPluginPaths(pluginDirs)
    .filter(pluginPath => fs.existsSync(path.join(pluginPath, 'migrations')))
    .flatMap(pluginPath => {
      const manifest = loadPluginManifest(pluginPath);
      const pluginName = manifest?.name || path.basename(pluginPath);
      const enabled = pluginConfig[pluginName]?.enabled !== false;
      if (!isPluginName(pluginName) || !enabled) return [];
      const tooOld = minServerVersionError(manifest, appVersion);
      if (tooOld) {
        log.info(`⏭️ Skipping migrations for ${pluginName}: ${tooOld}`);
        return [];
      }
      return [{ pluginName, pluginPath, manifest }];
    });
}

// Loaded-plugin entry as exposed over HTTP (no absolute filesystem paths), with its worker's live status
const toPublicPlugin = ({ walkthroughsDir, ...plugin }) =>
  (workers.has(plugin.name) ? { ...plugin, worker: workerStatus(plugin.name) } : plugin);

// GET /api/plugins loadedPlugins: a plugin disabled since it loaded keeps its routes until the restart, but its
// dashboard widgets go at once
const publicPlugins = (loaded, { isEnabled }) => loaded.map(plugin => {
  const entry = toPublicPlugin(plugin);
  return isEnabled(plugin.name) ? entry : { ...entry, widgets: [] };
});

// Runs one plugin's server entry and returns its loaded-plugin entry, or null if it was skipped
async function loadPlugin(app, core, pluginPath) {
  const manifest = loadPluginManifest(pluginPath);
  const pluginName = manifest?.name || path.basename(pluginPath);
  const config = core.pluginConfig[pluginName] || {};

  // The name becomes the data directory under data/, so it must be a void-plugin-* name
  if (typeof pluginName !== 'string' || !pluginName.startsWith(PLUGIN_PREFIX)) {
    console.log(`❌ Skipping plugin whose manifest name does not start with ${PLUGIN_PREFIX}: ${JSON.stringify(pluginName)}`);
    recordFailure(pluginPath, String(pluginName), `Manifest name must start with ${PLUGIN_PREFIX}`);
    return null;
  }

  if (config.enabled === false) {
    console.log(`⏸️ Skipping disabled plugin: ${pluginName}`);
    return null;
  }
  if (!isSafeId(pluginName)) {
    console.log(`❌ Skipping plugin with invalid name: ${JSON.stringify(pluginName)}`);
    recordFailure(pluginPath, path.basename(pluginPath), 'Manifest name may only use letters, digits, - and _');
    return null;
  }

  const tooOld = minServerVersionError(manifest, core.appVersion);
  if (tooOld) {
    console.log(`❌ Skipping ${pluginName}: ${tooOld}`);
    recordFailure(pluginPath, pluginName, tooOld);
    return null;
  }

  // Fallback defaults if no manifest
  const defaultMountPath = manifest?.defaultMountPath || `/${shortName(pluginName)}`;
  const defaultNavConfig = manifest?.nav || {
    section: 'Plugins',
    title: shortName(pluginName).replace(/-/g, ' ').replace(/\b\w/g, l => l.toUpperCase()),
    icon: 'box'
  };

  const declared = Array.isArray(manifest?.capabilities) ? manifest.capabilities : [];
  const unknown = declared.filter(c => !CAPABILITIES.includes(c));
  if (unknown.length) {
    console.log(`⚠️ ${pluginName} declares unknown capabilities (ignored): ${unknown.join(', ')}`);
  }
  const capabilities = normalizeCapabilities(declared);

  const { actions, rejected: rejectedActions } = normalizeActions(manifest?.actions);
  if (rejectedActions.length) {
    console.log(`⚠️ ${pluginName} declares invalid actions (ignored): ${rejectedActions.join('; ')}`);
  }

  const widgets = pluginWidgets(pluginName, manifest);
  if (manifest?.bus !== undefined && !capabilities.includes('bus')) {
    console.log(`⚠️ ${pluginName} has a bus section but does not declare the bus capability (ignored)`);
  }

  const bodyLimit = normalizeBodyLimit(manifest?.bodyLimit);
  if (manifest?.bodyLimit !== undefined && !bodyLimit) {
    console.log(`⚠️ ${pluginName} declares an invalid bodyLimit (ignored): ${JSON.stringify(manifest.bodyLimit)}`);
  }

  // The plugin's data migrations run before its code loads and its routes mount; a failure skips it
  const migrationError = await runMigrations({
    ...pluginMigrationOptions({ pluginName, pluginPath, manifest, dataRoot: core.dataRoot }),
    appVersion: core.appVersion ?? null
  }).then(() => null, err => err);
  if (migrationError) {
    console.log(`❌ Skipping ${pluginName}: ${migrationError.message}`);
    return null;
  }

  // manifest server.entry, else package.json main or index.js; none: a client-only plugin (pages, nav, widgets)
  const { entry, error: entryError, note: entryNote } = resolveServerEntry(pluginPath, manifest);
  if (entryError) {
    console.log(`❌ Failed to load ${pluginName}: ${entryError}`);
    recordFailure(pluginPath, pluginName, `Failed to load: ${entryError}`);
    return null;
  }
  if (entryNote) console.log(`⚠️ ${pluginName}: ${entryNote}`);

  // Load the plugin module (wrapped to prevent one bad plugin from crashing the server)
  let plugin = null;
  try {
    plugin = entry && require(entry);
  } catch (err) {
    console.log(`❌ Failed to load ${pluginName}: ${err.message}`);
    recordFailure(pluginPath, pluginName, `Failed to load: ${err.message}`);
    return null;
  }
  if (entry && typeof plugin !== 'function') {
    console.log(`⚠️ ${pluginName} found but does not export a function`);
    recordFailure(pluginPath, pluginName, 'Server entry does not export a function');
    return null;
  }

  const mountPath = config.mountPath || defaultMountPath;
  const navConfig = {
    navSection: config.navConfig?.navSection !== undefined ? config.navConfig.navSection : defaultNavConfig.section,
    navTitle: config.navConfig?.navTitle || defaultNavConfig.title,
    navIcon: config.navConfig?.navIcon || defaultNavConfig.icon
  };

  // Sync throws and async rejections both skip the plugin (and drop any MCP tools it registered first)
  toolRegistryOf(core).unregisterPlugin(pluginName);
  workerDefs.delete(pluginName);
  dropConnections(pluginName, core);
  const inTree = isInTree(pluginPath);
  const initError = await Promise.resolve()
    .then(() => plugin?.(app, buildPluginContext({ manifest, pluginName, mountPath, app, core, inTree })))
    .then(() => null, err => err);
  if (initError) {
    toolRegistryOf(core).unregisterPlugin(pluginName);
    dropConnections(pluginName, core);
    console.log(`❌ Failed to initialize ${pluginName}: ${initError?.message || initError}`);
    recordFailure(pluginPath, pluginName, `Failed to initialize: ${initError?.message || initError}`);
    if (capabilities.includes('schedule')) unloadPluginJobs(pluginName, core);
    workerDefs.delete(pluginName);
    return null;
  }
  if (workerDefs.has(pluginName)) createWorker(core, pluginName, mountPath);

  if (inTree) {
    const opened = openPluginRoutes(pluginName, `/api${mountPath}`);
    if (opened.length) console.log(`🌐 ${pluginName} public routes: ${opened.join(', ')}`);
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

  console.log(`✅ Loaded ${pluginName} at ${mountPath}${entry ? '' : ' (client only)'}`);

  return {
    name: pluginName,
    mountPath,
    status: 'active',
    navSection: navConfig.navSection,
    navTitle: navConfig.navTitle,
    navIcon: navConfig.navIcon,
    navItems: Array.isArray(manifest?.nav?.items) ? manifest.nav.items : [],
    actions,
    widgets,
    capabilities,
    ...(bodyLimit && { bodyLimit }),
    ...(walkthroughsDir && { walkthroughsDir })
  };
}

// Load failures open incidents (source plugin:<name>); a plugin that loaded resolves its own.
// core.incidents overrides the shared store (tests). Bookkeeping only: it never blocks loading.
const noteIncidents = (core) => {
  const incidents = core.incidents || getIncidents();
  const settle = (name, fn) => Promise.resolve().then(fn)
    .catch(err => console.log(`⚠️ Plugin ${name}: incident update failed: ${err.message}`));
  loadFailures.forEach(f => settle(f.name, () =>
    incidents.report(`plugin:${f.name}`, { name: 'PluginLoadError', message: f.reason })));
  loadedPlugins.forEach(p => settle(p.name, () => incidents.resolve(`plugin:${p.name}`)));
};

/**
 * Load every plugin found in core.pluginDirs, one at a time.
 * core: { dataRoot, pluginDirs, pluginConfig, appVersion, express, browserService, ffmpegService, aiProvider, scheduler, incidents? }
 * Resolves with the loaded-plugin list (also available via getLoadedPlugins()).
 */
async function loadPlugins(app, core) {
  console.log('🔌 Loading plugins...');
  loadedPlugins.filter(p => p.capabilities.includes('schedule')).forEach(p => unloadPluginJobs(p.name, core));
  await Promise.all([...workers.keys()].map(stopWorker));
  loadedPlugins.length = 0;
  loadFailures.length = 0;
  closeAllPluginRoutes();
  toolRegistryOf(core).clear();
  busOf(core).clear();
  chatContextOf(core).clear();

  for (const pluginPath of findPluginPaths(core.pluginDirs)) {
    // Anything unexpected (e.g. a malformed manifest.json) skips this plugin, not the rest
    const entry = await loadPlugin(app, core, pluginPath).catch(err => {
      console.log(`❌ Failed to load plugin ${path.basename(pluginPath)}: ${err.message}`);
      recordFailure(pluginPath, path.basename(pluginPath), err.message);
      return null;
    });
    if (entry) loadedPlugins.push(entry);
  }
  noteIncidents(core);
  // Workers start in the background: a slow start must not hold up the server
  watchWorkerFeature(core);
  syncWorkers().catch(err => console.log(`⚠️ Plugin workers failed to start: ${err.message}`));
  return loadedPlugins;
}

// A disabled or uninstalled plugin's public routes (owner gate), MCP tools, scheduled jobs, bus endpoints, chat
// context providers and worker go away at once; its routes stay (owner-only) until the restart. Resolves once
// its worker has stopped.
function unloadPlugin(pluginName, core = {}) {
  closePluginRoutes(pluginName);
  toolRegistryOf(core).unregisterPlugin(pluginName);
  dropConnections(pluginName, core);
  unloadPluginJobs(pluginName, core);
  return stopWorker(pluginName);
}

const getLoadedPlugins = () => loadedPlugins;
const getLoadFailures = () => loadFailures;

// The app-wide JSON parser (middleware/body-parser.js), honouring the loaded plugins' bodyLimit
const createJsonBodyParser = (expressModule, { getPlugins = getLoadedPlugins } = {}) =>
  createCoreJsonBodyParser(expressModule, { getPlugins });

module.exports = {
  CAPABILITIES,
  normalizeCapabilities,
  normalizeBodyLimit,
  normalizeActions,
  normalizeWidgets,
  createJsonBodyParser,
  buildPluginContext,
  pluginMigrationOptions,
  findMigratablePlugins,
  loadPlugins,
  unloadPluginJobs,
  unloadPlugin,
  stopWorkers,
  getLoadedPlugins,
  getLoadFailures,
  toPublicPlugin,
  publicPlugins
};
