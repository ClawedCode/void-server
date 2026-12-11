// Backend catalog: where the model runs. Read-only, shipped with the code.
// Static cloud model ids were checked against the providers' model docs.
// Gemini lists no stable Pro model, so its deep tier uses the newest stable Flash.
// vision: true when every model the backend serves accepts images, false when none do, and 'per-model' when it
// depends on the model, in which case the preset's own `vision: true` says its models can see (see vision.js).
const { deepFreeze } = require('./freeze');

const BACKENDS = deepFreeze([
  {
    id: 'splash', label: 'Splash (local)', family: 'local',
    wire: ['openai', 'anthropic'], defaultEndpoint: 'http://127.0.0.1:8001',
    openaiPath: '/v1', runtimeId: 'splash', credential: { placeholder: 'splash' },
    catalog: 'probe', embeddings: false, vision: 'per-model',
  },
  {
    id: 'ollama', label: 'Ollama (local)', family: 'local',
    wire: ['openai', 'anthropic'], defaultEndpoint: 'http://127.0.0.1:11434',
    openaiPath: '/v1', runtimeId: 'ollama', envOverride: 'OLLAMA_URL',
    credential: { placeholder: 'ollama' }, catalog: 'probe', embeddings: true, vision: 'per-model',
  },
  {
    id: 'anthropic-api', label: 'Anthropic API', family: 'api',
    wire: ['anthropic'], defaultEndpoint: 'https://api.anthropic.com/v1',
    credential: { required: true, keyUrl: 'https://console.anthropic.com/' },
    catalog: 'static', embeddings: false, vision: true,
    models: { light: 'claude-haiku-5-5', medium: 'claude-sonnet-5-5', deep: 'claude-opus-5-5' },
  },
  {
    id: 'openai-api', label: 'OpenAI API', family: 'api',
    wire: ['openai'], defaultEndpoint: 'https://api.openai.com/v1',
    credential: { required: true, keyUrl: 'https://platform.openai.com/api-keys' },
    catalog: 'static', embeddings: false, vision: true,
    models: { light: 'gpt-6-luna', medium: 'gpt-6.2-sol', deep: 'gpt-6.2-astra' },
  },
  {
    id: 'gemini-api', label: 'Gemini API', family: 'api',
    wire: ['gemini'], defaultEndpoint: 'https://generativelanguage.googleapis.com/v1beta',
    credential: { required: true, keyUrl: 'https://aistudio.google.com/apikey' },
    catalog: 'static', embeddings: false, vision: true,
    models: { light: 'gemini-3.5-flash-lite', medium: 'gemini-3.6-flash', deep: 'gemini-3.8-flash' },
  },
  {
    id: 'openai-compatible', label: 'OpenAI-compatible server', family: 'api',
    wire: ['openai'], defaultEndpoint: null,
    credential: { required: false }, catalog: 'probe', embeddings: false, vision: 'per-model',
  },
  {
    // NVIDIA's hosted inference API speaks the OpenAI wire; its catalog mixes text-only and vision models.
    id: 'nvidia-nim', label: 'NVIDIA NIM', family: 'api',
    wire: ['openai'], defaultEndpoint: 'https://integrate.api.nvidia.com/v1',
    credential: { required: true, keyUrl: 'https://build.nvidia.com/' },
    catalog: 'probe', embeddings: false, vision: 'per-model',
  },
  {
    id: 'claude-subscription', label: 'Claude subscription', family: 'subscription',
    harnessOnly: 'claude', wire: ['anthropic'], embeddings: false, vision: true,
  },
  {
    id: 'antigravity-subscription', label: 'Antigravity subscription', family: 'subscription',
    harnessOnly: 'antigravity', wire: [], embeddings: false, vision: false,
  },
  {
    id: 'codex-subscription', label: 'Codex subscription', family: 'subscription',
    harnessOnly: 'codex', wire: ['openai'], embeddings: false, vision: true,
  },
  {
    // OpenCode's own provider setup (`opencode auth login`, its config file); models are `provider/model`.
    id: 'opencode-account', label: 'OpenCode (its own providers)', family: 'subscription',
    harnessOnly: 'opencode', wire: [], embeddings: false, vision: 'per-model',
  },
]);

const backendById = (id) => BACKENDS.find((b) => b.id === id) || null;

module.exports = { BACKENDS, backendById };
