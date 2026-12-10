const test = require('node:test');
const assert = require('node:assert/strict');
const { migrateConfig, migrateTemplates, isCurrent } = require('./migrate');

// Inlined v1 fixture (shape of the original shipped data_template/ai-providers.json).
const v1 = () => ({
  activeProvider: 'lmstudio',
  providers: {
    openai: {
      name: 'OpenAI', type: 'api', enabled: false, endpoint: 'https://api.openai.com/v1', apiKey: 'sk-real',
      models: { light: 'gpt-4o-mini', medium: 'gpt-4o', deep: 'gpt-4o' },
      settings: { temperature: 0.7, max_tokens: 4096 }, timeout: 120000,
    },
    anthropic: {
      name: 'Anthropic API', type: 'api', enabled: false, endpoint: 'https://api.anthropic.com/v1', apiKey: '',
      models: { light: 'claude-haiku-4-20250514', medium: 'claude-sonnet-4-20250514', deep: 'claude-opus-4-20250514' },
      settings: { temperature: 0.7, max_tokens: 4096 }, timeout: 120000,
    },
    gemini: {
      name: 'Gemini API', type: 'api', enabled: false, endpoint: 'https://generativelanguage.googleapis.com/v1beta', apiKey: '',
      models: { light: 'gemini-1.5-flash', medium: 'gemini-1.5-pro', deep: 'gemini-1.5-pro' },
      settings: { temperature: 0.7, max_tokens: 2048 }, timeout: 120000,
    },
    lmstudio: {
      name: 'LM Studio', type: 'api', enabled: true, endpoint: 'http://localhost:1234/v1', apiKey: 'lm-studio',
      models: { light: 'lmstudio-community/Llama-3.2-3B-Instruct-GGUF', medium: 'lmstudio-community/Qwen2.5-14B-Instruct-GGUF', deep: 'openai/gpt-oss-20b' },
      settings: { temperature: 0.8, max_tokens: 8192 }, timeout: 300000,
    },
    ollama: {
      name: 'Ollama', type: 'api', enabled: false, endpoint: 'http://localhost:11434/v1', apiKey: 'ollama',
      models: { light: 'llama3.2:3b', medium: 'llama3.2:8b', deep: 'llama3.1:70b' },
      settings: { temperature: 0.7, max_tokens: 8192 }, timeout: 300000,
    },
    'gemini-cli': { enabled: true, models: { medium: 'gemini-2.5-pro' } },
  },
});
const env = {};

test('migrates v1 providers to v2 presets', () => {
  const v2 = migrateConfig(v1(), { env });
  assert.equal(v2.version, 2);
  assert.equal(v2.presets.openai.apiKey, 'sk-real');
  assert.equal(v2.presets.openai.harness, 'direct');
  assert.equal(v2.presets.openai.backend, 'openai-api');
  assert.equal(v2.presets.anthropic.backend, 'anthropic-api');
  assert.equal(v2.presets.gemini.backend, 'gemini-api');
  assert.equal(v2.presets.ollama.backend, 'ollama');
  const lm = v2.presets.lmstudio;
  assert.equal(lm.backend, 'openai-compatible');
  assert.equal(lm.endpoint, 'http://localhost:1234/v1');
  assert.equal(lm.enabled, true);
  assert.equal(lm.name, 'LM Studio (custom endpoint)');
  assert.equal(v2.presets.antigravity.harness, 'antigravity');
  assert.equal(v2.presets.antigravity.backend, 'antigravity-subscription');
  assert.equal(v2.presets.antigravity.enabled, false);
});

test('maps active provider and embeddings to assignments', () => {
  const v2 = migrateConfig(v1(), { env });
  assert.deepEqual(v2.assignments.chat, { preset: 'lmstudio', tier: 'medium' });
  const emb = v2.assignments.embeddings;
  assert.equal(v2.presets[emb.preset].backend, 'ollama');
  assert.equal(emb.model, 'nomic-embed-text');
  const custom = migrateConfig(v1(), { env: { OLLAMA_EMBEDDING_MODEL: 'mxbai' } });
  assert.equal(custom.assignments.embeddings.model, 'mxbai');
});

test('migration is idempotent and isCurrent detects v2', () => {
  const once = migrateConfig(v1(), { env });
  assert.deepEqual(migrateConfig(once, { env }), once);
  assert.equal(isCurrent(once), true);
  assert.equal(isCurrent(v1()), false);
  assert.equal(isCurrent(null), false);
});

test('does not mutate its input', () => {
  const input = v1();
  const snapshot = JSON.stringify(input);
  migrateConfig(input, { env });
  assert.equal(JSON.stringify(input), snapshot);
});

const tpl = (key) => ({ provider: key ? { key, modelType: 'medium' } : null });
const templates = () => ({ templates: { chat: tpl('lmstudio'), clawedegregore: tpl('lmstudio'), mine: tpl('openai'), ghost: tpl('nope') } });

test('migrates template provider pins', () => {
  const out = migrateTemplates(templates(), ['openai', 'lmstudio']);
  assert.equal(out.templates.chat.provider, null);
  assert.equal(out.templates.clawedegregore.provider, null);
  assert.deepEqual(out.templates.mine.provider, { preset: 'openai', modelType: 'medium' });
  assert.equal(out.templates.ghost.provider, null);
  assert.deepEqual(migrateTemplates(out, ['openai']), out);
});

test('user template pinned to lmstudio keeps its pin', () => {
  const out = migrateTemplates({ templates: { mine: tpl('lmstudio') } });
  assert.deepEqual(out.templates.mine.provider, { preset: 'lmstudio', modelType: 'medium' });
});

test('R34: a non-default v1 Ollama endpoint moves to the runtime without /v1; the preset endpoint stays null', () => {
  const input = v1();
  input.providers.ollama.endpoint = 'http://gpu-box.lan:11434/v1/';
  const v2 = migrateConfig(input, { env });
  assert.equal(v2.runtimes.ollama.endpoint, 'http://gpu-box.lan:11434');
  assert.equal(v2.presets.ollama.endpoint, null);
});

test('R34: the default v1 Ollama endpoint leaves the runtime endpoint unset', () => {
  const v2 = migrateConfig(v1(), { env });
  assert.equal(v2.runtimes.ollama.endpoint, null);
  assert.equal(v2.presets.ollama.endpoint, null);
});

test('claude and codex keep their v1 enabled state; gemini-cli (Antigravity) starts disabled', () => {
  const input = v1();
  input.providers.claude = { enabled: true, models: { medium: 'sonnet' } };
  input.providers['codex-cli'] = { enabled: true, models: {} };
  let v2 = migrateConfig(input, { env });
  assert.equal(v2.presets.claude.enabled, true);
  assert.equal(v2.presets.codex.enabled, true);
  assert.equal(v2.presets.antigravity.enabled, false);
  input.providers.claude.enabled = false;
  v2 = migrateConfig(input, { env });
  assert.equal(v2.presets.claude.enabled, false);
});
