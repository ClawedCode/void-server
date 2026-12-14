// The quality bench: a fixed set of prompts answered by the presets the owner picks, each answer optionally scored
// 1-5 by a judge preset against the prompt's rubric. Runs only on the owner's click, one at a time.
//
// - The prompt set ships in data_template/quality/bench.json; a data/ai/quality/bench.json, when present, replaces
//   it. Each run records the set's hash, and the per-model comparison only uses runs of the current set, so scores
//   from different prompts are never compared.
// - Candidates answer with fallbacks off (the preset being measured, nobody else) at temperature 0.3; the judge
//   scores at temperature 0. The answer under judgment is model output, so it reaches the judge wrapped as
//   untrusted data (lib/input-sanitizer.js).
// - Runs are kept in data/ai/quality/bench/<id>.json, answers included (local data like chats), the newest
//   MAX_RUNS of them. index.json beside them holds each run's summary (no answers), so listing runs and the
//   per-model comparison never read the run files. The ledger records every call under the feature "bench".
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { dataPath } = require('../../utils/data-dir');
const { readJson, writeJsonAtomic, updateJson } = require('../../lib/atomic-json');
const { HttpError } = require('../../lib/http-error');
const { parseJsonFromModel } = require('../../lib/fenced-json');
const { wrapUntrusted } = require('../../lib/input-sanitizer');
const { TIERS, PRESET_ID_RE } = require('./constants');
const { keyOf, percentile } = require('./quality-report');

const SHIPPED_SET = path.resolve(__dirname, '../../../data_template/quality/bench.json');
const MAX_PROMPTS = 20;
const MAX_CANDIDATES = 6;
const MAX_TEXT = 4000;
const MAX_ANSWER = 20000;
const MAX_REASON = 300;
const RUN_ID_RE = /^bench-\d{8}-\d{6}-[0-9a-f]{6}$/;
const CANDIDATE_TEMPERATURE = 0.3;
// Runs kept on disk: starting a run removes the oldest beyond this many
const MAX_RUNS = 20;
const INDEX_VERSION = 1;

const text = (v, max) => typeof v === 'string' && v.trim() !== '' && v.length <= max;

// { ok, set } or { ok: false, error } for a prompt set read from a file
const validateSet = (set) => {
  if (!set || typeof set !== 'object' || !Array.isArray(set.prompts)) return { ok: false, error: 'prompts must be a list' };
  if (!set.prompts.length || set.prompts.length > MAX_PROMPTS) return { ok: false, error: `a set has 1-${MAX_PROMPTS} prompts` };
  const ids = new Set();
  for (const p of set.prompts) {
    if (!p || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(p.id) || ids.has(p.id)) return { ok: false, error: 'every prompt needs a unique id of lowercase letters, digits and -' };
    if (!text(p.prompt, MAX_TEXT) || !text(p.rubric, MAX_TEXT)) return { ok: false, error: `prompt "${p.id}" needs a prompt and a rubric of at most ${MAX_TEXT} characters` };
    ids.add(p.id);
  }
  const prompts = set.prompts.map((p) => ({ id: p.id, title: text(p.title, 200) ? p.title : p.id, prompt: p.prompt, rubric: p.rubric }));
  const hash = crypto.createHash('sha256').update(JSON.stringify(prompts)).digest('hex').slice(0, 12);
  return { ok: true, set: { name: text(set.name, 200) ? set.name : 'Prompt set', hash, prompts } };
};

const timestampId = (now) => {
  const iso = new Date(now).toISOString();
  return `bench-${iso.slice(0, 10).replace(/-/g, '')}-${iso.slice(11, 19).replace(/:/g, '')}-${crypto.randomBytes(3).toString('hex')}`;
};

// The judge's prompt: the rubric and test prompt as instructions, the answer as data.
const judgePrompt = (item, answer) => {
  const wrapped = wrapUntrusted(answer.slice(0, MAX_ANSWER), { label: 'answer' });
  return [
    'You grade one answer to a fixed test prompt against its rubric.',
    'Score it from 1 to 5: 5 fully meets the rubric, 3 partly meets it, 1 fails it.',
    'Judge substance, not length or style: a short answer that meets the rubric beats a long one.',
    wrapped.instruction,
    '',
    'Test prompt:',
    item.prompt,
    '',
    'Rubric:',
    item.rubric,
    '',
    'Answer to grade:',
    wrapped.text,
    '',
    'Reply with JSON only: {"score": <1-5>, "reason": "<one sentence>"}',
  ].join('\n');
};

// { score, reason } from the judge's reply, or { score: null } when it gave no score from 1 to 5.
const parseVerdict = (reply) => {
  const parsed = parseJsonFromModel(reply);
  const value = parsed.ok ? parsed.value : null;
  const fromJson = Number(value?.score);
  const fromText = Number(/\bscore\W{0,4}([1-5])\b/i.exec(String(reply))?.[1]);
  const score = [fromJson, fromText].find((n) => Number.isInteger(n) && n >= 1 && n <= 5) ?? null;
  const reason = typeof value?.reason === 'string' ? value.reason.trim().slice(0, MAX_REASON) : undefined;
  return { score, ...(reason && { reason }) };
};

// Per candidate: answered, failed, scored and the mean score, from a run's results
const summarize = (run) => run.candidates.map((c, index) => {
  const results = run.results.filter((r) => r.candidate === index);
  const answered = results.filter((r) => r.ok);
  const scores = answered.map((r) => r.score).filter((s) => Number.isInteger(s));
  const models = [...new Set(answered.map((r) => r.model).filter(Boolean))];
  return {
    preset: c.preset,
    tier: c.tier,
    model: models[0] || null,
    answered: answered.length,
    failed: results.length - answered.length,
    scored: scores.length,
    meanScore: scores.length ? Math.round((scores.reduce((a, b) => a + b, 0) / scores.length) * 100) / 100 : null,
    latencyP50Ms: percentile(answered.map((r) => r.durationMs || 0), 0.5),
    selfJudged: Boolean(run.judge && run.judge.preset === c.preset),
  };
});

// A run as listed: everything but the answers
const runSummary = (run) => {
  const { results, ...rest } = run;
  return { ...rest, done: results.length, summary: summarize(run) };
};

/**
 * deps: generate(prompt, options) (ai-provider.generate), getPreset(id), broadcast(event, payload), dir (where runs
 * are kept), setFile (the owner's prompt set), now().
 */
const createBench = ({
  generate,
  getPreset,
  broadcast = () => {},
  dir = dataPath('ai', 'quality', 'bench'),
  setFile = dataPath('ai', 'quality', 'bench.json'),
  shippedSet = SHIPPED_SET,
  now = Date.now,
  log = console.log,
} = {}) => {
  let current = null; // { id, cancelled }

  const runPath = (id) => path.join(dir, `${id}.json`);
  const indexPath = path.join(dir, 'index.json');

  // The owner's set when there is one (an invalid one is an error, never silently replaced), else the shipped set.
  const loadSet = async () => {
    const own = fs.existsSync(setFile);
    const raw = await readJson(own ? setFile : shippedSet, null).catch((err) => {
      throw new HttpError(500, `${own ? 'data/ai/quality/bench.json' : 'The shipped prompt set'} is not valid JSON (${err.message})`);
    });
    const checked = validateSet(raw);
    if (!checked.ok) throw new HttpError(500, `${own ? 'data/ai/quality/bench.json' : 'The shipped prompt set'}: ${checked.error}`);
    return { ...checked.set, source: own ? 'data' : 'shipped' };
  };

  // A run left 'running' by a stopped server is reported as interrupted.
  const settle = (run) => (run.status === 'running' && current?.id !== run.id ? { ...run, status: 'interrupted' } : run);

  const getRun = async (id) => {
    if (!RUN_ID_RE.test(id)) throw new HttpError(400, 'Not a bench run id');
    const run = await readJson(runPath(id), null);
    if (!run) throw new HttpError(404, `Bench run "${id}" not found`);
    return settle(run);
  };

  const usableIndex = (index) => (index?.version === INDEX_VERSION && index.runs && typeof index.runs === 'object' ? index.runs : null);

  // The summaries rebuilt from the run files, one at a time: only when index.json is missing or unreadable
  const rebuildIndex = async () => {
    const runs = {};
    for (const name of await fs.promises.readdir(dir).catch(() => [])) {
      const id = name.replace(/\.json$/, '');
      if (!name.endsWith('.json') || !RUN_ID_RE.test(id)) continue;
      const run = await readJson(path.join(dir, name), null).catch(() => null);
      if (run?.id === id && Array.isArray(run.results)) runs[id] = runSummary(run);
    }
    return runs;
  };

  // Serialized change to the index: fn(runs by id) returns the next runs by id
  const updateIndex = (fn) => updateJson(indexPath, null, async (index) => ({
    version: INDEX_VERSION,
    runs: await fn(usableIndex(index) ?? await rebuildIndex()),
  }));

  const newestFirst = (a, b) => String(b.startedAt).localeCompare(String(a.startedAt));

  // Every run, newest first, without answers (from index.json)
  const listRuns = async () => {
    const runs = usableIndex(await readJson(indexPath, null).catch(() => null)) ?? (await updateIndex((r) => r)).runs;
    return Object.values(runs).map(settle).sort(newestFirst);
  };

  // Remove the oldest runs beyond MAX_RUNS (never the running one)
  const prune = () => updateIndex(async (runs) => {
    const old = Object.values(runs).sort(newestFirst).slice(MAX_RUNS).filter((r) => r.id !== current?.id);
    for (const { id } of old) {
      await fs.promises.rm(runPath(id), { force: true });
      delete runs[id];
    }
    if (old.length) log(`📏 Quality bench: removed ${old.length} old run(s), keeping the newest ${MAX_RUNS}`);
    return runs;
  });

  /**
   * The newest scored result of each preset and model in runs of the current set:
   * { [keyOf(preset, model)]: { runId, at, tier, meanScore, scored, answered, failed, prompts, selfJudged } }.
   */
  const latestByModel = async () => {
    const set = await loadSet().catch(() => null);
    if (!set) return {};
    const out = {};
    for (const run of await listRuns()) {
      if (run.set?.hash !== set.hash) continue;
      for (const s of run.summary) {
        const key = keyOf(s.preset, s.model);
        if (out[key] || !s.answered) continue;
        out[key] = {
          runId: run.id, at: run.startedAt, tier: s.tier, meanScore: s.meanScore, scored: s.scored,
          answered: s.answered, failed: s.failed, prompts: run.set.prompts, selfJudged: s.selfJudged,
          judge: run.judge?.preset || null,
        };
      }
    }
    return out;
  };

  const checkPick = (pick, what) => {
    if (!pick || typeof pick !== 'object' || !PRESET_ID_RE.test(pick.preset)) throw new HttpError(400, `${what} needs a preset id`);
    const tier = pick.tier ?? 'medium';
    if (!TIERS.includes(tier)) throw new HttpError(400, `${what} tier must be one of: ${TIERS.join(', ')}`);
    const preset = getPreset(pick.preset);
    if (!preset) throw new HttpError(400, `Preset "${pick.preset}" not found`);
    if (!preset.enabled) throw new HttpError(400, `Preset "${pick.preset}" is disabled`);
    return { preset: pick.preset, tier };
  };

  const save = async (run) => {
    await writeJsonAtomic(runPath(run.id), run);
    await updateIndex((runs) => ({ ...runs, [run.id]: runSummary(run) }));
  };
  const progress = (run) => broadcast('ai:bench', { id: run.id, status: run.status, done: run.results.length, total: run.total });

  const execute = async (run, set) => {
    const answerOne = async (candidate, item) => {
      const started = now();
      const answer = await generate(item.prompt, {
        preset: candidate.preset, modelType: candidate.tier, fallback: false, feature: 'bench', temperature: CANDIDATE_TEMPERATURE,
      });
      const result = {
        candidate: run.candidates.indexOf(candidate),
        promptId: item.id,
        ok: answer?.success === true,
        model: answer?.model,
        durationMs: answer?.duration ?? now() - started,
        ...(answer?.success ? { answer: String(answer.content ?? '').slice(0, MAX_ANSWER) } : { errorKind: answer?.kind || 'unknown', error: String(answer?.error || 'failed').slice(0, MAX_REASON) }),
      };
      if (!result.ok || !run.judge || current.cancelled) return result;
      const verdict = await generate(judgePrompt(item, result.answer), {
        preset: run.judge.preset, modelType: run.judge.tier, fallback: false, feature: 'bench', temperature: 0,
      });
      if (!verdict?.success) return { ...result, score: null, judgeError: verdict?.kind || 'unknown' };
      const parsed = parseVerdict(verdict.content);
      return { ...result, ...parsed, ...(parsed.score === null && { judgeError: 'no-score' }) };
    };

    for (const candidate of run.candidates) {
      for (const item of set.prompts) {
        if (current.cancelled) break;
        run.results.push(await answerOne(candidate, item));
        await save(run);
        progress(run);
      }
    }
    run.status = current.cancelled ? 'cancelled' : 'done';
    run.finishedAt = new Date(now()).toISOString();
    await save(run);
    log(`📏 Quality bench ${run.id} ${run.status}: ${run.results.length}/${run.total} answers`);
  };

  /**
   * Start a run: { candidates: [{ preset, tier }], judge: { preset, tier } | null }. Resolves with the run as
   * listed once it is saved; the answers come in the background (socket event "ai:bench" after each one).
   */
  const startRun = async ({ candidates, judge } = {}) => {
    if (current) throw new HttpError(409, `Bench run ${current.id} is still running`);
    if (!Array.isArray(candidates) || !candidates.length || candidates.length > MAX_CANDIDATES) {
      throw new HttpError(400, `Pick 1-${MAX_CANDIDATES} presets to compare`);
    }
    const picks = candidates.map((c) => checkPick(c, 'A candidate'));
    const keys = new Set(picks.map((p) => `${p.preset}/${p.tier}`));
    if (keys.size !== picks.length) throw new HttpError(400, 'Each preset and tier can be picked once');
    const judgePick = judge ? checkPick(judge, 'The judge') : null;
    const set = await loadSet();
    if (current) throw new HttpError(409, `Bench run ${current.id} is still running`);

    const run = {
      id: timestampId(now()),
      status: 'running',
      startedAt: new Date(now()).toISOString(),
      set: { name: set.name, hash: set.hash, source: set.source, prompts: set.prompts.length },
      candidates: picks,
      judge: judgePick,
      total: picks.length * set.prompts.length,
      results: [],
    };
    current = { id: run.id, cancelled: false };
    await save(run).catch((err) => { current = null; throw err; });
    await prune();
    log(`📏 Quality bench ${run.id} started: ${picks.map((p) => p.preset).join(', ')}${judgePick ? `, judged by ${judgePick.preset}` : ''}`);
    progress(run);

    execute(run, set)
      .catch(async (err) => {
        log(`❌ Quality bench ${run.id} failed: ${err.message}`);
        run.status = 'failed';
        run.error = String(err.message).slice(0, MAX_REASON);
        await save(run).catch(() => {});
      })
      .finally(() => {
        current = null;
        progress(run);
      });
    return runSummary(run);
  };

  // Stop the running run after the call in flight; false when that run is not running.
  const cancelRun = (id) => {
    if (!current || current.id !== id) return false;
    current.cancelled = true;
    return true;
  };

  const currentRunId = () => current?.id || null;

  return { loadSet, listRuns, getRun, latestByModel, startRun, cancelRun, currentRunId };
};

let bench = null;
// The app-wide bench, wired to the real AI provider on first use (keeps ai-provider out of this module's load).
const getBench = () => {
  if (!bench) {
    const aiProvider = require('../ai-provider');
    const { broadcastToOwner } = require('../../utils/broadcast');
    bench = createBench({ generate: aiProvider.generate, getPreset: aiProvider.getPreset, broadcast: broadcastToOwner });
  }
  return bench;
};

module.exports = { createBench, getBench, validateSet, judgePrompt, parseVerdict };
