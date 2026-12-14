/**
 * AI Provider Registry
 * Preset-keyed registry backed by the v2 config store. Providers are keyed by preset id.
 */

const { loadAiConfig, getConfig, getAssignments, MASK } = require('./ai/config-store');
const { presetReadiness } = require('./ai/readiness');
const { guardOutbound } = require('./ai/outbound-scrub');
const HarnessProvider = require('./providers/harness-provider');
const OpenAIProvider = require('./providers/openai-provider');
const AnthropicProvider = require('./providers/anthropic-provider');
const GeminiProvider = require('./providers/gemini-provider');
const OllamaProvider = require('./providers/ollama-provider');
const { createCallChain } = require('./ai/call-chain');
const { cooldowns } = require('./ai/cooldowns');
const { ledger } = require('./ai/usage-ledger');
const { classifyFailure } = require('./ai/errors');

const WIRE_CLASSES = { openai: OpenAIProvider, anthropic: AnthropicProvider, gemini: GeminiProvider };

const { getStatusSources, setStatusSources } = require('./ai/system-sources');

// Readiness reads installed state from the software inventory (cached --version probes; no `latest` lookup).
setStatusSources({ packageStatus: (id) => require('./ai/software').packageStatus(id) });

// Runtime state for readiness and /api/ai/system. Only Splash is managed so far; undefined means "not checked".
setStatusSources({
  runtimeProbe: (id) => {
    if (id === 'splash') return require('./ai/runtimes/splash').splashProbeForReadiness();
    if (id === 'ollama') return require('./ai/runtimes/ollama').ollamaProbeForReadiness();
    return undefined;
  },
  splashStatus: () => require('./ai/runtimes/splash').splashStatus(),
});

function buildProvider(id, preset, runtimes) {
  if (preset.harness !== 'direct') {
    return new HarnessProvider({ ...preset, id }, { runtimes });
  }
  // Ollama generates through its native API (think: false); other wires map by protocol.
  const ollamaNative = preset.backend === 'ollama' && preset.resolved?.wire === 'openai';
  const ProviderClass = ollamaNative ? OllamaProvider : WIRE_CLASSES[preset.resolved?.wire];
  if (!ProviderClass) return null;
  return new ProviderClass({
    name: preset.name || id,
    type: 'api',
    enabled: true,
    endpoint: preset.resolved.endpoint,
    apiKey: preset.apiKey,
    models: preset.models,
    settings: preset.settings,
    timeout: preset.timeout
  });
}

// Providers are built on demand from the current stored preset, so edits apply immediately.
// Every provider leaves here with its prompts scrubbed of secrets (ai/outbound-scrub.js).
// Only the call chain calls these raw providers' generate().
function rawProviderFor(presetId) {
  const cfg = getConfig();
  const preset = Object.hasOwn(cfg.presets, presetId) ? cfg.presets[presetId] : undefined;
  if (!preset || !preset.enabled || !preset.resolved) return undefined;
  return guardOutbound(buildProvider(presetId, preset, cfg.runtimes)) || undefined;
}

// The single choke point for generation (ai/call-chain.js): reasoning stripping, error kinds, retries,
// cooldowns, explicit fallbacks and the usage ledger all happen there, once per call.
const chain = createCallChain({
  providerFor: rawProviderFor,
  presetOf: (id) => getPreset(id),
  isReady: (id) => getReadiness(id),
  record: (line) => ledger.record(line),
  cooldowns,
});

// What callers get: the provider with generate() routed through the call chain. ctx sets defaults for
// calls made through this provider ({ feature, fallback }); a caller's options.feature/plugin win.
// lastResult keeps the latest chain result so a connection test can report its error kind.
function providerFor(presetId, ctx = {}) {
  const provider = rawProviderFor(presetId);
  if (!provider) return undefined;
  provider.generate = async (prompt, options) => {
    provider.lastResult = await chain.call(presetId, prompt, options, ctx);
    return provider.lastResult;
  };
  return provider;
}

function maskedPreset(preset) {
  const { resolved, ...rest } = preset;
  return { ...rest, apiKey: preset.apiKey ? MASK : '' };
}

function getProviders() {
  const cfg = getConfig();
  const presets = {};
  for (const [id, preset] of Object.entries(cfg.presets)) presets[id] = maskedPreset(preset);
  return { presets, assignments: cfg.assignments };
}

// Returns the UNMASKED preset (apiKey included): server-internal use only.
function getPreset(presetId) {
  const { presets } = getConfig();
  return Object.hasOwn(presets, presetId) ? presets[presetId] : null;
}

function getAssignment(feature) {
  return getAssignments()[feature] || null;
}

// ctx: { feature, fallback: false } (only this preset, e.g. a caller that must stay on a local model)
function getProvider(presetId, ctx) {
  return providerFor(presetId, ctx);
}

async function getReadiness(presetId) {
  const cfg = getConfig();
  const preset = Object.hasOwn(cfg.presets, presetId) ? cfg.presets[presetId] : undefined;
  if (!preset) {
    return { ready: false, checks: [], reason: `Preset "${presetId}" not found`, fix: { kind: 'openSettings' } };
  }
  return presetReadiness(preset, { ...getStatusSources(), runtimes: cfg.runtimes });
}

// A test exercises this preset only: no fallback, recorded under the "test" feature.
async function testProvider(presetId) {
  const provider = providerFor(presetId, { feature: 'test', fallback: false });
  if (!provider) {
    return { success: false, error: `Preset "${presetId}" not registered (may be disabled)` };
  }
  const result = await provider.testConnection();
  if (result.success) return result;
  return { ...result, kind: provider.lastResult?.kind ?? classifyFailure(result).kind };
}

function getCooldowns() {
  return cooldowns.list();
}

function clearCooldown(presetId) {
  return cooldowns.clear(presetId);
}

// Generates with the chat assignment (or options.preset when given), for plugins (services/plugin-api/plugin-ai.js) and media
// analysis. Like chat, a missing or not-ready preset is a failure; only the preset's own configured fallbacks are
// ever tried, after a retryable failure (none with fallback: false). The caller's modelType (tier) wins over the
// assignment's tier.
async function generate(prompt, options = {}) {
  const { preset, fallback, ...rest } = options;
  const assignment = getAssignment('chat');
  const presetId = preset || assignment?.preset;
  if (!presetId) return { success: false, error: 'No AI preset is assigned to chat. Choose one in Settings ▸ AI' };
  const readiness = await getReadiness(presetId);
  if (!readiness.ready) return { success: false, error: `Preset "${presetId}" is not ready: ${readiness.reason}` };
  const provider = providerFor(presetId, fallback === false ? { fallback: false } : {});
  if (!provider) return { success: false, error: `Preset "${presetId}" is not available` };
  return provider.generate(prompt, {
    ...rest,
    feature: rest.feature || 'plugin',
    modelType: rest.modelType || (presetId === assignment?.preset && assignment.tier) || 'medium',
  });
}

function initialize() {
  // A corrupt ai-providers.json must not stop the server: log once, leave the file alone, and let AI routes answer
  // CONFIG_CORRUPT until the user fixes it. Narrow guard: only that typed error is swallowed.
  try {
    loadAiConfig();
  } catch (err) {
    if (err?.code !== 'CONFIG_CORRUPT') throw err;
    console.log(`❌ AI providers unavailable: ${err.message}`);
    return;
  }
  console.log('🤖 AI Provider system initialized');
  // Opt-in only (runtimes.splash.startWithServer); never blocks or fails boot.
  require('./ai/runtimes/splash').autostartSplash().catch((err) => console.log(`⚠️ Splash autostart failed: ${err.message}`));
}

module.exports = {
  initialize,
  getProviders,
  getProvider,
  getPreset,
  getAssignment,
  getReadiness,
  testProvider,
  generate,
  getCooldowns,
  clearCooldown
};
