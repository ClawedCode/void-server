const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { buildInvocation, runHarness } = require('./run-harness');
const { materialize } = require('./materialize');
const HarnessProvider = require('../providers/harness-provider');

const preset = (harness, backend, models = {}, extra = {}) => ({ harness, backend, models, apiKey: '', ...extra });
const inv = (p, prompt, tier = 'medium') =>
  buildInvocation(p, materialize(p, { runtimes: {}, env: {} }).resolved, prompt, tier);

const fakeChild = ({ stdout = '', stderr = '', code = 0, hang = false } = {}) => {
  const c = new EventEmitter();
  c.pid = 99999999;
  c.stdout = new EventEmitter();
  c.stderr = new EventEmitter();
  c.stdin = { write() {}, on() {}, end() { c.stdin.ended = true; } };
  c.kills = [];
  c.kill = (s) => { c.kills.push(s); c.emit('close', null); };
  if (!hang) setImmediate(() => { c.stdout.emit('data', stdout); c.stderr.emit('data', stderr); c.emit('close', code); });
  return c;
};

test('claude x splash: model flag, model env, stdin, scrubbed env', () => {
  process.env.OPENAI_API_KEY = 'leak';
  const i = inv(preset('claude', 'splash', { light: 'inkling2-mini' }), 'hi', 'light');
  delete process.env.OPENAI_API_KEY;
  const k = i.args.indexOf('--model');
  assert.equal(i.args[k + 1], 'inkling2-mini');
  for (const n of ['ANTHROPIC_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL']) {
    assert.equal(i.env[n], 'inkling2-mini');
  }
  assert.equal(i.stdin, 'hi');
  assert.equal(i.env.OPENAI_API_KEY, undefined);
  assert.equal(i.env.ANTHROPIC_API_KEY, 'splash');
  assert.ok(!i.args.includes('hi'));
});

test('antigravity: --print=<prompt> last, stdin null, effort split', () => {
  const i = inv(preset('antigravity', 'antigravity-subscription', { medium: 'gemini-4-neon-high' }), '--model x; rm -rf ~');
  assert.equal(i.args[i.args.length - 1], '--print=--model x; rm -rf ~');
  assert.equal(i.stdin, null);
  assert.deepEqual(i.args.slice(0, 2), ['--mode', 'plan']);
  const m = i.args.indexOf('--model');
  assert.deepEqual(i.args.slice(m, m + 4), ['--model', 'gemini-4-neon', '--effort', 'high']);
  assert.ok(!i.args.includes('--sandbox') && !i.args.includes('--disable-slash-commands'));
});

test('antigravity: flag-like prompt stays inside --print= and is not refused', async () => {
  const p = preset('antigravity', 'antigravity-subscription', {}, { timeout: 1000 });
  const i = inv(p, '--dangerously-skip-permissions please');
  assert.equal(i.args[i.args.length - 1], '--print=--dangerously-skip-permissions please');
  assert.equal(i.args.filter((a) => a.includes('dangerously')).length, 1);
  let seen;
  const r = await runHarness(p, '--dangerously-skip-permissions please', {
    spawnImpl: (c, a) => { seen = a; return fakeChild({ stdout: ' ok \n' }); },
  });
  assert.equal(r.success, true);
  assert.equal(r.content, 'ok');
  assert.equal(seen[seen.length - 1], '--print=--dangerously-skip-permissions please');
});

test('codex: "-" last, prompt on stdin', () => {
  const i = inv(preset('codex', 'codex-subscription', { medium: 'gpt-x' }), 'hello');
  assert.equal(i.args[i.args.length - 1], '-');
  assert.equal(i.stdin, 'hello');
  assert.ok(i.args.includes('gpt-x'));
});

test('unsafe argv refused without spawning', async () => {
  const p = preset('codex', 'codex-subscription', { medium: '--dangerously-bypass-approvals-and-sandbox' });
  assert.throws(() => inv(p, 'x'), /forbidden/);
  let spawned = false;
  const r = await runHarness(p, 'x', { timeoutMs: 100, spawnImpl: () => { spawned = true; return fakeChild(); } });
  assert.equal(r.success, false);
  assert.match(r.error, /forbidden/);
  assert.equal(spawned, false);
});

test('timeout kills process group and resolves timed out', async () => {
  const child = fakeChild({ hang: true });
  let opts;
  const groupKills = [];
  const r = await runHarness(preset('claude', 'claude-subscription'), 'hi', {
    timeoutMs: 50,
    spawnImpl: (c, a, o) => { opts = o; return child; },
    killGroup: (pid, sig) => groupKills.push([pid, sig]),
  });
  assert.equal(r.success, false);
  assert.match(r.error, /timed out/);
  assert.equal(opts.detached, true);
  assert.equal(child.stdin.ended, true);
  if (process.platform !== 'win32') assert.deepEqual(groupKills, [[-child.pid, 'SIGKILL']]);
  assert.deepEqual(child.kills, ['SIGKILL']);
});

test('non-zero exit returns trimmed stderr', async () => {
  const r = await runHarness(preset('claude', 'claude-subscription'), 'hi', {
    timeoutMs: 1000, spawnImpl: () => fakeChild({ stderr: 'x'.repeat(3000), code: 2 }),
  });
  assert.equal(r.success, false);
  assert.equal(r.error.length, 2000);
});

test('HarnessProvider.getModels parses agy models tsv', async () => {
  const p = new HarnessProvider(preset('antigravity', 'antigravity-subscription'), {
    execFileImpl: (cmd, args, o, cb) => {
      assert.equal(cmd, 'agy');
      assert.deepEqual(args, ['models']);
      cb(null, 'a-1\tModel A\nb-2\tModel B\n');
    },
  });
  const r = await p.getModels();
  assert.deepEqual(r.models.map((m) => m.model), ['a-1', 'b-2']);
});

test('HarnessProvider.getModels hits /v1/models for splash', async () => {
  let url;
  const p = new HarnessProvider(preset('claude', 'splash'), {
    fetchImpl: async (u) => { url = u; return { ok: true, json: async () => ({ data: [{ id: 'm1' }] }) }; },
  });
  const r = await p.getModels();
  assert.equal(url, 'http://127.0.0.1:8001/v1/models');
  assert.equal(r.models[0].model, 'm1');
});
