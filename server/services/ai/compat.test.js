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
  assert.deepEqual(PACKAGES.map(p => p.id), ['claude', 'antigravity', 'codex', 'ollama']);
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
