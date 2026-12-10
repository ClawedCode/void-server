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
const { getSystemSources, setSystemSources } = require('../services/ai/system-sources');
const { getEmbeddingService } = require('../services/embedding-service');
const versionService = require('../services/version-service');
const { requireLocalOrAdmin, requireLoopback } = require('../middleware/access');

const EMBED_PRESET_ID = 'ollama-embed';
const TIERS = ['light', 'medium', 'deep'];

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
  const status = await getSystemSources().splashStatus?.();
  return status === true || status?.supported === true;
}

// ---------------------------------------------------------------------------
// Setup checklist
// ---------------------------------------------------------------------------

const step = (id, label, state, action = null) => ({ id, label, state, action });

async function buildSteps(rec) {
  const { packageStatus, runtimeProbe } = getSystemSources();
  const { presets, assignments } = aiProvider.getProviders();
  const steps = [];

  // Runtime
  const probe = await runtimeProbe?.(rec.runtime);
  const runtimeOk = probe?.state === 'ready';
  let runtimeAction = { kind: 'startRuntime', runtime: rec.runtime };
  if (rec.runtime === 'ollama') {
    const pkg = await packageStatus?.('ollama');
    if (!pkg || pkg.installed === false) runtimeAction = { kind: 'installPackage', package: 'ollama' };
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
  const withReadiness = {};
  for (const [id, preset] of Object.entries(presets)) {
    withReadiness[id] = { ...preset, readiness: await aiProvider.getReadiness(id) };
  }
  res.json({ presets: withReadiness, assignments });
});

const upsertHandler = (req, res) => {
  const { id } = req.params;
  const input = req.body || {};

  if (versionService.isDocker()) {
    const harness = input.harness ?? aiProvider.getPreset(id)?.harness;
    if (harness !== 'direct') {
      return fail(res, 400, { code: 'NOT_AVAILABLE_IN_DOCKER', error: 'Only direct presets are available in the Docker image' });
    }
  }

  const result = configStore.upsertPreset(id, input);
  if (!result.ok) {
    console.log(`🤖 Preset ${id} not saved: ${result.code}`);
    return res.status(400).json({ success: false, code: result.code, error: result.error, preset: publicPreset(result.preset) });
  }
  reresolveEmbeddings();
  console.log(`🤖 Preset saved: ${id}`);
  res.json({ success: true, preset: publicPreset(result.preset) });
};

router.put('/presets/:id', requireLocalOrAdmin, upsertHandler);
router.post('/presets/:id', requireLocalOrAdmin, upsertHandler);

router.delete('/presets/:id', requireLocalOrAdmin, (req, res) => {
  const result = configStore.deletePreset(req.params.id);
  if (!result.ok) return fail(res, result.code === 'NOT_FOUND' ? 404 : 400, result);
  reresolveEmbeddings();
  console.log(`🤖 Preset deleted: ${req.params.id}`);
  res.json({ success: true });
});

router.post('/presets/:id/test', requireLocalOrAdmin, async (req, res) => {
  const result = await aiProvider.testProvider(req.params.id);
  res.json(result);
});

router.get('/presets/:id/models', async (req, res) => {
  const provider = aiProvider.getProvider(req.params.id);
  if (!provider) {
    return res.status(400).json({ success: false, error: `Preset "${req.params.id}" is unavailable (missing or disabled)` });
  }
  res.json(await provider.getModels());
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
    && Object.values(patch).every((a) => a === null || (typeof a === 'object' && typeof a.preset === 'string'));
  if (!valid) return fail(res, 400, { code: 'INVALID_ASSIGNMENTS', error: 'Body must map slots to { preset, ... } or null' });

  const result = configStore.setAssignments(patch);
  if (!result.ok) return fail(res, 400, result);
  if ('embeddings' in patch) reresolveEmbeddings();
  console.log(`🤖 Assignments updated: ${Object.keys(patch).join(', ')}`);
  res.json({ success: true, assignments: result.assignments });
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
  res.json({
    success: true,
    recommendation: rec,
    presets: { [rec.presetId]: publicPreset(chat.preset), [EMBED_PRESET_ID]: publicPreset(embed.preset) },
    assignments: assigned.assignments,
  });
});

// Tasks 9/10 register real package, runtime and Splash status sources here.
router.setSystemSources = setSystemSources;

module.exports = router;
