const test = require('node:test');
const assert = require('node:assert/strict');
const { materialize, resolveSecrets } = require('./materialize');
const { findUnsafeArgs, NEUTRAL_SYSTEM_PROMPT } = require('./safety');

const preset = (harness, backend, extra = {}) => ({ harness, backend, models: {}, ...extra });
const run = (p, opts = { runtimes: {}, env: {} }) => materialize(p, opts);

test('materialize claude x splash', () => {
  const r = run(preset('claude', 'splash'));
  assert.equal(r.ok, true);
  const { resolved } = r;
  assert.equal(resolved.env.ANTHROPIC_BASE_URL, 'http://127.0.0.1:8001');
  assert.equal(resolved.env.ANTHROPIC_API_KEY, '$apiKey');
  assert.ok(resolved.args.includes('--bare'));
  const i = resolved.args.indexOf('--system-prompt');
  assert.equal(resolved.args[i + 1], NEUTRAL_SYSTEM_PROMPT);
  assert.equal(resolved.modelEnv.length, 4);
  assert.ok(resolved.modelEnv.every((n) => /^ANTHROPIC_.*MODEL$/.test(n)));
  assert.ok(resolved.cwd.endsWith('data/cache/harness-cwd'));
});

test('materialize claude x splash honours runtimes.splash.port', () => {
  const r = run(preset('claude', 'splash'), { runtimes: { splash: { port: 8011 } }, env: {} });
  assert.equal(r.resolved.env.ANTHROPIC_BASE_URL, 'http://127.0.0.1:8011');
});

test('materialize claude x claude-subscription', () => {
  const { resolved } = run(preset('claude', 'claude-subscription'));
  const i = resolved.args.indexOf('--setting-sources');
  assert.equal(resolved.args[i + 1], '');
  assert.ok(!resolved.args.includes('--bare'));
  assert.equal(resolved.env.ANTHROPIC_BASE_URL, undefined);
});

test('materialize direct x ollama uses OLLAMA_URL', () => {
  const r = run(preset('direct', 'ollama'), { runtimes: {}, env: { OLLAMA_URL: 'http://ollama:11434' } });
  assert.equal(r.resolved.endpoint, 'http://ollama:11434/v1');
  assert.equal(r.resolved.wire, 'openai');
  assert.equal(r.resolved.command, null);
  assert.deepEqual(r.resolved.args, []);
  assert.equal(r.resolved.cwd, null);
});

test('materialize direct x openai-compatible without endpoint', () => {
  const r = run(preset('direct', 'openai-compatible'));
  assert.deepEqual([r.ok, r.code], [false, 'ENDPOINT_REQUIRED']);
});

test('materialize claude x openai-api is incompatible', () => {
  const r = run(preset('claude', 'openai-api', { apiKey: 'k' }));
  assert.equal(r.code, 'INCOMPATIBLE');
});

test('unknown ids and missing credential', () => {
  assert.equal(run(preset('nope', 'splash')).code, 'UNKNOWN_HARNESS');
  assert.equal(run(preset('claude', 'nope')).code, 'UNKNOWN_BACKEND');
  assert.equal(run(preset('claude', 'anthropic-api')).code, 'CREDENTIAL_REQUIRED');
});

test('UNSAFE_ARGS rejects permission-bypass flags', () => {
  for (const flag of ['--dangerously-skip-permissions', '--yolo',
    '--dangerously-bypass-approvals-and-sandbox', '--allow-dangerously-skip-permissions']) {
    const r = run(preset('claude', 'splash', { extraArgs: [flag] }));
    assert.equal(r.code, 'UNSAFE_ARGS', flag);
  }
  assert.deepEqual(findUnsafeArgs(['-p', '--yolo']), ['--yolo']);
});

test('resolveSecrets substitutes key or placeholder', () => {
  const p = preset('claude', 'splash', { apiKey: 'sk-1' });
  const { resolved } = run(p);
  assert.equal(resolveSecrets(resolved, p).ANTHROPIC_API_KEY, 'sk-1');
  assert.equal(resolveSecrets(resolved, { ...p, apiKey: '' }).ANTHROPIC_API_KEY, 'splash');
});
