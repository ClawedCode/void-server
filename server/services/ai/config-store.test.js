const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const store = require('./config-store');

const MASK = '••••••••';
const v1 = () => ({
  activeProvider: 'lmstudio',
  providers: {
    openai: { name: 'OpenAI', type: 'api', enabled: false, endpoint: 'https://api.openai.com/v1', apiKey: 'sk-real', models: { light: 'a', medium: 'b', deep: 'c' }, settings: { temperature: 0.7, max_tokens: 4096 }, timeout: 120000 },
    lmstudio: { name: 'LM Studio', type: 'api', enabled: true, endpoint: 'http://localhost:1234/v1', apiKey: 'lm-studio', models: { light: 'a', medium: 'b', deep: 'c' }, settings: {}, timeout: 300000 },
  },
});

const setup = ({ withTemplates = false } = {}) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aicfg-'));
  fs.writeFileSync(path.join(dataDir, 'ai-providers.json'), JSON.stringify(v1()));
  if (withTemplates) {
    fs.mkdirSync(path.join(dataDir, 'prompts'));
    fs.writeFileSync(path.join(dataDir, 'prompts', 'templates.json'),
      JSON.stringify({ templates: { chat: { provider: { key: 'lmstudio', modelType: 'medium' } }, mine: { provider: { key: 'openai', modelType: 'deep' } } } }));
  }
  return { dataDir };
};

test('first load migrates v1, writes backup and v2 file', () => {
  const o = setup();
  const cfg = store.loadAiConfig(o);
  assert.equal(cfg.version, 2);
  const backup = JSON.parse(fs.readFileSync(path.join(o.dataDir, 'ai-providers.v1.backup.json'), 'utf8'));
  assert.equal(backup.providers.openai.apiKey, 'sk-real');
  assert.equal(JSON.parse(fs.readFileSync(path.join(o.dataDir, 'ai-providers.json'), 'utf8')).version, 2);
  assert.equal(fs.existsSync(path.join(o.dataDir, 'ai-providers.json.tmp')), false);
});

test('load migrates prompt templates in place', () => {
  const o = setup({ withTemplates: true });
  store.loadAiConfig(o);
  const t = JSON.parse(fs.readFileSync(path.join(o.dataDir, 'prompts', 'templates.json'), 'utf8')).templates;
  assert.equal(t.chat.provider, null);
  assert.deepEqual(t.mine.provider, { preset: 'openai', modelType: 'deep' });
});

test('backup is not overwritten by later loads', () => {
  const o = setup();
  store.loadAiConfig(o);
  fs.writeFileSync(path.join(o.dataDir, 'ai-providers.v1.backup.json'), '{"keep":true}');
  store.loadAiConfig(o);
  assert.equal(JSON.parse(fs.readFileSync(path.join(o.dataDir, 'ai-providers.v1.backup.json'), 'utf8')).keep, true);
});

test('missing file seeds from the v2 template', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aicfg-'));
  const cfg = store.loadAiConfig({ dataDir });
  assert.equal(cfg.version, 2);
  assert.ok(cfg.presets['ollama-embed']);
  assert.ok(Object.values(cfg.presets).every((p) => p.enabled === false));
  assert.deepEqual(cfg.assignments, {});
});

test('masked or empty apiKey keeps the stored key', () => {
  const o = setup();
  store.upsertPreset('openai', { apiKey: MASK }, o);
  assert.equal(store.getConfig(o).presets.openai.apiKey, 'sk-real');
  store.upsertPreset('openai', { apiKey: '' }, o);
  assert.equal(store.getConfig(o).presets.openai.apiKey, 'sk-real');
  store.upsertPreset('openai', { apiKey: 'sk-new' }, o);
  assert.equal(store.getConfig(o).presets.openai.apiKey, 'sk-new');
  store.upsertPreset('openai', { apiKey: null }, o);
  assert.equal(store.getConfig(o).presets.openai.apiKey, '');
});

test('returned preset masks the api key', () => {
  const o = setup();
  const r = store.upsertPreset('openai', { name: 'X' }, o);
  assert.equal(r.ok, true);
  assert.equal(r.preset.apiKey, MASK);
});

test('presets have no argv: extraArgs is dropped', () => {
  const o = setup();
  const r = store.upsertPreset('openai', { extraArgs: ['--yolo'], enabled: true }, o);
  assert.equal(r.ok, true);
  const stored = store.getConfig(o).presets.openai;
  assert.equal('extraArgs' in stored, false);
  assert.ok(!(stored.resolved?.args ?? []).includes('--yolo'));
});

test('materialize failure is data; enabling a failing preset is refused', () => {
  const o = setup();
  const r = store.upsertPreset('anthropic', { harness: 'direct', backend: 'anthropic-api', name: 'A', models: {} }, o);
  assert.equal(r.ok, true);
  let stored = store.getConfig(o).presets.anthropic;
  assert.equal(stored.resolved, null);
  assert.equal(stored.materializeError.code, 'CREDENTIAL_REQUIRED');
  const en = store.upsertPreset('anthropic', { enabled: true }, o);
  assert.equal(en.ok, false);
  assert.equal(en.code, 'CREDENTIAL_REQUIRED');
  stored = store.getConfig(o).presets.anthropic;
  assert.equal(stored.enabled, false);
  const ok = store.upsertPreset('anthropic', { apiKey: 'k', enabled: true }, o);
  assert.equal(ok.ok, true);
  assert.equal(store.getConfig(o).presets.anthropic.materializeError, undefined);
  assert.equal(store.getConfig(o).presets.anthropic.resolved.harness, 'direct');
});

test('unknown fields are dropped', () => {
  const o = setup();
  store.upsertPreset('openai', { evil: 1, resolved: { command: 'rm' } }, o);
  const stored = store.getConfig(o).presets.openai;
  assert.equal('evil' in stored, false);
  assert.notEqual(stored.resolved.command, 'rm');
});

test('deletePreset clears assignments pointing at it', () => {
  const o = setup();
  assert.equal(store.getAssignments(o).chat.preset, 'lmstudio');
  store.deletePreset('lmstudio', o);
  assert.equal(store.getAssignments(o).chat, undefined);
  assert.equal(store.getConfig(o).presets.lmstudio, undefined);
});

test('setAssignments validates preset ids', () => {
  const o = setup();
  const bad = store.setAssignments({ chat: { preset: 'nope', tier: 'light' } }, o);
  assert.equal(bad.ok, false);
  const good = store.setAssignments({ chat: { preset: 'openai', tier: 'deep' } }, o);
  assert.equal(good.ok, true);
  assert.deepEqual(store.getAssignments(o).chat, { preset: 'openai', tier: 'deep' });
  store.setAssignments({ chat: null }, o);
  assert.equal(store.getAssignments(o).chat, undefined);
});

test('runtime settings round-trip', () => {
  const o = setup();
  store.setRuntimeSettings('splash', { port: 8123 }, o);
  assert.equal(store.getRuntimeSettings('splash', o).port, 8123);
  assert.equal(store.getRuntimeSettings('splash', o).model, 'inkling2-mini');
});

test('saveAiConfig recomputes resolved from runtimes', () => {
  const o = setup();
  const cfg = store.loadAiConfig(o);
  cfg.presets.cs = { name: 'cs', harness: 'claude', backend: 'splash', enabled: true, models: {} };
  cfg.runtimes.splash.port = 8077;
  store.saveAiConfig(cfg, o);
  assert.equal(store.getConfig(o).presets.cs.resolved.env.ANTHROPIC_BASE_URL, 'http://127.0.0.1:8077');
});

test('a corrupt ai-providers.json throws CONFIG_CORRUPT and is never overwritten', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aicfg-'));
  const file = path.join(dataDir, 'ai-providers.json');
  fs.writeFileSync(file, '{ "version": 2, oops');
  const o = { dataDir };
  const isCorrupt = (err) => err.code === 'CONFIG_CORRUPT' && err.message === 'ai-providers.json is not valid JSON; fix or remove it';
  assert.throws(() => store.getConfig(o), isCorrupt);
  assert.throws(() => store.upsertPreset('x', { harness: 'direct', backend: 'ollama' }, o), isCorrupt);
  assert.throws(() => store.setAssignments({ chat: null }, o), isCorrupt);
  assert.throws(() => store.setRuntimeSettings('splash', { port: 9000 }, o), isCorrupt);
  assert.throws(() => store.deletePreset('x', o), isCorrupt);
  assert.throws(() => store.saveAiConfig({ presets: {} }, o), isCorrupt);
  assert.equal(fs.readFileSync(file, 'utf8'), '{ "version": 2, oops');
  assert.equal(fs.existsSync(path.join(dataDir, 'ai-providers.v1.backup.json')), false);
});

test('R12 on migration: an enabled v1 preset that cannot materialize starts disabled; subscription CLIs keep enabled', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aicfg-'));
  fs.writeFileSync(path.join(dataDir, 'ai-providers.json'), JSON.stringify({
    activeProvider: 'claude',
    providers: {
      anthropic: { name: 'Anthropic', enabled: true, apiKey: '', models: {} },
      claude: { enabled: true, models: { medium: 'sonnet' } },
      'codex-cli': { enabled: false, models: {} },
    },
  }));
  const cfg = store.loadAiConfig({ dataDir });
  assert.equal(cfg.presets.anthropic.enabled, false);
  assert.equal(cfg.presets.claude.enabled, true);
  assert.equal(cfg.presets.codex.enabled, false);
});

test('fallbacks are stored on a preset; deleting a preset removes it from every fallback list', () => {
  const o = setup();
  store.loadAiConfig(o);
  store.upsertPreset('a', { harness: 'direct', backend: 'ollama', models: { medium: 'x' } }, o);
  store.upsertPreset('b', { harness: 'direct', backend: 'ollama', models: { medium: 'y' } }, o);
  store.upsertPreset('c', { harness: 'direct', backend: 'ollama', models: { medium: 'z' }, fallbacks: ['a', 'b'] }, o);
  assert.deepEqual(store.loadAiConfig(o).presets.c.fallbacks, ['a', 'b']);
  assert.equal(store.deletePreset('a', o).ok, true);
  assert.deepEqual(store.loadAiConfig(o).presets.c.fallbacks, ['b']);
});

test('a preset can say its model sees images (vision is a user field)', () => {
  const o = setup();
  store.loadAiConfig(o);
  store.upsertPreset('eyes', { harness: 'direct', backend: 'ollama', models: { medium: 'llava' }, vision: true }, o);
  assert.equal(store.loadAiConfig(o).presets.eyes.vision, true);
  store.upsertPreset('eyes', { vision: false }, o);
  assert.equal(store.loadAiConfig(o).presets.eyes.vision, false);
});

test('embedding sizes are kept per model in ai-providers.json, and null goes back to native', () => {
  const o = setup();
  store.loadAiConfig(o);
  assert.deepEqual(store.getEmbeddingModelSettings(o), {});
  store.setEmbeddingDimensions('nomic-embed-text', 256, o);
  store.setEmbeddingDimensions('mxbai-embed-large', 512, o);
  assert.deepEqual(store.getEmbeddingModelSettings(o), { 'nomic-embed-text': { dimensions: 256 }, 'mxbai-embed-large': { dimensions: 512 } });
  store.setEmbeddingDimensions('nomic-embed-text', null, o);
  const file = JSON.parse(fs.readFileSync(path.join(o.dataDir, 'ai-providers.json'), 'utf8'));
  assert.deepEqual(file.embeddingModels, { 'mxbai-embed-large': { dimensions: 512 } });
  assert.equal(file.version, 2, 'the rest of the file is kept');
});
