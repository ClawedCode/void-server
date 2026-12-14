// Response quality per model: one row per preset and model, built from three local sources and never merged into
// a single score (each measures something different, and a blended number would hide which):
//   - the usage ledger (data/ai/usage.jsonl): how often the model failed and how (refusals, truncations, errors),
//     how long it took, how fast it wrote, and how often a reply needed an output-policy rewrite;
//   - the owner's quality signals (data/ai/quality.jsonl): ratings, re-asked replies and replies branched from;
//   - the latest bench run of the current prompt set (data/ai/quality/bench/), scored by a judge model.
// Volume (calls, tokens) is shown only as the denominator of a rate.

// A model rewriting its own reply for the output policy is recorded under this feature (prompt-executor.js)
const POLICY_FEATURE = 'policy-revise';
const KEY_SEP = '\u0000';

const keyOf = (preset, model) => `${preset || '(unknown)'}${KEY_SEP}${model || '(default)'}`;

const emptyRow = (preset, model) => ({
  preset: preset || '(unknown)',
  model: model || '(default)',
  backend: undefined,
  harness: undefined,
  calls: 0,
  ok: 0,
  failures: 0,
  failureKinds: {},
  refusals: 0,
  truncations: 0,
  policyRevisions: 0,
  chatReplies: 0,
  latencyP50Ms: null,
  latencyP90Ms: null,
  outputTokensPerSec: null,
  ratings: { up: 0, down: 0 },
  reasked: 0,
  branchedFrom: 0,
  bench: null,
});

// The p-th percentile (0-1) of a list of numbers, nearest rank; null for an empty list.
const percentile = (values, p) => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))];
};

const inRange = (ts, { from, to }) => {
  const at = Date.parse(ts);
  return Number.isFinite(at) && at >= from && at <= to;
};

/**
 * The latest signal of each kind about each reply. A rating line supersedes the earlier ratings of the same reply
 * (the file keeps them all); a fork signal counts once per reply however often the owner forked there.
 */
const latestSignals = (lines) => {
  const latest = new Map();
  for (const line of lines) {
    if (!line?.chatId || !line?.messageId || !line?.kind) continue;
    const key = [line.kind, line.chatId, line.messageId].join(KEY_SEP);
    const prev = latest.get(key);
    if (!prev || String(line.ts) >= String(prev.ts)) latest.set(key, line);
  }
  return [...latest.values()];
};

/**
 * Build the report.
 *   usageLines   ledger lines already limited to the range
 *   signalLines  every quality signal line; kept when the reply they describe was written in the range
 *   bench        { [keyOf(preset, model)]: summary } from the latest bench runs (quality-bench.js)
 *   range        { from, to } epoch ms
 *   feature      when set, only usage lines of this feature count
 */
const buildQualityReport = ({ usageLines = [], signalLines = [], bench = {}, range, feature } = {}) => {
  const rows = new Map();
  const rowFor = (preset, model) => {
    const key = keyOf(preset, model);
    if (!rows.has(key)) rows.set(key, emptyRow(preset, model));
    return rows.get(key);
  };
  const durations = new Map();
  const speed = new Map();

  for (const line of usageLines) {
    if (line.feature === 'test') continue; // preset tests are connection checks, not answers
    const row = rowFor(line.preset, line.model);
    row.backend = row.backend || line.backend;
    row.harness = row.harness || line.harness;
    if (line.feature === POLICY_FEATURE) row.policyRevisions += line.ok ? 1 : 0;
    if (feature && line.feature !== feature) continue;

    row.calls += 1;
    if (line.feature === 'chat' && line.ok) row.chatReplies += 1;
    if (line.ok) {
      row.ok += 1;
      const key = keyOf(line.preset, line.model);
      if (!durations.has(key)) durations.set(key, []);
      durations.get(key).push(line.durationMs || 0);
      if (line.outputTokens > 0 && line.durationMs > 0) {
        const s = speed.get(key) || { tokens: 0, ms: 0 };
        speed.set(key, { tokens: s.tokens + line.outputTokens, ms: s.ms + line.durationMs });
      }
    } else {
      row.failures += 1;
      const kind = line.errorKind || 'unknown';
      row.failureKinds[kind] = (row.failureKinds[kind] || 0) + 1;
      if (kind === 'refusal') row.refusals += 1;
      if (kind === 'truncated') row.truncations += 1;
    }
  }

  for (const line of latestSignals(signalLines)) {
    if (range && !inRange(line.replyTs || line.ts, range)) continue;
    const row = rowFor(line.preset, line.model);
    if (line.kind === 'rating' && (line.value === 'up' || line.value === 'down')) row.ratings[line.value] += 1;
    if (line.kind === 're-asked') row.reasked += 1;
    if (line.kind === 'branched-from') row.branchedFrom += 1;
  }

  for (const [key, summary] of Object.entries(bench)) {
    const [preset, model] = key.split(KEY_SEP);
    rowFor(preset, model).bench = summary;
  }

  for (const [key, row] of rows) {
    const list = durations.get(key) || [];
    row.latencyP50Ms = percentile(list, 0.5);
    row.latencyP90Ms = percentile(list, 0.9);
    const s = speed.get(key);
    row.outputTokensPerSec = s ? Math.round((s.tokens / s.ms) * 10000) / 10 : null;
  }

  return [...rows.values()]
    .filter((r) => r.calls || r.ratings.up || r.ratings.down || r.reasked || r.branchedFrom || r.bench)
    .sort((a, b) => b.calls - a.calls || a.preset.localeCompare(b.preset) || a.model.localeCompare(b.model));
};

module.exports = { buildQualityReport, latestSignals, percentile, keyOf };
