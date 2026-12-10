// Backend catalog: where the model runs. Read-only, shipped with the code.
// Static cloud model ids are the best-known current ids (not verified online).
const deepFreeze = (o) => {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    Object.values(o).forEach(deepFreeze);
  }
  return o;
};

const BACKENDS = deepFreeze([
  {
    id: 'splash', label: 'Splash (local)', family: 'local',
    wire: ['openai', 'anthropic'], defaultEndpoint: 'http://127.0.0.1:8001',
    openaiPath: '/v1', runtimeId: 'splash', credential: { placeholder: 'splash' },
    catalog: 'probe', embeddings: false,
  },
  {
    id: 'ollama', label: 'Ollama (local)', family: 'local',
    wire: ['openai', 'anthropic'], defaultEndpoint: 'http://127.0.0.1:11434',
    openaiPath: '/v1', runtimeId: 'ollama', envOverride: 'OLLAMA_URL',
    credential: { placeholder: 'ollama' }, catalog: 'probe', embeddings: true,
  },
  {
    id: 'anthropic-api', label: 'Anthropic API', family: 'api',
    wire: ['anthropic'], defaultEndpoint: 'https://api.anthropic.com/v1',
    credential: { required: true, keyUrl: 'https://console.anthropic.com/' },
    catalog: 'static', embeddings: false,
    models: { light: 'claude-haiku-5-5', medium: 'claude-sonnet-5-5', deep: 'claude-opus-5-5' },
  },
  {
    id: 'openai-api', label: 'OpenAI API', family: 'api',
    wire: ['openai'], defaultEndpoint: 'https://api.openai.com/v1',
    credential: { required: true, keyUrl: 'https://platform.openai.com/api-keys' },
    catalog: 'static', embeddings: false,
    models: { light: 'gpt-4o-mini', medium: 'gpt-4o', deep: 'gpt-4o' },
  },
  {
    id: 'gemini-api', label: 'Gemini API', family: 'api',
    wire: ['gemini'], defaultEndpoint: 'https://generativelanguage.googleapis.com/v1beta',
    credential: { required: true, keyUrl: 'https://aistudio.google.com/apikey' },
    catalog: 'static', embeddings: false,
    models: { light: 'gemini-1.5-flash', medium: 'gemini-1.5-pro', deep: 'gemini-1.5-pro' },
  },
  {
    id: 'openai-compatible', label: 'OpenAI-compatible server', family: 'api',
    wire: ['openai'], defaultEndpoint: null,
    credential: { required: false }, catalog: 'probe', embeddings: false,
  },
  {
    id: 'claude-subscription', label: 'Claude subscription', family: 'subscription',
    harnessOnly: 'claude', wire: ['anthropic'], embeddings: false,
  },
  {
    id: 'antigravity-subscription', label: 'Antigravity subscription', family: 'subscription',
    harnessOnly: 'antigravity', wire: [], embeddings: false,
  },
  {
    id: 'codex-subscription', label: 'Codex subscription', family: 'subscription',
    harnessOnly: 'codex', wire: ['openai'], embeddings: false,
  },
]);

const backendById = (id) => BACKENDS.find((b) => b.id === id) || null;

module.exports = { BACKENDS, backendById };
