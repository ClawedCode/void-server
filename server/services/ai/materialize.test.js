const test = require('node:test');
const assert = require('node:assert/strict');
const { materialize, resolveSecrets } = require('./materialize');
const { harnessById } = require('./harnesses');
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

test('UNSAFE_ARGS rejects permission-bypass flags in catalog argv', () => {
  for (const flag of ['--dangerously-skip-permissions', '--yolo',
    '--dangerously-bypass-approvals-and-sandbox', '--allow-dangerously-skip-permissions']) {
    const row = { ...harnessById('claude'), headlessArgs: ['-p', flag] };
    const r = run(preset('claude', 'splash'), { runtimes: {}, env: {}, harnessById: () => row });
    assert.equal(r.code, 'UNSAFE_ARGS', flag);
  }
});

test('findUnsafeArgs flags non-strings and non-arrays', () => {
  assert.deepEqual(findUnsafeArgs(['-p', '--yolo']), ['--yolo']);
  assert.deepEqual(findUnsafeArgs(['-p', 5, null]), [5, null]);
  assert.equal(findUnsafeArgs('--yolo').length, 1);
  assert.equal(findUnsafeArgs(undefined).length, 1);
});

test('findUnsafeArgs refuses auto-approval flags as whole tokens only', () => {
  assert.deepEqual(findUnsafeArgs(['run', '--auto']), ['--auto']);
  assert.deepEqual(findUnsafeArgs(['--auto=true']), ['--auto=true']);
  assert.deepEqual(findUnsafeArgs(['exec', '--approve-for-me']), ['--approve-for-me']);
  // Not the same flag: a value that merely contains the word, or a longer flag name.
  assert.deepEqual(findUnsafeArgs(['--print=--auto please', '--autosave', '--format', 'auto']), []);
});

test('materialize opencode x opencode-account: catalog argv, isolated cwd, no endpoint', () => {
  const r = run(preset('opencode', 'opencode-account'));
  assert.equal(r.ok, true);
  assert.deepEqual(r.resolved.args, ['run', '--standalone', '--agent', 'plan', '--archived', '--format', 'default']);
  assert.equal(r.resolved.command, 'opencode');
  assert.ok(r.resolved.cwd);
  assert.equal(r.resolved.endpoint, null);
});

test('materialize direct x nvidia-nim: OpenAI wire at the NIM endpoint, key required', () => {
  assert.equal(run(preset('direct', 'nvidia-nim')).code, 'CREDENTIAL_REQUIRED');
  const r = run(preset('direct', 'nvidia-nim', { apiKey: 'nvapi-test' }));
  assert.equal(r.ok, true);
  assert.equal(r.resolved.wire, 'openai');
  assert.equal(r.resolved.endpoint, 'https://integrate.api.nvidia.com/v1');
});

test('preset extraArgs are ignored', () => {
  const { resolved } = run(preset('claude', 'splash', { extraArgs: ['--permission-mode', 'bypassPermissions'] }));
  assert.ok(!resolved.args.includes('--permission-mode'));
  assert.ok(!resolved.args.includes('bypassPermissions'));
});

test('endpoint already ending in /v1 is not doubled', () => {
  const r = run(preset('direct', 'ollama', { endpoint: 'http://x:1/v1/' }));
  assert.equal(r.resolved.endpoint, 'http://x:1/v1');
});

test('non-string endpoint returns an error instead of throwing', () => {
  const r = run(preset('direct', 'ollama', { endpoint: 42 }));
  assert.deepEqual([r.ok, r.code], [false, 'INVALID_ENDPOINT']);
});

test('resolved.env does not leak process.env', () => {
  process.env.VOID_TEST_SENTINEL = 'leak';
  const r = materialize(preset('claude', 'splash'), { runtimes: {} });
  delete process.env.VOID_TEST_SENTINEL;
  assert.ok(!('VOID_TEST_SENTINEL' in r.resolved.env));
  assert.ok(!Object.values(r.resolved.env).includes('leak'));
});

test('resolveSecrets substitutes key or placeholder', () => {
  const p = preset('claude', 'splash', { apiKey: 'sk-1' });
  const { resolved } = run(p);
  assert.equal(resolveSecrets(resolved, p).ANTHROPIC_API_KEY, 'sk-1');
  assert.equal(resolveSecrets(resolved, { ...p, apiKey: '' }).ANTHROPIC_API_KEY, 'splash');
});

// Like the other text-only harnesses, OpenCode runs with no tools: an inline config denies every tool
// (including the user's MCP servers) and project config in the working directory is ignored.
test('materialize opencode denies every tool through inline config', () => {
  const r = run(preset('opencode', 'opencode-account'));
  assert.equal(r.ok, true);
  const config = JSON.parse(r.resolved.env.OPENCODE_CONFIG_CONTENT);
  assert.deepEqual(config.tools, { '*': false });
  assert.equal(config.permission['*'], 'deny');
  assert.equal(r.resolved.env.OPENCODE_DISABLE_PROJECT_CONFIG, '1');
});
