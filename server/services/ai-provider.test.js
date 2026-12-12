const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const cfg = { presets: {}, assignments: {}, runtimes: {} };
const storeFile = require.resolve(path.join(__dirname, './ai/config-store.js'));
require.cache[storeFile] = {
  id: storeFile, filename: storeFile, loaded: true,
  exports: { MASK: '••••••••', loadAiConfig: () => cfg, getConfig: () => cfg, getAssignments: () => cfg.assignments }
};
const aiProvider = require('./ai-provider');

test('a preset added after initialize is served with its current endpoint and model', () => {
  aiProvider.initialize();
  assert.equal(aiProvider.getProvider('late'), undefined);
  cfg.presets.late = {
    enabled: true, harness: 'direct', backend: 'openai-api', apiKey: 'k', models: { medium: 'm1' },
    resolved: { wire: 'openai', endpoint: 'http://one/v1' }
  };
  assert.equal(aiProvider.getProvider('late').endpoint, 'http://one/v1');
  cfg.presets.late = { ...cfg.presets.late, models: { medium: 'm2' }, resolved: { wire: 'openai', endpoint: 'http://two/v1' } };
  const p = aiProvider.getProvider('late');
  assert.equal(p.endpoint, 'http://two/v1');
  assert.equal(p.config.models.medium, 'm2');
});

test('disabled preset has no provider', () => {
  cfg.presets.late = { ...cfg.presets.late, enabled: false };
  assert.equal(aiProvider.getProvider('late'), undefined);
});

test('generate (plugins) fails clearly with no chat assignment', async () => {
  cfg.assignments = {};
  const result = await aiProvider.generate('hi');
  assert.equal(result.success, false);
  assert.match(result.error, /No AI preset is assigned to chat/);
});

test('generate (plugins) refuses a not-ready chat preset instead of using another', async () => {
  cfg.presets.other = {
    enabled: true, harness: 'direct', backend: 'openai-api', apiKey: 'k', models: { medium: 'm' },
    resolved: { wire: 'openai', endpoint: 'http://other/v1' }
  };
  cfg.assignments = { chat: { preset: 'missing', tier: 'medium' } };
  const result = await aiProvider.generate('hi');
  assert.equal(result.success, false);
  assert.match(result.error, /missing/);
});

// ---- The choke point: every generate() goes through the call chain and is recorded exactly once ----

const http = require('../lib/http-client');
const { ledger } = require('./ai/usage-ledger');
const { cooldowns } = require('./ai/cooldowns');
const OllamaProvider = require('./providers/ollama-provider');

// Stubs the HTTP client and the ledger for one test; returns the recorded lines and requests.
const stubWire = (t, replyFor) => {
  const saved = { post: http.post, get: http.get, record: ledger.record };
  const lines = [];
  const requests = [];
  http.post = async (url, opts) => { requests.push({ url, body: opts.body }); return replyFor(url, opts); };
  http.get = async (url) => { requests.push({ url }); return { ok: false, status: 404, headers: {}, data: {} }; };
  ledger.record = async (line) => { lines.push(line); };
  t.after(() => { Object.assign(http, { post: saved.post, get: saved.get }); ledger.record = saved.record; });
  return { lines, requests };
};

const openaiPreset = (extra = {}) => ({
  enabled: true, harness: 'direct', backend: 'openai-api', apiKey: 'k', models: { medium: 'gpt-x' },
  resolved: { wire: 'openai', endpoint: 'http://cloud/v1' }, ...extra,
});
const openaiOk = (content) => ({ ok: true, status: 200, headers: {}, data: { choices: [{ message: { content }, finish_reason: 'stop' }], usage: { prompt_tokens: 11, completion_tokens: 4 } } });

test('an Ollama preset on the built-in client generates through the native Ollama provider', () => {
  cfg.presets.local = { enabled: true, harness: 'direct', backend: 'ollama', models: { medium: 'qwen3' }, resolved: { wire: 'openai', endpoint: 'http://127.0.0.1:11434/v1' } };
  const p = aiProvider.getProvider('local');
  assert.ok(p instanceof OllamaProvider);
  assert.equal(p.nativeEndpoint, 'http://127.0.0.1:11434');
});

test('getProvider().generate records exactly one usage line, strips reasoning and never records text', async (t) => {
  const { lines } = stubWire(t, () => openaiOk('<think>secret reasoning</think>The ANSWER'));
  cfg.presets.cloud = openaiPreset();
  const r = await aiProvider.getProvider('cloud').generate('The PROMPT', { modelType: 'medium', feature: 'chat', systemPrompt: 'The SYSTEM' });
  assert.equal(r.success, true);
  assert.equal(r.content, 'The ANSWER');
  assert.equal(r.servedBy, 'cloud');
  assert.equal(lines.length, 1);
  assert.equal(lines[0].preset, 'cloud');
  assert.equal(lines[0].feature, 'chat');
  assert.equal(lines[0].inputTokens, 11);
  assert.equal(lines[0].outputTokens, 4);
  const text = JSON.stringify(lines);
  for (const word of ['PROMPT', 'SYSTEM', 'ANSWER', 'reasoning']) assert.ok(!text.includes(word), word);
});

test('testProvider records one line tagged test, never falls back, and reports the error kind', async (t) => {
  const { lines, requests } = stubWire(t, (url) => (url.startsWith('http://anthropic')
    ? { ok: false, status: 401, headers: {}, data: { error: { type: 'authentication_error', message: 'invalid x-api-key' } } }
    : openaiOk('fallback answer')));
  cfg.presets.claude = {
    enabled: true, harness: 'direct', backend: 'anthropic-api', apiKey: 'k', models: { medium: 'c', light: 'c' },
    resolved: { wire: 'anthropic', endpoint: 'http://anthropic/v1' }, fallbacks: ['cloud'],
  };
  cfg.presets.cloud = openaiPreset();
  const r = await aiProvider.testProvider('claude');
  assert.equal(r.success, false);
  assert.equal(r.kind, 'auth');
  assert.equal(lines.length, 1);
  assert.equal(lines[0].feature, 'test');
  assert.ok(requests.every((q) => q.url.startsWith('http://anthropic')));
});

test('plugin generate tags the plugin, and a configured fallback answers a rate-limited preset', async (t) => {
  const { lines } = stubWire(t, (url) => (url.startsWith('http://limited')
    ? { ok: false, status: 429, headers: { 'retry-after': '3600' }, data: { error: { message: 'Rate limit reached', code: 'rate_limit_exceeded' } } }
    : openaiOk('from fallback')));
  cfg.presets.limited = openaiPreset({ resolved: { wire: 'openai', endpoint: 'http://limited/v1' }, fallbacks: ['cloud'] });
  cfg.presets.cloud = openaiPreset();
  cfg.assignments = { chat: { preset: 'limited', tier: 'medium' } };
  t.after(() => cooldowns.clear('limited'));
  const r = await aiProvider.generate('hi', { feature: 'plugin', plugin: 'void-plugin-demo' });
  assert.equal(r.success, true);
  assert.equal(r.content, 'from fallback');
  assert.equal(r.servedBy, 'cloud');
  assert.equal(r.fallbackFrom, 'limited');
  assert.equal(lines.length, 1);
  assert.deepEqual([lines[0].preset, lines[0].fallbackFrom, lines[0].plugin, lines[0].feature], ['cloud', 'limited', 'void-plugin-demo', 'plugin']);
  const cd = aiProvider.getCooldowns().find((c) => c.presetId === 'limited');
  assert.equal(cd.kind, 'rate-limit');
  assert.ok(cd.remainingMs > 3500000);
});

test('generate with options.preset uses that preset, not the chat assignment, and checks it is ready', async (t) => {
  const { lines, requests } = stubWire(t, () => openaiOk('picked'));
  cfg.presets.cloud = openaiPreset();
  cfg.presets.eyes = openaiPreset({ resolved: { wire: 'openai', endpoint: 'http://eyes/v1' } });
  cfg.assignments = { chat: { preset: 'cloud', tier: 'deep' } };
  const r = await aiProvider.generate('hi', { preset: 'eyes', feature: 'media' });
  assert.equal(r.success, true);
  assert.equal(r.servedBy, 'eyes');
  assert.ok(requests.every((q) => q.url.startsWith('http://eyes')));
  assert.equal(lines[0].feature, 'media');

  const missing = await aiProvider.generate('hi', { preset: 'nope' });
  assert.equal(missing.success, false);
  assert.match(missing.error, /nope/);
});
