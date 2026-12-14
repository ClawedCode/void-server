/**
 * Response quality per model, mounted at /api/ai/quality (owner-only like all of /api). See docs/AI-PROVIDERS.md.
 *
 * GET  /                     per preset and model: failures, latency, owner ratings, re-asked, bench (?from=&to=&feature=)
 * GET  /bench                the prompt set, every run (without answers), the running run's id and per-preset call averages
 * POST /bench                start a run { candidates: [{ preset, tier }], judge: { preset, tier } | null } (local or admin token)
 * GET  /bench/:runId         one run with its answers, scores and reasons
 * POST /bench/:runId/cancel  stop a running run after the call in flight (local or admin token)
 *
 * Starting a run is audited with the preset ids; prompts, answers and scores are not.
 */

const express = require('express');
const router = express.Router();
const { ledger, parseRange } = require('../services/ai/usage-ledger');
const { qualitySignals } = require('../services/ai/quality-signals');
const { buildQualityReport, presetAverages } = require('../services/ai/quality-report');
const { getBench } = require('../services/ai/quality-bench');
const { requireLocalOrAdmin } = require('../middleware/access');
const audit = require('../services/audit-log');

const FEATURE_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

router.get('/', async (req, res) => {
  const range = parseRange({ from: req.query.from, to: req.query.to });
  if (range.error) return res.status(400).json({ success: false, code: 'INVALID_RANGE', error: range.error });
  const feature = req.query.feature || undefined;
  if (feature !== undefined && !FEATURE_RE.test(feature)) {
    return res.status(400).json({ success: false, code: 'INVALID_FEATURE', error: 'feature must be a feature id such as chat' });
  }
  const [usageLines, signalLines, bench] = await Promise.all([
    ledger.read(range),
    qualitySignals.readLatest(),
    getBench().latestByModel(),
  ]);
  res.json({
    success: true,
    from: new Date(range.from).toISOString(),
    to: new Date(range.to).toISOString(),
    feature: feature || null,
    rows: buildQualityReport({ usageLines, signalLines, bench, range, feature }),
  });
});

// averages: what a call of each preset cost and took over the last 30 days, for the run estimate
router.get('/bench', async (req, res) => {
  const bench = getBench();
  const [set, runs, usageLines] = await Promise.all([bench.loadSet(), bench.listRuns(), ledger.read(parseRange({}))]);
  res.json({ success: true, set, runs, running: bench.currentRunId(), averages: presetAverages(usageLines) });
});

router.post('/bench', requireLocalOrAdmin, async (req, res) => {
  const run = await getBench().startRun(req.body || {});
  audit.record(req, 'ai.quality.bench.start', run.id, {
    candidates: run.candidates.map((c) => c.preset),
    judge: run.judge?.preset || null,
  });
  res.status(202).json({ success: true, run });
});

router.get('/bench/:runId', async (req, res) => {
  res.json({ success: true, run: await getBench().getRun(req.params.runId) });
});

router.post('/bench/:runId/cancel', requireLocalOrAdmin, (req, res) => {
  res.json({ success: true, cancelled: getBench().cancelRun(req.params.runId) });
});

module.exports = router;
