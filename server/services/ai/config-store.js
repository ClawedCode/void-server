// Persists data/ai-providers.json (v2): presets, assignments, runtimes and per-model embedding settings
// (embeddingModels). Migrates v1 on load.
const fs = require('fs');
const path = require('path');
const { materialize } = require('./materialize');
const { migrateConfig, migrateTemplates, isCurrent, DEFAULT_RUNTIMES } = require('./migrate');

const { DATA_DIR: DEFAULT_DATA_DIR } = require('../../utils/data-dir');
const { writeJsonAtomicSync } = require('../../lib/atomic-json');
const { registerSecret } = require('../../lib/scrub');
const TEMPLATE_FILE = path.resolve(__dirname, '../../../data_template/ai-providers.json');
const MASK = '••••••••';
const SECRET = { mode: 0o600 };
// The only fields a user owns on a preset; everything else (extraArgs, resolved, ...) is dropped.
const USER_FIELDS = ['name', 'harness', 'backend', 'enabled', 'models', 'settings', 'timeout', 'endpoint', 'apiKey', 'fallbacks', 'vision'];

const dirOf = (opts) => opts?.dataDir || DEFAULT_DATA_DIR;
const configPath = (opts) => path.join(dirOf(opts), 'ai-providers.json');
const backupPath = (opts) => path.join(dirOf(opts), 'ai-providers.v1.backup.json');
const templatesPath = (opts) => path.join(dirOf(opts), 'prompts', 'templates.json');

const readJson = (file) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null);

const CORRUPT_MESSAGE = 'ai-providers.json is not valid JSON; fix or remove it';

class ConfigCorruptError extends Error {
  constructor() {
    super(CORRUPT_MESSAGE);
    this.code = 'CONFIG_CORRUPT';
  }
}

// The user's config file: null when absent, a typed CONFIG_CORRUPT error when unparseable. Nothing ever writes over a
// corrupt file (every write path loads first), so the user can repair it by hand.
const readConfigFile = (file) => {
  if (!fs.existsSync(file)) return null;
  const text = fs.readFileSync(file, 'utf8');
  // Narrow guard: JSON.parse is the only way to tell a corrupt file apart; rethrow as a typed error.
  try {
    return JSON.parse(text);
  } catch {
    throw new ConfigCorruptError();
  }
};

const writeAtomic = writeJsonAtomicSync;

// Derive `resolved` / `materializeError` for every preset. A failure is data, not an error.
const recompute = (cfg) => {
  for (const preset of Object.values(cfg.presets)) {
    registerSecret(preset.apiKey); // loaded keys are scrubbed from logs, errors and prompts
    const r = materialize(preset, { runtimes: cfg.runtimes });
    if (r.ok) {
      preset.resolved = r.resolved;
      delete preset.materializeError;
    } else {
      preset.resolved = null;
      preset.materializeError = { code: r.code, error: r.error };
    }
  }
  return cfg;
};

const normalize = (cfg) => ({
  ...cfg,
  presets: cfg.presets || {},
  assignments: cfg.assignments || {},
  runtimes: { ...DEFAULT_RUNTIMES, ...cfg.runtimes },
});

const saveAiConfig = (cfg, opts) => {
  readConfigFile(configPath(opts)); // throws CONFIG_CORRUPT instead of overwriting a file the user must repair
  const next = recompute(normalize(cfg));
  writeAtomic(configPath(opts), next, SECRET); // preset API keys: owner-only
  return next;
};

const migrateTemplateFile = (cfg, opts) => {
  const file = templatesPath(opts);
  const current = readJson(file);
  if (!current) return;
  const migrated = migrateTemplates(current, Object.keys(cfg.presets));
  if (JSON.stringify(migrated) !== JSON.stringify(current)) writeAtomic(file, migrated);
};

// R12 on migration: a migrated preset that can't materialize (e.g. enabled with no API key) starts disabled.
const disableBroken = (cfg) => {
  for (const preset of Object.values(cfg.presets)) {
    if (preset.enabled && !materialize(preset, { runtimes: cfg.runtimes }).ok) preset.enabled = false;
  }
  return cfg;
};

const loadAiConfig = (opts) => {
  const file = configPath(opts);
  const raw = readConfigFile(file) || readJson(TEMPLATE_FILE) || { version: 2, presets: {}, assignments: {}, runtimes: {} };
  if (isCurrent(raw) && fs.existsSync(file)) {
    const cfg = recompute(normalize(raw));
    migrateTemplateFile(cfg, opts);
    return cfg;
  }
  if (!isCurrent(raw) && !fs.existsSync(backupPath(opts))) {
    fs.copyFileSync(file, backupPath(opts));
    fs.chmodSync(backupPath(opts), SECRET.mode);
    console.log('🤖 Backed up v1 ai-providers.json before migrating to v2');
  }
  const cfg = saveAiConfig(disableBroken(normalize(migrateConfig(raw))), opts);
  migrateTemplateFile(cfg, opts);
  return cfg;
};

const getConfig = (opts) => loadAiConfig(opts);

const maskPreset = (preset) => ({ ...preset, apiKey: preset.apiKey ? MASK : '' });

const upsertPreset = (id, input = {}, opts) => {
  const cfg = loadAiConfig(opts);
  const existing = (Object.hasOwn(cfg.presets, id) && cfg.presets[id]) || { enabled: false, models: {}, settings: {}, endpoint: null, apiKey: '' };
  const next = { ...existing };
  for (const field of USER_FIELDS) {
    if (field in input) next[field] = input[field];
  }
  // null clears the key; absent, '' and the mask keep it.
  if (input.apiKey === null) next.apiKey = '';
  else if (!('apiKey' in input) || input.apiKey === '' || input.apiKey === MASK) next.apiKey = existing.apiKey || '';
  const wantsEnabled = next.enabled === true;

  const result = materialize(next, { runtimes: cfg.runtimes });
  const blocked = !result.ok && (wantsEnabled || result.code === 'UNSAFE_ARGS');
  if (blocked) next.enabled = false;

  cfg.presets[id] = next;
  const saved = saveAiConfig(cfg, opts);
  if (blocked) return { ok: false, code: result.code, error: result.error, preset: maskPreset(saved.presets[id]) };
  return { ok: true, preset: maskPreset(saved.presets[id]) };
};

const deletePreset = (id, opts) => {
  const cfg = loadAiConfig(opts);
  if (!Object.hasOwn(cfg.presets, id)) return { ok: false, code: 'NOT_FOUND', error: `Unknown preset: ${id}` };
  delete cfg.presets[id];
  for (const [slot, a] of Object.entries(cfg.assignments)) {
    if (a?.preset === id) delete cfg.assignments[slot];
  }
  for (const preset of Object.values(cfg.presets)) {
    if (Array.isArray(preset.fallbacks)) preset.fallbacks = preset.fallbacks.filter((f) => f !== id);
  }
  saveAiConfig(cfg, opts);
  return { ok: true };
};

const getAssignments = (opts) => loadAiConfig(opts).assignments;

// patch: { chat: {preset, tier}, embeddings: {preset, model} }; a null value clears the slot.
const setAssignments = (patch = {}, opts) => {
  const cfg = loadAiConfig(opts);
  for (const a of Object.values(patch)) {
    if (a && !Object.hasOwn(cfg.presets, a.preset)) {
      return { ok: false, code: 'UNKNOWN_PRESET', error: `Unknown preset: ${a.preset}` };
    }
  }
  for (const [slot, a] of Object.entries(patch)) {
    if (a) cfg.assignments[slot] = a;
    else delete cfg.assignments[slot];
  }
  const saved = saveAiConfig(cfg, opts);
  return { ok: true, assignments: saved.assignments };
};

// { "<model>": { dimensions } }: the vector size each embedding model is shortened to (see embedding-models.js)
const getEmbeddingModelSettings = (opts) => loadAiConfig(opts).embeddingModels || {};

// A whole number sets the model's size, null goes back to its native size. The caller validates the size.
const setEmbeddingDimensions = (model, dimensions, opts) => {
  const cfg = loadAiConfig(opts);
  const models = { ...cfg.embeddingModels };
  if (dimensions === null) delete models[model];
  else models[model] = { ...models[model], dimensions };
  cfg.embeddingModels = models;
  return saveAiConfig(cfg, opts).embeddingModels;
};

const getRuntimeSettings = (id, opts) => loadAiConfig(opts).runtimes[id] || {};

const setRuntimeSettings = (id, patch = {}, opts) => {
  const cfg = loadAiConfig(opts);
  cfg.runtimes[id] = { ...cfg.runtimes[id], ...patch };
  return saveAiConfig(cfg, opts).runtimes[id];
};

module.exports = {
  MASK,
  loadAiConfig,
  getConfig,
  saveAiConfig,
  upsertPreset,
  deletePreset,
  getAssignments,
  setAssignments,
  getEmbeddingModelSettings,
  setEmbeddingDimensions,
  getRuntimeSettings,
  setRuntimeSettings
};
