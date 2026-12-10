// Pure v1 -> v2 migration for data/ai-providers.json and prompt template pins.
const { EMBED_PRESET_ID } = require('./constants');
const DEFAULT_EMBED_MODEL = 'nomic-embed-text';
const SHIPPED_TEMPLATE_IDS = ['chat', 'clawedegregore'];
const OLD_SHIPPED_PIN = 'lmstudio';

const DEFAULT_RUNTIMES = {
  splash: { model: 'inkling2-mini', context: null, port: 8001, startWithServer: false },
  ollama: { endpoint: null },
};

// v1 key -> [v2 preset id, harness, backend]
const DIRECT_MAP = {
  openai: ['openai', 'direct', 'openai-api'],
  anthropic: ['anthropic', 'direct', 'anthropic-api'],
  gemini: ['gemini', 'direct', 'gemini-api'],
  ollama: ['ollama', 'direct', 'ollama'],
  lmstudio: ['lmstudio', 'direct', 'openai-compatible'],
};
// v1 key -> [v2 preset id, harness, backend, label, keepEnabled]. gemini-cli moves to a different CLI (Antigravity),
// which needs a fresh sign-in, so it starts disabled. claude and codex keep the user's v1 choice.
const SUBSCRIPTION_MAP = {
  'gemini-cli': ['antigravity', 'antigravity', 'antigravity-subscription', 'Antigravity', false],
  claude: ['claude', 'claude', 'claude-subscription', 'Claude Code', true],
  'codex-cli': ['codex', 'codex', 'codex-subscription', 'Codex', true],
};
const ID_REMAP = { 'gemini-cli': 'antigravity', 'codex-cli': 'codex' };

const OLLAMA_DEFAULT_ENDPOINTS = ['http://localhost:11434/v1', 'http://127.0.0.1:11434/v1'];

const clone = (o) => JSON.parse(JSON.stringify(o));
const isCurrent = (cfg) => cfg?.version === 2;

const directPreset = (v1key, old, harness, backend) => {
  const preset = {
    name: old.name || v1key,
    harness,
    backend,
    enabled: old.enabled === true,
    models: clone(old.models || {}),
    settings: clone(old.settings || {}),
    timeout: old.timeout ?? 120000,
    endpoint: old.endpoint || null,
    apiKey: old.apiKey || '',
  };
  if (v1key === 'lmstudio') {
    preset.name = 'LM Studio (custom endpoint)';
    preset.endpoint = old.endpoint || 'http://localhost:1234/v1';
  }
  if (v1key === 'ollama') {
    // Local placeholders are not secrets. The endpoint belongs to the runtime (see ollamaRuntimeEndpoint), so the
    // preset defers to it.
    preset.endpoint = null;
    if (preset.apiKey === 'ollama') preset.apiKey = '';
  }
  return preset;
};

// A non-default v1 Ollama endpoint (a remote Ollama) becomes the runtime endpoint, without /v1, so status, pulls,
// embeddings and readiness all point at it.
const ollamaRuntimeEndpoint = (old) => {
  const endpoint = typeof old?.endpoint === 'string' ? old.endpoint.trim() : '';
  if (!endpoint || OLLAMA_DEFAULT_ENDPOINTS.includes(endpoint)) return null;
  return endpoint.replace(/\/+$/, '').replace(/\/v1$/, '');
};

const subscriptionPreset = (old, harness, backend, label, keepEnabled) => ({
  name: `${label} (subscription)`,
  harness,
  backend,
  enabled: keepEnabled && old.enabled === true,
  models: clone(old.models || {}),
  settings: {},
  timeout: old.timeout ?? 300000,
  endpoint: null,
  apiKey: '',
});

const embedPreset = (model) => ({
  name: 'Ollama embeddings',
  harness: 'direct',
  backend: 'ollama',
  enabled: true,
  models: { light: model, medium: model, deep: model },
  settings: {},
  timeout: 120000,
  endpoint: null,
  apiKey: '',
});

const migrateConfig = (v1, { env = process.env } = {}) => {
  if (isCurrent(v1)) return v1;
  const providers = v1?.providers || {};
  const presets = {};
  for (const [key, [id, harness, backend]] of Object.entries(DIRECT_MAP)) {
    if (providers[key]) presets[id] = directPreset(key, providers[key], harness, backend);
  }
  for (const [key, [id, harness, backend, label, keepEnabled]] of Object.entries(SUBSCRIPTION_MAP)) {
    if (providers[key]) presets[id] = subscriptionPreset(providers[key], harness, backend, label, keepEnabled);
  }

  const embedModel = env.OLLAMA_EMBEDDING_MODEL || DEFAULT_EMBED_MODEL;
  presets[EMBED_PRESET_ID] = embedPreset(embedModel);

  const assignments = {};
  const active = ID_REMAP[v1?.activeProvider] || v1?.activeProvider;
  if (active && presets[active]) assignments.chat = { preset: active, tier: 'medium' };
  assignments.embeddings = { preset: EMBED_PRESET_ID, model: embedModel };

  const runtimes = clone(DEFAULT_RUNTIMES);
  const ollamaEndpoint = ollamaRuntimeEndpoint(providers.ollama);
  if (ollamaEndpoint) runtimes.ollama.endpoint = ollamaEndpoint;

  return { version: 2, presets, assignments, runtimes };
};

// Rename provider.key -> provider.preset. Unknown presets and the old shipped default pin on
// shipped templates fall through to the chat assignment (provider: null).
const migrateTemplates = (templatesJson, presetIds) => {
  const out = clone(templatesJson || {});
  for (const [id, t] of Object.entries(out.templates || {})) {
    if (!t?.provider || !('key' in t.provider)) continue;
    const key = ID_REMAP[t.provider.key] || t.provider.key;
    const known = !presetIds || presetIds.includes(key);
    const oldDefault = SHIPPED_TEMPLATE_IDS.includes(id) && key === OLD_SHIPPED_PIN;
    t.provider = known && !oldDefault ? { preset: key, modelType: t.provider.modelType || 'medium' } : null;
  }
  return out;
};

module.exports = { migrateConfig, migrateTemplates, isCurrent, DEFAULT_RUNTIMES, EMBED_PRESET_ID };
