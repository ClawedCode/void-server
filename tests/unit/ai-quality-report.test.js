// The per-model quality report: failures by kind, latency percentiles and writing speed from the usage ledger,
// owner signals (latest per reply, placed in time by the reply), and bench summaries, one row per preset and model.
const test = require('node:test')
const assert = require('node:assert/strict')
const { buildQualityReport, latestSignals, presetAverages, percentile, keyOf } = require('../../server/services/ai/quality-report')

const usage = (over) => ({ ts: '2026-12-05T10:00:00.000Z', preset: 'local', backend: 'ollama', harness: 'direct', model: 'qwen', feature: 'chat', ok: true, durationMs: 1000, outputTokens: 50, ...over })
const signal = (over) => ({ ts: '2026-12-06T10:00:00.000Z', replyTs: '2026-12-05T10:00:00.000Z', chatId: 'c', preset: 'local', model: 'qwen', ...over })
const range = { from: Date.parse('2026-12-01T00:00:00Z'), to: Date.parse('2026-12-10T00:00:00Z') }

test('percentile is nearest-rank and null for no values', () => {
  assert.equal(percentile([], 0.5), null)
  assert.equal(percentile([5], 0.9), 5)
  assert.equal(percentile([4, 1, 3, 2], 0.5), 2)
  assert.equal(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.9), 9)
})

test('usage lines become failure rates by kind, latency percentiles and output speed per preset and model', () => {
  const rows = buildQualityReport({
    usageLines: [
      usage({ durationMs: 1000, outputTokens: 50 }),
      usage({ durationMs: 3000, outputTokens: 150 }),
      usage({ ok: false, errorKind: 'refusal', durationMs: 200, outputTokens: 0 }),
      usage({ ok: false, errorKind: 'truncated' }),
      usage({ ok: false }),
      usage({ feature: 'policy-revise', durationMs: 500, outputTokens: 0 }),
      usage({ feature: 'test' }),
      usage({ feature: 'bench', ok: false, errorKind: 'refusal' }),
      usage({ feature: 'bench', durationMs: 90000 }),
      usage({ preset: 'cloud', backend: 'anthropic-api', model: 'big', durationMs: 4000 }),
    ],
    range,
  })
  assert.deepEqual(rows.map(r => `${r.preset}/${r.model}`), ['local/qwen', 'cloud/big'])
  const local = rows[0]
  assert.equal(local.calls, 6, 'preset tests and bench calls are not counted')
  assert.equal(local.ok, 3)
  assert.equal(local.chatReplies, 2)
  assert.equal(local.failures, 3)
  assert.deepEqual(local.failureKinds, { refusal: 1, truncated: 1, unknown: 1 })
  assert.equal(local.refusals, 1)
  assert.equal(local.truncations, 0, 'a failed truncated call (context too long) is not a cut-off reply')
  assert.equal(local.policyRevisions, 1)
  assert.equal(local.latencyP50Ms, 1000)
  assert.equal(local.latencyP90Ms, 3000)
  assert.equal(local.outputTokensPerSec, 50, '200 tokens in 4 s')
  assert.equal(local.backend, 'ollama')
})

test('a feature filter narrows the counts but still credits policy rewrites to the model', () => {
  const [row] = buildQualityReport({
    usageLines: [usage({}), usage({ feature: 'plugin' }), usage({ feature: 'policy-revise' })],
    range,
    feature: 'chat',
  })
  assert.equal(row.calls, 1)
  assert.equal(row.policyRevisions, 1)
})

test('signals count once per reply, the latest rating wins, and replies outside the range are left out', () => {
  const lines = [
    signal({ kind: 'rating', value: 'up', messageId: 'a', ts: '2026-12-06T10:00:00.000Z' }),
    signal({ kind: 'rating', value: 'down', messageId: 'a', ts: '2026-12-07T10:00:00.000Z' }),
    signal({ kind: 'rating', value: 'up', messageId: 'b' }),
    signal({ kind: 'rating', value: 'up', messageId: 'c' }),
    signal({ kind: 'rating', value: 'none', messageId: 'c', ts: '2026-12-08T10:00:00.000Z' }),
    signal({ kind: 're-asked', messageId: 'd' }),
    signal({ kind: 're-asked', messageId: 'd', ts: '2026-12-09T10:00:00.000Z' }),
    signal({ kind: 'branched-from', messageId: 'e' }),
    signal({ kind: 'rating', value: 'up', messageId: 'old', replyTs: '2026-11-01T10:00:00.000Z' }),
  ]
  assert.equal(latestSignals(lines).length, 6)
  const [row] = buildQualityReport({ signalLines: lines, range })
  assert.deepEqual(row.ratings, { up: 1, down: 1 })
  assert.equal(row.reasked, 1)
  assert.equal(row.branchedFrom, 1)
  assert.equal(row.calls, 0, 'a model with signals but no calls in range still has a row')
})

test('bench summaries attach to their preset and model row', () => {
  const rows = buildQualityReport({
    usageLines: [usage({})],
    bench: { [keyOf('judge-only', 'j')]: { meanScore: 4.5, scored: 8 }, [keyOf('local', 'qwen')]: { meanScore: 3, scored: 8 } },
    range,
  })
  assert.equal(rows.find(r => r.preset === 'local').bench.meanScore, 3)
  assert.equal(rows.find(r => r.preset === 'judge-only').bench.meanScore, 4.5)
})

test('cut-off replies are answers that hit the token limit, not failed calls', () => {
  const [row] = buildQualityReport({
    usageLines: [
      usage({ truncated: true }),
      usage({ truncated: true, feature: 'plugin' }),
      usage({}),
      usage({ ok: false, errorKind: 'truncated' }),
    ],
    range,
  })
  assert.equal(row.truncations, 2)
  assert.equal(row.failures, 1)
  assert.deepEqual(row.failureKinds, { truncated: 1 })
})

test('preset averages give the mean duration and the mean reported cost per call', () => {
  const avg = presetAverages([
    usage({ preset: 'cloud', durationMs: 1000, costUsd: 0.01 }),
    usage({ preset: 'cloud', durationMs: 3000, costUsd: 0.03 }),
    usage({ preset: 'cloud', durationMs: 2000 }),
    usage({ preset: 'cloud', feature: 'test', durationMs: 99999, costUsd: 9 }),
    usage({ preset: 'local', durationMs: 500 }),
  ])
  assert.deepEqual(avg.cloud, { calls: 3, avgDurationMs: 2000, costedCalls: 2, avgCostUsd: 0.02 })
  assert.deepEqual(avg.local, { calls: 1, avgDurationMs: 500, costedCalls: 0, avgCostUsd: null })
})
