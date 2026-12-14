// Append-only usage ledger: data/ai/usage.jsonl, one JSON line per AI call. Lines hold metadata only
// (preset, backend, model, feature, tokens, image count, duration, outcome); prompt, response, image and error
// content are never written.
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { dataPath } = require('../../utils/data-dir');

const DEFAULT_FILE = dataPath('ai', 'usage.jsonl');
const GROUP_BY = Object.freeze(['preset', 'backend', 'feature', 'plugin', 'day']);
const DAY_MS = 86400000;
const DEFAULT_RANGE_MS = 30 * DAY_MS;
const ID_MAX = 64;
const MODEL_MAX = 128;

const count = (v) => (Number.isFinite(v) && v >= 0 ? Math.round(v) : undefined);
const money = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined);
const first = (...vals) => vals.find((v) => v !== undefined);

// Anthropic, OpenAI-compatible, Gemini and Ollama usage objects -> { inputTokens, outputTokens, costUsd? }.
const normalizeUsage = (usage) => {
  const u = usage && typeof usage === 'object' ? usage : {};
  const out = {
    inputTokens: first(count(u.input_tokens), count(u.prompt_tokens), count(u.promptTokenCount), count(u.prompt_eval_count)) ?? 0,
    outputTokens: first(count(u.output_tokens), count(u.completion_tokens), count(u.candidatesTokenCount), count(u.eval_count)) ?? 0,
  };
  const cost = first(money(u.cost), money(u.total_cost), money(u.cost_usd));
  if (cost !== undefined) out.costUsd = cost;
  return out;
};

const str = (v, max) => (typeof v === 'string' && v ? v.slice(0, max) : undefined);

// Whitelist: only these fields reach the file, whatever the caller passes.
const buildUsageLine = (input = {}) => {
  const line = {
    ts: str(input.ts, 40) || new Date().toISOString(),
    preset: str(input.preset, ID_MAX),
    backend: str(input.backend, ID_MAX),
    harness: str(input.harness, ID_MAX),
    model: str(input.model, MODEL_MAX),
    feature: str(input.feature, ID_MAX),
    plugin: str(input.plugin, ID_MAX),
    ...normalizeUsage(input.usage),
    durationMs: count(input.durationMs) ?? 0,
    ok: input.ok === true,
    errorKind: str(input.errorKind, ID_MAX),
    fallbackFrom: str(input.fallbackFrom, ID_MAX),
    attempts: count(input.attempts) ?? 0,
    truncated: input.truncated === true ? true : undefined,
    images: count(input.images) || undefined, // how many images the call carried; never their bytes
  };
  return Object.fromEntries(Object.entries(line).filter(([, v]) => v !== undefined));
};

// Lines are JSON written by this module; a corrupt line (a crash mid-write, a hand edit) is skipped.
const parseLine = (text) => {
  if (!text.trim()) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

const createLedger = ({
  file = DEFAULT_FILE,
  appendFile = fs.promises.appendFile,
  mkdir = fs.promises.mkdir,
  log = console.log,
} = {}) => {
  // Never throws: losing one usage line must not fail the AI call it describes.
  const record = (line) => mkdir(path.dirname(file), { recursive: true })
    .then(() => appendFile(file, `${JSON.stringify(line)}\n`))
    .catch((err) => log(`⚠️ Usage ledger write failed: ${err.message}`));

  // Streams the file; keeps lines whose timestamp falls in [from, to] (epoch ms).
  const read = async ({ from, to }) => {
    if (!fs.existsSync(file)) return [];
    const lines = [];
    const rl = readline.createInterface({ input: fs.createReadStream(file, 'utf8'), crlfDelay: Infinity });
    for await (const text of rl) {
      const line = parseLine(text);
      const at = line ? Date.parse(line.ts) : NaN;
      if (Number.isFinite(at) && at >= from && at <= to) lines.push(line);
    }
    return lines;
  };

  return { record, read };
};

const emptyRow = () => ({ calls: 0, ok: 0, errors: 0, inputTokens: 0, outputTokens: 0, costUsd: 0, durationMs: 0, fallbacks: 0, errorKinds: {} });

const addTo = (row, line) => {
  row.calls += 1;
  if (line.ok) row.ok += 1;
  else {
    row.errors += 1;
    const kind = line.errorKind || 'unknown';
    row.errorKinds[kind] = (row.errorKinds[kind] || 0) + 1;
  }
  row.inputTokens += count(line.inputTokens) ?? 0;
  row.outputTokens += count(line.outputTokens) ?? 0;
  row.costUsd += money(line.costUsd) ?? 0;
  row.durationMs += count(line.durationMs) ?? 0;
  if (line.fallbackFrom) row.fallbacks += 1;
};

const KEY_OF = {
  preset: (l) => l.preset || '(unknown)',
  backend: (l) => l.backend || '(unknown)',
  feature: (l) => l.feature || '(unknown)',
  plugin: (l) => l.plugin || '(core)',
  day: (l) => String(l.ts).slice(0, 10),
};

const aggregateUsage = (lines, groupBy = 'preset') => {
  const keyOf = KEY_OF[groupBy] || KEY_OF.preset;
  const groups = new Map();
  const totals = emptyRow();
  for (const line of lines) {
    const key = keyOf(line);
    if (!groups.has(key)) groups.set(key, { key, ...emptyRow() });
    addTo(groups.get(key), line);
    addTo(totals, line);
  }
  const rows = [...groups.values()].sort(groupBy === 'day'
    ? (a, b) => a.key.localeCompare(b.key)
    : (a, b) => b.calls - a.calls || a.key.localeCompare(b.key));
  return { rows, totals };
};

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

// from/to: YYYY-MM-DD (UTC day; `to` includes the whole day) or an ISO timestamp. Default: the last 30 days.
const parseBound = (value, name, endOfDay) => {
  if (value === undefined || value === '') return { value: undefined };
  if (typeof value !== 'string') return { error: `${name} must be a date (YYYY-MM-DD) or an ISO timestamp` };
  const at = DATE_ONLY.test(value)
    ? Date.parse(`${value}T${endOfDay ? '23:59:59.999' : '00:00:00.000'}Z`)
    : Date.parse(value);
  if (!Number.isFinite(at)) return { error: `${name} must be a date (YYYY-MM-DD) or an ISO timestamp` };
  return { value: at };
};

const parseRange = ({ from, to } = {}, now = Date.now()) => {
  const f = parseBound(from, 'from', false);
  if (f.error) return { error: f.error };
  const t = parseBound(to, 'to', true);
  if (t.error) return { error: t.error };
  const end = t.value ?? now;
  const start = f.value ?? end - DEFAULT_RANGE_MS;
  if (start > end) return { error: 'from must be before to' };
  return { from: start, to: end };
};

// The app-wide ledger at data/ai/usage.jsonl.
const ledger = createLedger();

module.exports = { normalizeUsage, buildUsageLine, parseLine, createLedger, aggregateUsage, parseRange, ledger, GROUP_BY };
