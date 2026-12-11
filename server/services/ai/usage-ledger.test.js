const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  normalizeUsage, buildUsageLine, createLedger, aggregateUsage, parseRange, GROUP_BY,
} = require('./usage-ledger');

const tmpFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'usage-ledger-')), 'ai', 'usage.jsonl');

test('normalizeUsage reads every provider shape', () => {
  assert.deepEqual(normalizeUsage({ input_tokens: 10, output_tokens: 5 }), { inputTokens: 10, outputTokens: 5 });
  assert.deepEqual(normalizeUsage({ prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 }), { inputTokens: 7, outputTokens: 3 });
  assert.deepEqual(normalizeUsage({ promptTokenCount: 4, candidatesTokenCount: 2 }), { inputTokens: 4, outputTokens: 2 });
  assert.deepEqual(normalizeUsage({ prompt_eval_count: 9, eval_count: 1 }), { inputTokens: 9, outputTokens: 1 });
  assert.deepEqual(normalizeUsage({ prompt_tokens: 1, completion_tokens: 1, cost: 0.0012 }), { inputTokens: 1, outputTokens: 1, costUsd: 0.0012 });
  assert.deepEqual(normalizeUsage(undefined), { inputTokens: 0, outputTokens: 0 });
  assert.deepEqual(normalizeUsage({ input_tokens: 'lots', cost: 'free' }), { inputTokens: 0, outputTokens: 0 });
});

test('buildUsageLine keeps only metadata: never prompt, response or error text', () => {
  const line = buildUsageLine({
    ts: '2026-12-10T12:00:00.000Z', preset: 'cloud', backend: 'openai-api', harness: 'direct', model: 'gpt-x',
    feature: 'chat', plugin: 'void-plugin-x', usage: { prompt_tokens: 12, completion_tokens: 3 }, durationMs: 840,
    ok: false, errorKind: 'rate-limit', fallbackFrom: 'local', attempts: 2,
    prompt: 'SECRET PROMPT', content: 'SECRET ANSWER', error: 'SECRET ERROR', messages: [{ content: 'SECRET' }],
  });
  assert.deepEqual(line, {
    ts: '2026-12-10T12:00:00.000Z', preset: 'cloud', backend: 'openai-api', harness: 'direct', model: 'gpt-x',
    feature: 'chat', plugin: 'void-plugin-x', inputTokens: 12, outputTokens: 3, durationMs: 840,
    ok: false, errorKind: 'rate-limit', fallbackFrom: 'local', attempts: 2,
  });
  assert.ok(!JSON.stringify(line).includes('SECRET'));
});

test('buildUsageLine omits optional fields that are absent and caps string lengths', () => {
  const line = buildUsageLine({ ts: 't', preset: 'p', feature: 'x'.repeat(500), ok: true, durationMs: 1, attempts: 1 });
  assert.deepEqual(Object.keys(line).sort(), ['attempts', 'durationMs', 'feature', 'inputTokens', 'ok', 'outputTokens', 'preset', 'ts']);
  assert.equal(line.feature.length, 64);
});

test('record appends exactly one JSON line per call via appendFile', async () => {
  const file = tmpFile();
  const ledger = createLedger({ file });
  await ledger.record(buildUsageLine({ ts: '2026-12-10T00:00:00.000Z', preset: 'a', feature: 'chat', ok: true, durationMs: 5, attempts: 1 }));
  await ledger.record(buildUsageLine({ ts: '2026-12-10T00:00:01.000Z', preset: 'b', feature: 'test', ok: true, durationMs: 5, attempts: 1 }));
  const text = fs.readFileSync(file, 'utf8');
  assert.equal(text.split('\n').length, 3);
  assert.ok(text.endsWith('\n'));
  assert.deepEqual(text.trim().split('\n').map((l) => JSON.parse(l).preset), ['a', 'b']);
});

test('a failing write is logged, never thrown', async () => {
  const logs = [];
  const ledger = createLedger({ file: '/x/usage.jsonl', appendFile: async () => { throw new Error('disk full'); }, mkdir: async () => {}, log: (m) => logs.push(m) });
  await ledger.record({ ts: 't' });
  assert.match(logs[0], /disk full/);
});

test('read filters by time range, skips corrupt lines and tolerates a missing file', async () => {
  const file = tmpFile();
  const ledger = createLedger({ file });
  assert.deepEqual(await ledger.read({ from: 0, to: Date.now() }), []);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, [
    JSON.stringify({ ts: '2026-12-01T10:00:00.000Z', preset: 'old' }),
    '{not json',
    JSON.stringify({ ts: '2026-12-09T10:00:00.000Z', preset: 'in' }),
    JSON.stringify({ ts: 'garbage', preset: 'nodate' }),
    '',
  ].join('\n'));
  const lines = await ledger.read({ from: Date.parse('2026-12-05T00:00:00Z'), to: Date.parse('2026-12-10T00:00:00Z') });
  assert.deepEqual(lines.map((l) => l.preset), ['in']);
});

const L = (over) => ({ ts: '2026-12-09T10:00:00.000Z', preset: 'a', backend: 'ollama', harness: 'direct', feature: 'chat', inputTokens: 10, outputTokens: 5, durationMs: 100, ok: true, attempts: 1, ...over });

test('aggregateUsage totals by preset, sorted by calls', () => {
  const lines = [L(), L(), L({ preset: 'b', ok: false, errorKind: 'rate-limit', inputTokens: 0, outputTokens: 0 }), L({ costUsd: 0.5 })];
  const { rows, totals } = aggregateUsage(lines, 'preset');
  assert.deepEqual(rows[0], { key: 'a', calls: 3, ok: 3, errors: 0, inputTokens: 30, outputTokens: 15, costUsd: 0.5, durationMs: 300, fallbacks: 0, errorKinds: {} });
  assert.deepEqual(rows[1], { key: 'b', calls: 1, ok: 0, errors: 1, inputTokens: 0, outputTokens: 0, costUsd: 0, durationMs: 100, fallbacks: 0, errorKinds: { 'rate-limit': 1 } });
  assert.equal(totals.calls, 4);
  assert.equal(totals.inputTokens, 30);
  assert.equal(totals.errors, 1);
});

test('aggregateUsage by day (UTC, ascending), feature, plugin and backend', () => {
  const lines = [
    L({ ts: '2026-12-09T23:59:00.000Z', feature: 'plugin', plugin: 'void-plugin-x' }),
    L({ ts: '2026-12-08T00:01:00.000Z', fallbackFrom: 'local', backend: 'openai-api' }),
    L({ ts: '2026-12-09T01:00:00.000Z' }),
  ];
  assert.deepEqual(aggregateUsage(lines, 'day').rows.map((r) => [r.key, r.calls]), [['2026-12-08', 1], ['2026-12-09', 2]]);
  assert.deepEqual(aggregateUsage(lines, 'feature').rows.map((r) => [r.key, r.calls]), [['chat', 2], ['plugin', 1]]);
  assert.deepEqual(aggregateUsage(lines, 'plugin').rows.map((r) => [r.key, r.calls]), [['(core)', 2], ['void-plugin-x', 1]]);
  const byBackend = aggregateUsage(lines, 'backend').rows;
  assert.deepEqual(byBackend.map((r) => [r.key, r.calls, r.fallbacks]), [['ollama', 2, 0], ['openai-api', 1, 1]]);
});

test('GROUP_BY lists the supported groupings', () => {
  assert.deepEqual(GROUP_BY, ['preset', 'backend', 'feature', 'plugin', 'day']);
});

test('parseRange: defaults, date-only bounds and validation', () => {
  const now = Date.parse('2026-12-10T12:00:00Z');
  const d = parseRange({}, now);
  assert.equal(d.to, now);
  assert.equal(d.from, now - 30 * 86400000);
  const r = parseRange({ from: '2026-12-01', to: '2026-12-09' }, now);
  assert.equal(r.from, Date.parse('2026-12-01T00:00:00.000Z'));
  assert.equal(r.to, Date.parse('2026-12-09T23:59:59.999Z'));
  assert.equal(parseRange({ from: '2026-12-01T05:00:00Z' }, now).from, Date.parse('2026-12-01T05:00:00Z'));
  assert.match(parseRange({ from: 'yesterday' }, now).error, /from/);
  assert.match(parseRange({ from: '2026-12-09', to: '2026-12-01' }, now).error, /before/);
  assert.match(parseRange({ to: ['a', 'b'] }, now).error, /to/);
});

test('buildUsageLine records an image count, never image data', () => {
  const line = buildUsageLine({ preset: 'a', ok: true, images: 3 });
  assert.equal(line.images, 3);
  assert.equal(JSON.stringify(buildUsageLine({ preset: 'a', ok: true, images: [{ data: 'iVBORw0K' }] })).includes('iVBOR'), false);
  for (const none of [0, undefined, -1, 'x', [{ data: 'x' }]]) {
    assert.equal('images' in buildUsageLine({ preset: 'a', ok: true, images: none }), false, String(none));
  }
});
