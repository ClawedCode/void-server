// Persists data/ai-providers.json (v2): presets, assignments, runtimes. Migrates v1 on load.
const fs = require('fs');
const path = require('path');
const { materialize } = require('./materialize');
const { migrateConfig, migrateTemplates, isCurrent, DEFAULT_RUNTIMES } = require('./migrate');

const DEFAULT_DATA_DIR = path.resolve(__dirname, '../../../data');
const TEMPLATE_FILE = path.resolve(__dirname, '../../../data_template/ai-providers.json');
const MASK = '••••••••';
// The only fields a user owns on a preset; everything else (extraArgs, resolved, ...) is dropped.
const USER_FIELDS = ['name', 'harness', 'backend', 'enabled', 'models', 'settings', 'timeout', 'endpoint', 'apiKey'];

const dirOf = (opts) => opts?.dataDir || DEFAULT_DATA_DIR;
const configPath = (opts) => path.join(dirOf(opts), 'ai-providers.json');
const backupPath = (opts) => path.join(dirOf(opts), 'ai-providers.v1.backup.json');
const templatesPath = (opts) => path.join(dirOf(opts), 'prompts', 'templates.json');

const readJson = (file) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null);

const writeAtomic = (file, data) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
};

// Derive `resolved` / `materializeError` for every preset. A failure is data, not an error.
const recompute = (cfg) => {
  for (const preset of Object.values(cfg.presets)) {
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
  const next = recompute(normalize(cfg));
  writeAtomic(configPath(opts), next);
  return next;
};

const migrateTemplateFile = (cfg, opts) => {
  const file = templatesPath(opts);
  const current = readJson(file);
  if (!current) return;
  const migrated = migrateTemplates(current, Object.keys(cfg.presets));
  if (JSON.stringify(migrated) !== JSON.stringify(current)) writeAtomic(file, migrated);
};

const loadAiConfig = (opts) => {
  const file = configPath(opts);
  const raw = readJson(file) || readJson(TEMPLATE_FILE) || { version: 2, presets: {}, assignments: {}, runtimes: {} };
  if (isCurrent(raw) && fs.existsSync(file)) {
    const cfg = recompute(normalize(raw));
    migrateTemplateFile(cfg, opts);
    return cfg;
  }
  if (!isCurrent(raw) && !fs.existsSync(backupPath(opts))) {
    fs.copyFileSync(file, backupPath(opts));
    console.log('🤖 Backed up v1 ai-providers.json before migrating to v2');
  }
  const cfg = saveAiConfig(migrateConfig(raw), opts);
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
  getRuntimeSettings,
  setRuntimeSettings,
};
