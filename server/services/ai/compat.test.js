const test = require('node:test');
const assert = require('node:assert/strict');
const { HARNESSES, harnessById, NEUTRAL_SYSTEM_PROMPT } = require('./harnesses');
const { BACKENDS, backendById } = require('./backends');
const { PACKAGES, packageById } = require('./packages');
const { compatible, compatibilityMatrix } = require('./compat');

test('claude can use splash through the local anthropic binding', () => {
  const r = compatible(harnessById('claude'), backendById('splash'));
  assert.equal(r.ok, true);
  assert.equal(r.binding.baseUrlEnv, 'ANTHROPIC_BASE_URL');
  assert.equal(r.binding.extraEnv.CLAUDE_CODE_MAX_RETRIES, '0');
});

test('claude cannot use openai-api', () => {
  const r = compatible(harnessById('claude'), backendById('openai-api'));
  assert.equal(r.ok, false);
  assert.equal(typeof r.reason, 'string');
});

test('claude subscription and api bindings carry their extra args', () => {
  assert.deepEqual(compatible(harnessById('claude'), backendById('claude-subscription')).binding.extraArgs, ['--setting-sources', '']);
  assert.deepEqual(compatible(harnessById('claude'), backendById('anthropic-api')).binding.extraArgs, ['--bare']);
});

test('antigravity only uses its subscription', () => {
  assert.equal(compatible(harnessById('antigravity'), backendById('antigravity-subscription')).ok, true);
  const r = compatible(harnessById('antigravity'), backendById('splash'));
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'Antigravity only runs on its own subscription.');
});

test('codex uses its subscription and openai-api only', () => {
  assert.equal(compatible(harnessById('codex'), backendById('codex-subscription')).ok, true);
  assert.equal(compatible(harnessById('codex'), backendById('openai-api')).ok, true);
  assert.equal(compatible(harnessById('codex'), backendById('claude-subscription')).ok, false);
  assert.equal(compatible(harnessById('codex'), backendById('anthropic-api')).ok, false);
});

test('direct uses ollama, splash and APIs but no subscription', () => {
  for (const b of ['ollama', 'splash', 'openai-api', 'anthropic-api', 'gemini-api', 'openai-compatible'])
    assert.equal(compatible(harnessById('direct'), backendById(b)).ok, true, b);
  assert.equal(compatible(harnessById('direct'), backendById('claude-subscription')).ok, false);
});

test('only ollama offers embeddings', () =>
  assert.deepEqual(BACKENDS.filter(b => b.embeddings).map(b => b.id), ['ollama']));

test('no catalog headlessArgs contain a forbidden flag', () => {
  const forbidden = /^--?(dangerously|allow-dangerously|yolo)|bypass-approvals/i;
  for (const h of HARNESSES) {
    const tokens = [...h.headlessArgs, ...h.bindings.flatMap(b => b.extraArgs || [])];
    for (const t of tokens) assert.equal(forbidden.test(t), false, `${h.id}: ${t}`);
  }
});

test('antigravity and codex rows match the spike argv', () => {
  const a = harnessById('antigravity');
  assert.deepEqual(a.headlessArgs, ['--mode', 'plan']);
  assert.equal(a.promptDelivery, 'argValue');
  assert.equal(a.printFlag, '--print');
  assert.equal(a.isolatedCwd, true);
  for (const t of a.headlessArgs) assert.ok(!['--sandbox', '--disable-slash-commands'].includes(t));
  const c = harnessById('codex');
  assert.deepEqual(c.headlessArgs, ['exec', '--sandbox', 'read-only', '--skip-git-repo-check', '--ephemeral', '--ignore-user-config', '--ignore-rules', '--color', 'never']);
  assert.equal(c.promptDelivery, 'stdin');
  assert.equal(c.stdinMarker, '-');
});

test('claude row uses the neutral system prompt', () => {
  const args = harnessById('claude').headlessArgs;
  assert.equal(args[args.indexOf('--system-prompt') + 1], NEUTRAL_SYSTEM_PROMPT);
});

test('gemini-cli no longer exists', () => assert.equal(harnessById('gemini-cli'), null));

test('direct harness is commandless', () => {
  const d = harnessById('direct');
  assert.equal(d.command, null);
  assert.deepEqual(d.wire, ['openai', 'anthropic', 'gemini']);
});

test('packages catalog', () => {
  assert.deepEqual(PACKAGES.map(p => p.id), ['claude', 'antigravity', 'codex', 'opencode', 'ollama', 'supercollider']);
  assert.deepEqual(packageById('ollama').install.platforms, ['darwin']);
  assert.equal(packageById('nope'), null);
});

test('compatibilityMatrix covers every pair', () => {
  const m = compatibilityMatrix();
  for (const h of HARNESSES) for (const b of BACKENDS) assert.equal(typeof m[h.id][b.id].ok, 'boolean');
  assert.equal(m.claude.splash.ok, true);
});

test('catalogs are frozen', () => {
  assert.ok(Object.isFrozen(HARNESSES) && Object.isFrozen(BACKENDS) && Object.isFrozen(PACKAGES));
});

test('opencode harness: `opencode run` with the plan agent, prompt on stdin, images as --file', () => {
  const h = harnessById('opencode');
  assert.equal(h.command, 'opencode');
  assert.equal(h.packageId, 'opencode');
  assert.deepEqual(h.headlessArgs, ['run', '--standalone', '--agent', 'plan', '--archived', '--format', 'default']);
  assert.equal(h.promptDelivery, 'stdin');
  assert.equal(h.stdinMarker, undefined);
  assert.equal(h.modelFlag, '--model');
  assert.equal(h.isolatedCwd, true);
  assert.deepEqual(h.imageInput, { kind: 'file-flag', flag: '--file' });
  assert.deepEqual(h.listModels, { args: ['models', '--standalone'], format: 'lines' });
  assert.ok(!h.headlessArgs.includes('--auto'));
});

test('opencode runs only on its own configured providers', () => {
  assert.equal(compatible(harnessById('opencode'), backendById('opencode-account')).ok, true);
  for (const b of ['splash', 'ollama', 'anthropic-api', 'openai-api', 'claude-subscription', 'nvidia-nim'])
    assert.equal(compatible(harnessById('opencode'), backendById(b)).ok, false, b);
  assert.equal(compatible(harnessById('direct'), backendById('opencode-account')).ok, false);
  const b = backendById('opencode-account');
  assert.equal(b.family, 'subscription');
  assert.equal(b.harnessOnly, 'opencode');
});

test('opencode package installs from npm and signs in with auth login', () => {
  const p = packageById('opencode');
  assert.deepEqual(p.install, { kind: 'npm', package: '@opencode/cli' });
  assert.deepEqual(p.signIn.args, ['auth', 'login']);
  assert.deepEqual(p.versionArgs, ['--version']);
});

test('nvidia-nim is an OpenAI-compatible API backend with a required key', () => {
  const b = backendById('nvidia-nim');
  assert.equal(b.family, 'api');
  assert.deepEqual(b.wire, ['openai']);
  assert.equal(b.defaultEndpoint, 'https://integrate.api.nvidia.com/v1');
  assert.equal(b.credential.required, true);
  assert.equal(b.catalog, 'probe');
  assert.equal(b.embeddings, false);
  assert.equal(compatible(harnessById('direct'), backendById('nvidia-nim')).ok, true);
  assert.equal(compatible(harnessById('claude'), backendById('nvidia-nim')).ok, false);
  assert.equal(compatible(harnessById('codex'), backendById('nvidia-nim')).ok, false);
});

test('every backend declares a vision capability; every harness declares how it takes images', () => {
  const allowed = [true, false, 'per-model'];
  for (const b of BACKENDS) assert.ok(allowed.includes(b.vision), `${b.id}: ${b.vision}`);
  const byId = Object.fromEntries(BACKENDS.map(b => [b.id, b.vision]));
  assert.deepEqual(byId, {
    splash: 'per-model', ollama: 'per-model', 'anthropic-api': true, 'openai-api': true, 'gemini-api': true,
    'openai-compatible': 'per-model', 'nvidia-nim': 'per-model', 'claude-subscription': true,
    'antigravity-subscription': false, 'codex-subscription': true, 'opencode-account': 'per-model',
  });
  const inputs = Object.fromEntries(HARNESSES.map(h => [h.id, h.imageInput?.kind ?? null]));
  assert.deepEqual(inputs, { claude: 'stream-json', antigravity: null, codex: 'file-flag', opencode: 'file-flag', direct: 'wire' });
});
