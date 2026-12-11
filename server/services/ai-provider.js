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
  const ProviderClass = WIRE_CLASSES[preset.resolved?.wire];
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
function providerFor(presetId) {
  const cfg = getConfig();
  const preset = Object.hasOwn(cfg.presets, presetId) ? cfg.presets[presetId] : undefined;
  if (!preset || !preset.enabled || !preset.resolved) return undefined;
  return guardOutbound(buildProvider(presetId, preset, cfg.runtimes)) || undefined;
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

function getProvider(presetId) {
  return providerFor(presetId);
}

async function getReadiness(presetId) {
  const cfg = getConfig();
  const preset = Object.hasOwn(cfg.presets, presetId) ? cfg.presets[presetId] : undefined;
  if (!preset) {
    return { ready: false, checks: [], reason: `Preset "${presetId}" not found`, fix: { kind: 'openSettings' } };
  }
  return presetReadiness(preset, { ...getStatusSources(), runtimes: cfg.runtimes });
}

async function testProvider(presetId) {
  const provider = providerFor(presetId);
  if (!provider) {
    return { success: false, error: `Preset "${presetId}" not registered (may be disabled)` };
  }
  return provider.testConnection();
}

// Generates with the chat assignment, for plugins (services/plugin-ai.js). Like chat, a missing or not-ready
// preset is a failure: never another preset. The caller's modelType (tier) wins over the assignment's tier.
async function generate(prompt, options = {}) {
  const presetId = getAssignment('chat')?.preset;
  if (!presetId) return { success: false, error: 'No AI preset is assigned to chat. Choose one in Settings ▸ AI' };
  const readiness = await getReadiness(presetId);
  if (!readiness.ready) return { success: false, error: `Preset "${presetId}" is not ready: ${readiness.reason}` };
  const provider = providerFor(presetId);
  if (!provider) return { success: false, error: `Preset "${presetId}" is not available` };
  return provider.generate(prompt, { ...options, modelType: options.modelType || getAssignment('chat').tier || 'medium' });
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
  generate
};
