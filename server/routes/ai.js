/**
 * AI Core REST API Routes
 * Catalog, presets, assignments and the hardware-based setup recommendation.
 * Responses only ever contain masked presets.
 */

const express = require('express');
const router = express.Router();
const aiProvider = require('../services/ai-provider');
const configStore = require('../services/ai/config-store');
const { HARNESSES, harnessById } = require('../services/ai/harnesses');
const { BACKENDS, backendById } = require('../services/ai/backends');
const { PACKAGES } = require('../services/ai/packages');
const { compatibilityMatrix } = require('../services/ai/compat');
const { detect } = require('../services/ai/system-capabilities');
const { recommend } = require('../services/ai/recommend');
const { getStatusSources, setStatusSources } = require('../services/ai/system-sources');
const { getEmbeddingService } = require('../services/embedding-service');
const { normalizeModelName, allowedDimensions, catalogEntry } = require('../services/embedding-models');
const versionService = require('../services/version-service');
const software = require('../services/ai/software');
const splash = require('../services/ai/runtimes/splash');
const ollama = require('../services/ai/runtimes/ollama');
const ollamaService = require('../services/ollama-service');
const { runJob, currentJob, redactHome } = require('../services/ai/jobs');
const { requireLocalOrAdmin, requireLoopback } = require('../middleware/access');
const { verboseErrorHandler } = require('../middleware/error-handler');
const audit = require('../services/audit-log');

const { validateFallbacks } = require('../services/ai/fallback-validate');
const { presetSupportsVision } = require('../services/ai/vision');
const { ledger, aggregateUsage, parseRange, GROUP_BY } = require('../services/ai/usage-ledger');

const { EMBED_PRESET_ID, TIERS, PRESET_ID_RE } = require('../services/ai/constants');
const ASSIGNMENT_SLOTS = ['chat', 'embeddings'];
const TIMEOUT_MIN_MS = 1000;
const TIMEOUT_MAX_MS = 30 * 60 * 1000;

const allTiers = (model) => Object.fromEntries(TIERS.map((t) => [t, model]));

// Embeddings read the assignment on demand; re-resolve so a change applies without a restart.
const reresolveEmbeddings = () => getEmbeddingService().setProvider('ollama');

// Resolved spawn recipes stay server-side; routes only return the user-facing preset fields.
const publicPreset = (preset) => {
  if (!preset) return preset;
  const { resolved, ...rest } = preset;
  return rest;
};

const fail = (res, status, result) =>
  res.status(status).json({ success: false, code: result.code, error: result.error });

async function splashSupported() {
  if (versionService.isDocker()) return false;
  const status = await getStatusSources().splashStatus?.();
  return status === true || status?.supported === true;
}

// ---------------------------------------------------------------------------
// Setup checklist
// ---------------------------------------------------------------------------

const step = (id, label, state, action = null) => ({ id, label, state, action });

async function buildSteps(rec) {
  const { packageStatus, runtimeProbe } = getStatusSources();
  const { presets, assignments } = aiProvider.getProviders();
  const steps = [];

  // Runtime
  const probe = await runtimeProbe?.(rec.runtime);
  const runtimeOk = probe?.state === 'ready';
  let runtimeAction = { kind: 'startRuntime', runtime: rec.runtime };
  if (rec.runtime === 'ollama') {
    // void-server can't start native Ollama; the user does, with the platform hint. Offer an install only
    // when the package is known missing and installable here (never in Docker).
    const pkg = runtimeOk || versionService.isDocker() ? null : await packageStatus?.('ollama');
    const missing = pkg && pkg.installed === false && pkg.installable === true;
    runtimeAction = missing
      ? { kind: 'installPackage', package: 'ollama' }
      : { kind: 'startRuntime', runtime: 'ollama', hint: ollama.startHintFor() };
  } else if (!probe) {
    runtimeAction = { kind: 'installRuntime', runtime: rec.runtime };
  }
  const runtimeLabel = rec.runtime === 'splash' ? 'Splash runtime' : 'Ollama runtime';
  steps.push(step('runtime', runtimeLabel, runtimeOk ? 'ok' : 'todo', runtimeOk ? null : runtimeAction));

  // Model
  const hasModel = Array.isArray(probe?.models) && probe.models.includes(rec.model);
  const modelAction = { kind: 'pullModel', runtime: rec.runtime, model: rec.model, bytes: rec.downloadBytes };
  steps.push(step('model', `Download ${rec.modelLabel}`, hasModel ? 'ok' : (runtimeOk ? 'todo' : 'blocked'),
    hasModel ? null : modelAction));

  // Harness CLI (omitted for the built-in client)
  const harness = harnessById(rec.harness);
  if (harness?.packageId) {
    const pkg = await packageStatus?.(harness.packageId);
    const installed = pkg?.installed === true;
    steps.push(step('harness', `${harness.label} CLI`, installed ? 'ok' : 'todo',
      installed ? null : { kind: 'installPackage', package: harness.packageId }));
  }

  // Sign-in (only when the recommended preset sits on a subscription backend)
  const existing = presets[rec.presetId];
  if (harness?.packageId && backendById(existing?.backend)?.family === 'subscription') {
    const readiness = await aiProvider.getReadiness(rec.presetId);
    const needsSignIn = readiness.fix?.kind === 'signIn';
    steps.push(step('signIn', `Sign in to ${harness.label}`, needsSignIn ? 'todo' : 'ok',
      needsSignIn ? { kind: 'signIn', package: harness.packageId } : null));
  }

  // Preset
  const presetOk = !!existing?.enabled && existing.harness === rec.harness && existing.backend === rec.runtime
    && existing.models?.medium === rec.model;
  steps.push(step('preset', 'Create preset', presetOk ? 'ok' : 'todo',
    presetOk ? null : { kind: 'applyRecommendation' }));

  // Assignments
  const assigned = assignments.chat?.preset === rec.presetId && assignments.embeddings?.preset === EMBED_PRESET_ID;
  steps.push(step('assign', 'Assign chat and embeddings', assigned ? 'ok' : 'todo',
    assigned ? null : { kind: 'applyRecommendation' }));

  return steps;
}

// ---------------------------------------------------------------------------
// Catalog
// ---------------------------------------------------------------------------

router.get('/catalog', (req, res) => {
  res.json({ harnesses: HARNESSES, backends: BACKENDS, packages: PACKAGES, matrix: compatibilityMatrix() });
});

// ---------------------------------------------------------------------------
// Presets
// ---------------------------------------------------------------------------

router.get('/presets', async (req, res) => {
  const { presets, assignments } = aiProvider.getProviders();
  const entries = await Promise.all(Object.entries(presets).map(
    async ([id, preset]) => [id, {
      ...preset,
      readiness: await aiProvider.getReadiness(id),
      capabilities: { vision: presetSupportsVision(preset) },
    }]
  ));
  const withReadiness = Object.fromEntries(entries);
  res.json({ presets: withReadiness, assignments });
});

// A fallback's models are checked against the list its provider offers (same source as "Fetch models").
const listPresetModels = async (presetId) => {
  const provider = aiProvider.getProvider(presetId);
  if (!provider) return { success: false, error: 'the preset is disabled or unavailable' };
  const result = await provider.getModels();
  if (!result?.success) return { success: false, error: redactHome(result?.error || 'Could not list models') };
  return { success: true, models: normalizeModels(result.models) };
};

const upsertHandler = async (req, res) => {
  const { id } = req.params;
  const input = req.body || {};

  if (!PRESET_ID_RE.test(id)) return fail(res, 400, { code: 'INVALID_ID', error: 'Preset id must match [a-z0-9][a-z0-9_-]{0,63}' });
  if (typeof input !== 'object' || Array.isArray(input)) return fail(res, 400, { code: 'INVALID_BODY', error: 'Body must be an object' });
  if ('harness' in input && !harnessById(input.harness)) return fail(res, 400, { code: 'UNKNOWN_HARNESS', error: `Unknown harness: ${input.harness}` });
  if ('backend' in input && !backendById(input.backend)) return fail(res, 400, { code: 'UNKNOWN_BACKEND', error: `Unknown backend: ${input.backend}` });
  if ('timeout' in input && input.timeout !== undefined && !Number.isFinite(input.timeout)) {
    return fail(res, 400, { code: 'INVALID_TIMEOUT', error: 'Timeout must be a number of milliseconds' });
  }
  if ('vision' in input && typeof input.vision !== 'boolean') {
    return fail(res, 400, { code: 'INVALID_VISION', error: 'vision must be true or false' });
  }
  if ('apiKey' in input && input.apiKey !== null && typeof input.apiKey !== 'string') {
    return fail(res, 400, { code: 'INVALID_API_KEY', error: 'API key must be a string or null' });
  }
  if (!Object.hasOwn(aiProvider.getProviders().presets, id) && !(harnessById(input.harness) && backendById(input.backend))) {
    return fail(res, 400, { code: 'INCOMPLETE_PRESET', error: 'A new preset needs a harness and a backend' });
  }

  if (versionService.isDocker()) {
    const harness = input.harness ?? (Object.hasOwn(aiProvider.getProviders().presets, id) ? aiProvider.getPreset(id)?.harness : undefined);
    if (harness !== 'direct') {
      return fail(res, 400, { code: 'NOT_AVAILABLE_IN_DOCKER', error: 'Only direct presets are available in the Docker image' });
    }
  }

  const fields = { ...input };
  if (Number.isFinite(fields.timeout)) {
    fields.timeout = Math.min(TIMEOUT_MAX_MS, Math.max(TIMEOUT_MIN_MS, Math.round(fields.timeout)));
  }
  let warnings = [];
  if ('fallbacks' in input) {
    const checked = await validateFallbacks({
      id, fallbacks: input.fallbacks, presets: aiProvider.getProviders().presets, listModels: listPresetModels,
    });
    if (!checked.ok) return fail(res, 400, checked);
    fields.fallbacks = checked.fallbacks;
    warnings = checked.warnings;
  }
  const result = configStore.upsertPreset(id, fields);
  if (!result.ok) {
    console.log(`🤖 Preset ${id} not saved: ${result.code}`);
    return res.status(400).json({ success: false, code: result.code, error: result.error, preset: publicPreset(result.preset) });
  }
  reresolveEmbeddings();
  console.log(`🤖 Preset saved: ${id}`);
  for (const w of warnings) console.log(`⚠️ Preset ${id}: ${w}`);
  audit.record(req, 'config.ai.preset.save', id, { fields: Object.keys(fields), apiKeyChanged: 'apiKey' in fields && !['', configStore.MASK].includes(fields.apiKey) });
  res.json({ success: true, preset: publicPreset(result.preset), ...(warnings.length && { warnings }) });
};

router.put('/presets/:id', requireLocalOrAdmin, upsertHandler);
router.post('/presets/:id', requireLocalOrAdmin, upsertHandler);

router.delete('/presets/:id', requireLocalOrAdmin, (req, res) => {
  const result = configStore.deletePreset(req.params.id);
  if (!result.ok) return fail(res, result.code === 'NOT_FOUND' ? 404 : 400, result);
  reresolveEmbeddings();
  console.log(`🤖 Preset deleted: ${req.params.id}`);
  audit.record(req, 'config.ai.preset.delete', req.params.id);
  res.json({ success: true });
});

router.post('/presets/:id/test', requireLocalOrAdmin, async (req, res) => {
  const result = await aiProvider.testProvider(req.params.id);
  res.json(result);
});

// Providers and harnesses list models in different shapes ({id, name}, {model, description}, ...).
// The client always gets [{ model, label? }], de-duplicated, in the provider's order.
const normalizeModels = (list) => {
  const seen = new Set();
  const out = [];
  for (const m of Array.isArray(list) ? list : []) {
    const model = typeof m === 'string' ? m : (m?.model ?? m?.id);
    if (typeof model !== 'string' || !model || seen.has(model)) continue;
    seen.add(model);
    const label = typeof m === 'object' ? (m.label ?? m.name ?? m.description) : undefined;
    out.push(typeof label === 'string' && label && label !== model ? { model, label } : { model });
  }
  return out;
};

// Listing models can reach a remote API with the stored key or spawn a CLI, so it sits behind the same guard as edits.
router.get('/presets/:id/models', requireLocalOrAdmin, async (req, res) => {
  const provider = aiProvider.getProvider(req.params.id);
  if (!provider) {
    return res.status(400).json({ success: false, error: `Preset "${req.params.id}" is unavailable (missing or disabled)` });
  }
  const result = await provider.getModels();
  if (!result?.success) return res.json({ success: false, error: redactHome(result?.error || 'Could not list models') });
  res.json({ success: true, models: normalizeModels(result.models) });
});

// ---------------------------------------------------------------------------
// Usage ledger and cooldowns
// ---------------------------------------------------------------------------

// Totals from data/ai/usage.jsonl. from/to: YYYY-MM-DD (UTC) or ISO; default the last 30 days.
router.get('/usage', async (req, res) => {
  const groupBy = req.query.groupBy ?? 'preset';
  if (!GROUP_BY.includes(groupBy)) {
    return fail(res, 400, { code: 'INVALID_GROUP_BY', error: `groupBy must be one of: ${GROUP_BY.join(', ')}` });
  }
  const range = parseRange({ from: req.query.from, to: req.query.to });
  if (range.error) return fail(res, 400, { code: 'INVALID_RANGE', error: range.error });
  const { rows, totals } = aggregateUsage(await ledger.read(range), groupBy);
  res.json({
    success: true,
    from: new Date(range.from).toISOString(),
    to: new Date(range.to).toISOString(),
    groupBy,
    rows,
    totals,
    cooldowns: aiProvider.getCooldowns(),
  });
});

// Response quality per model and the quality bench (routes/ai-quality.js)
router.use('/quality', require('./ai-quality'));

router.get('/cooldowns', (req, res) => {
  res.json({ success: true, cooldowns: aiProvider.getCooldowns() });
});

router.delete('/cooldowns/:id', requireLocalOrAdmin, (req, res) => {
  const cleared = aiProvider.clearCooldown(req.params.id);
  if (cleared) {
    console.log(`🔄 AI cooldown cleared: ${req.params.id}`);
    audit.record(req, 'config.ai.cooldown.clear', req.params.id);
  }
  res.json({ success: true, cleared });
});

// ---------------------------------------------------------------------------
// Assignments
// ---------------------------------------------------------------------------

router.get('/assignments', (req, res) => {
  res.json({ assignments: aiProvider.getProviders().assignments });
});

router.put('/assignments', requireLocalOrAdmin, (req, res) => {
  const patch = req.body;
  const valid = patch && typeof patch === 'object' && !Array.isArray(patch)
    && Object.keys(patch).every((k) => ASSIGNMENT_SLOTS.includes(k))
    && Object.values(patch).every((a) => a === null || (typeof a === 'object' && typeof a.preset === 'string'));
  if (!valid) return fail(res, 400, { code: 'INVALID_ASSIGNMENTS', error: 'Body must map chat/embeddings to { preset, ... } or null' });

  const result = configStore.setAssignments(patch);
  if (!result.ok) return fail(res, 400, result);
  if ('embeddings' in patch) reresolveEmbeddings();
  console.log(`🤖 Assignments updated: ${Object.keys(patch).join(', ')}`);
  audit.record(req, 'config.ai.assignments', null, { assignments: patch });
  res.json({ success: true, assignments: result.assignments });
});

// PUT /embeddings/dimensions { model, dimensions }: the size an embedding model's vectors are shortened to.
// Only sizes the model was trained for (embedding-models.js); null or the native size goes back to native.
// A new size re-creates the memory vector index and every memory then needs re-embedding.
router.put('/embeddings/dimensions', requireLocalOrAdmin, (req, res) => {
  const { model: rawModel, dimensions } = req.body || {};
  const model = normalizeModelName(rawModel);
  if (!model) return fail(res, 400, { code: 'INVALID_MODEL', error: 'model must be an embedding model name' });
  const allowed = allowedDimensions(model);
  if (dimensions !== null && !allowed.includes(dimensions)) {
    return fail(res, 400, {
      code: 'INVALID_DIMENSIONS',
      error: allowed.length
        ? `${model} can be shortened to ${allowed.join(', ')} dimensions`
        : `${model} is used at its native size only: shorter vectors need a model trained for them`
    });
  }
  const size = dimensions === catalogEntry(model)?.dimensions ? null : dimensions;
  const embeddingModels = configStore.setEmbeddingDimensions(model, size);
  reresolveEmbeddings();
  console.log(`🤖 Embedding size for ${model}: ${size ?? 'native'}`);
  audit.record(req, 'config.ai.embeddings.dimensions', model, { dimensions: size });
  res.json({ success: true, model, dimensions: size, embeddingModels });
});

// ---------------------------------------------------------------------------
// System + recommendation
// ---------------------------------------------------------------------------

router.get('/system', async (req, res) => {
  const caps = await detect();
  const supported = await splashSupported();
  const recommendation = recommend(caps, { splashSupported: supported });
  const steps = await buildSteps(recommendation);
  res.json({ caps, splashSupported: supported, recommendation, steps, docker: versionService.isDocker() });
});

router.post('/recommendation/apply', requireLoopback, async (req, res) => {
  const caps = await detect();
  const rec = recommend(caps, { splashSupported: await splashSupported() });

  const chat = configStore.upsertPreset(rec.presetId, {
    name: rec.presetName,
    harness: rec.harness,
    backend: rec.runtime,
    enabled: true,
    models: allTiers(rec.model),
  });
  if (!chat.ok) return fail(res, 400, chat);

  const embed = configStore.upsertPreset(EMBED_PRESET_ID, {
    name: 'Ollama embeddings',
    harness: 'direct',
    backend: 'ollama',
    enabled: true,
    models: allTiers(rec.embeddingModel),
  });
  if (!embed.ok) return fail(res, 400, embed);

  const assigned = configStore.setAssignments({
    chat: { preset: rec.presetId, tier: 'medium' },
    embeddings: { preset: EMBED_PRESET_ID, model: rec.embeddingModel },
  });
  if (!assigned.ok) return fail(res, 400, assigned);

  reresolveEmbeddings();
  console.log(`🤖 Recommendation applied: ${rec.presetId} (${rec.model})`);
  audit.record(req, 'config.ai.recommendation.apply', rec.presetId, { model: rec.model, embeddingModel: rec.embeddingModel });
  res.json({
    success: true,
    recommendation: rec,
    presets: { [rec.presetId]: publicPreset(chat.preset), [EMBED_PRESET_ID]: publicPreset(embed.preset) },
    assignments: assigned.assignments,
  });
});

// ---------------------------------------------------------------------------
// Software (harness CLIs + Ollama)
// ---------------------------------------------------------------------------

const DOCKER_UNAVAILABLE = { available: false, reason: 'Not available in the Docker image' };

// Unavailable in Docker, checked before access control so every caller gets the same answer.
const dockerGate = (req, res, next) => (versionService.isDocker() ? res.json(DOCKER_UNAVAILABLE) : next());

router.get('/software', async (req, res) => {
  if (versionService.isDocker()) return res.json(DOCKER_UNAVAILABLE);
  res.json({ available: true, software: await software.listSoftware() });
});

// The client names a package id and an action; the command comes from the static catalog.
router.post('/software/:id/:action', dockerGate, requireLoopback, async (req, res) => {
  const { id, action } = req.params;
  const pkg = PACKAGES.find((p) => p.id === id);
  if (!pkg) return fail(res, 404, { code: 'UNKNOWN_PACKAGE', error: `Unknown package: ${id}` });
  if (!software.ACTIONS.includes(action)) return fail(res, 400, { code: 'INVALID_ACTION', error: 'Action must be install or update' });
  if (!software.installCommand(pkg, action)) {
    return fail(res, 400, { code: 'NOT_AVAILABLE', error: `${pkg.label}: ${action} is not available on this platform` });
  }
  console.log(`📦 Software ${action}: ${id}`);
  await runJob(res, req, `software:${id}:${action}`, (emit, signal) => software.installPackage(id, action, emit, signal));
});

// ---------------------------------------------------------------------------
// Runtimes (Splash managed; Ollama is status plus model pulls only)
// ---------------------------------------------------------------------------

const SPLASH_ACTIONS = ['install', 'start', 'stop', 'uninstall'];

const OLLAMA_MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;

// R26: in Docker, runtime control is unavailable and Splash is not offered, but Ollama status is still reported.
router.get('/runtimes', async (req, res) => {
  if (versionService.isDocker()) {
    return res.json({ ...DOCKER_UNAVAILABLE, docker: true, splash: DOCKER_UNAVAILABLE, ollama: await ollama.ollamaStatus() });
  }
  res.json({ available: true, splash: await splash.splashStatus(), ollama: await ollama.ollamaStatus() });
});

// Returns { error } or { patch } with only the validated, recognised keys.
const validateSplashSettings = (body) => {
  if (body === undefined || body === null) return { patch: {} };
  if (typeof body !== 'object' || Array.isArray(body)) return { error: 'Body must be an object' };
  const patch = {};
  if ('model' in body) {
    if (typeof body.model !== 'string' || !Object.hasOwn(splash.SPLASH_MODELS, body.model)) return { error: 'Unsupported Splash model' };
    patch.model = body.model;
  }
  if ('context' in body) {
    if (body.context !== null && !splash.SPLASH_CONTEXT_WINDOWS.includes(body.context)) return { error: 'Unsupported context window' };
    patch.context = body.context;
  }
  if ('port' in body) {
    if (!Number.isInteger(body.port) || body.port < 1024 || body.port > 65535) return { error: 'Port must be an integer from 1024 to 65535' };
    patch.port = body.port;
  }
  if ('startWithServer' in body) {
    if (typeof body.startWithServer !== 'boolean') return { error: 'startWithServer must be true or false' };
    patch.startWithServer = body.startWithServer;
  }
  return { patch };
};

router.post('/runtimes/splash/:action', dockerGate, requireLoopback, async (req, res) => {
  const { action } = req.params;
  if (!SPLASH_ACTIONS.includes(action)) return fail(res, 400, { code: 'INVALID_ACTION', error: 'Action must be install, start, stop or uninstall' });
  const { error, patch } = validateSplashSettings(req.body);
  if (error) return fail(res, 400, { code: 'INVALID_SETTINGS', error });
  // Every action shares the install job's single-flight lock, so uninstall can't delete files under a running install.
  // Checked before saving: settings sent with a refused action are not persisted.
  const running = currentJob();
  if (running) return res.status(409).json({ success: false, code: 'JOB_BUSY', running });
  if (Object.keys(patch).length) splash.saveSplashSettings(patch);
  console.log(`🚀 Splash ${action}`);

  if (action === 'install') {
    const { model } = splash.splashSettings();
    return runJob(res, req, 'runtime:splash:install', (emit, signal) => splash.installSplash({ model, emit, signal }));
  }
  const run = { start: splash.startSplash, stop: splash.stopSplash, uninstall: splash.uninstallSplash }[action];
  // A refused start/stop is a 409 with the reason; a crash in pm2 is still answered with redacted JSON.
  const result = await run().catch((err) => ({ success: false, error: redactHome(err?.message || String(err)) }));
  res.status(result.success ? 200 : 409).json(result);
});

router.post('/runtimes/ollama/pull', dockerGate, requireLoopback, async (req, res) => {
  const model = req.body?.model;
  if (typeof model !== 'string' || !OLLAMA_MODEL_RE.test(model)) {
    return fail(res, 400, { code: 'INVALID_MODEL', error: 'Model must be an Ollama model tag such as llama3.2:3b' });
  }
  console.log(`🦙 Ollama pull: ${model}`);
  await runJob(res, req, `runtime:ollama:pull:${model}`, async (emit, signal) => {
    const result = await ollamaService.pullModel(model, (p) => {
      const detail = p.total ? ` ${Math.floor(((p.completed || 0) / p.total) * 100)}%` : '';
      if (p.status) emit(`${p.status}${detail}`);
    }, { signal }).finally(ollama.invalidateOllamaStatus);
    if (!result.success) throw new Error(result.error || 'Pull failed');
  });
});

// The AI settings pages show why a call failed, so unexpected errors keep their (scrubbed) message.
router.use(verboseErrorHandler);

router.setStatusSources = setStatusSources;
router.buildSteps = buildSteps;
router.normalizeModels = normalizeModels;

module.exports = router;
