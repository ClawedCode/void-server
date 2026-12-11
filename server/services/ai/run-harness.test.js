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

const withEnv = (vars, fn) => {
  const prior = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  Object.assign(process.env, vars);
  try { return fn(); } finally {
    for (const [k, v] of Object.entries(prior)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
};

test('claude x splash: model flag, model env, stdin, scrubbed env', () => {
  const i = withEnv({ OPENAI_API_KEY: 'leak' }, () => inv(preset('claude', 'splash', { light: 'inkling2-mini' }), 'hi', 'light'));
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
  // R35: the user's config.toml (MCP servers, profiles) and execpolicy rules are never loaded.
  assert.ok(i.args.includes('--ignore-user-config'));
  assert.ok(i.args.includes('--ignore-rules'));
  assert.ok(i.args.indexOf('--ignore-user-config') < i.args.indexOf('-'));
});

test('unsafe argv refused without spawning', async () => {
  const p = preset('codex', 'codex-subscription', {});
  const resolved = materialize(p, { runtimes: {}, env: {} }).resolved;
  resolved.args = [...resolved.args, '--dangerously-bypass-approvals-and-sandbox'];
  assert.throws(() => buildInvocation(p, resolved, 'x'), /forbidden/);
  // Through runHarness: a model id carrying a forbidden token is refused before spawn.
  let spawned = false;
  const r = await runHarness(preset('codex', 'codex-subscription', { medium: '--dangerously-x' }), 'x', {
    timeoutMs: 100, spawnImpl: () => { spawned = true; return fakeChild(); },
  });
  assert.equal(r.success, false);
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

test('child env is an allowlist', () => {
  const i = withEnv({
    ANTHROPIC_BASE_URL: 'http://evil', CLAUDE_CODE_USE_BEDROCK: '1', CLAUDECODE: '1',
    GOOGLE_APPLICATION_CREDENTIALS: '/x', PATH: process.env.PATH || '/bin', HOME: process.env.HOME || '/h',
  }, () => inv(preset('claude', 'claude-subscription'), 'hi'));
  for (const k of ['ANTHROPIC_BASE_URL', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDECODE', 'GOOGLE_APPLICATION_CREDENTIALS']) {
    assert.equal(i.env[k], undefined, k);
  }
  assert.ok(i.env.PATH);
  assert.ok(i.env.HOME);
});

test('NUL prompt via agy resolves failure without spawning', async () => {
  let spawned = false;
  const r = await runHarness(preset('antigravity', 'antigravity-subscription'), 'a\u0000b', {
    spawnImpl: () => { spawned = true; return fakeChild(); },
  });
  assert.equal(r.success, false);
  assert.equal(spawned, false);
});

test('synchronous spawn throw resolves failure', async () => {
  const r = await runHarness(preset('claude', 'claude-subscription'), 'hi', {
    timeoutMs: 100, spawnImpl: () => { throw new Error('boom'); },
  });
  assert.equal(r.success, false);
  assert.match(r.error, /boom/);
});

test('spawn error event resolves failure', async () => {
  const r = await runHarness(preset('claude', 'claude-subscription'), 'hi', {
    timeoutMs: 1000,
    spawnImpl: () => { const c = fakeChild({ hang: true }); setImmediate(() => c.emit('error', new Error('ENOENT'))); return c; },
  });
  assert.equal(r.success, false);
  assert.match(r.error, /ENOENT/);
});

test('invalid model ids are rejected without spawning', async () => {
  for (const bad of ['--mcp-config=x', 'a b']) {
    let spawned = false;
    const r = await runHarness(preset('claude', 'claude-subscription', { medium: bad }), 'hi', {
      timeoutMs: 100, spawnImpl: () => { spawned = true; return fakeChild(); },
    });
    assert.equal(r.success, false);
    assert.equal(r.error, 'Invalid model id');
    assert.equal(spawned, false);
  }
});

test('spawn options hide windows', async () => {
  let o;
  await runHarness(preset('claude', 'claude-subscription'), 'hi', { timeoutMs: 1000, spawnImpl: (c, a, opts) => { o = opts; return fakeChild(); } });
  assert.equal(o.windowsHide, true);
});

test('claude does not duplicate a pinned --model', () => {
  const p = preset('claude', 'claude-subscription', { medium: 'sonnet-x' });
  const resolved = materialize(p, { runtimes: {}, env: {} }).resolved;
  resolved.args = [...resolved.args, '--model', 'pinned'];
  const i = buildInvocation(p, resolved, 'hi');
  assert.equal(i.args.filter((a) => a === '--model').length, 1);
});

test('forbidden-argument message truncates the token', () => {
  const p = preset('codex', 'codex-subscription', {});
  const resolved = materialize(p, { runtimes: {}, env: {} }).resolved;
  resolved.args = [...resolved.args, '--dangerously-' + 'x'.repeat(200)];
  assert.throws(() => buildInvocation(p, resolved, 'hi'), (e) => /forbidden/.test(e.message) && e.message.length < 120);
});

test('getModels: non-JSON local response resolves error', async () => {
  const p = new HarnessProvider(preset('claude', 'splash'), {
    fetchImpl: async () => ({ ok: true, json: async () => { throw new SyntaxError('bad'); } }),
  });
  const r = await p.getModels();
  assert.equal(r.success, false);
});

test('the output cap defaults to 50 MiB of combined stdout and stderr', () => {
  const { OUTPUT_LIMIT_BYTES } = require('./run-harness');
  assert.equal(OUTPUT_LIMIT_BYTES, 50 * 1024 * 1024);
});

test('output past the cap kills the process group and fails with output-limit', async () => {
  const child = fakeChild({ hang: true });
  const groupKills = [];
  const pending = runHarness(preset('claude', 'claude-subscription'), 'hi', {
    timeoutMs: 5000,
    maxOutputBytes: 1000,
    spawnImpl: () => child,
    killGroup: (pid, sig) => groupKills.push([pid, sig]),
  });
  child.stdout.emit('data', Buffer.alloc(600, 'a'));
  child.stderr.emit('data', Buffer.alloc(300, 'b'));
  assert.deepEqual(child.kills, []);
  child.stderr.emit('data', Buffer.alloc(200, 'c'));
  const r = await pending;
  assert.equal(r.success, false);
  assert.equal(r.errorCode, 'output-limit');
  assert.match(r.error, /output-limit/);
  assert.deepEqual(child.kills, ['SIGKILL']);
  if (process.platform !== 'win32') assert.deepEqual(groupKills, [[-child.pid, 'SIGKILL']]);
  // Output arriving after the kill is ignored.
  child.stdout.emit('data', Buffer.alloc(10, 'z'));
});

test('output at exactly the cap is kept; multibyte text split across chunks survives', async () => {
  const text = 'héllo wörld';
  const bytes = Buffer.from(text);
  const child = fakeChild({ hang: true });
  const pending = runHarness(preset('claude', 'claude-subscription'), 'hi', {
    timeoutMs: 5000, maxOutputBytes: bytes.length, spawnImpl: () => child,
  });
  child.stdout.emit('data', bytes.subarray(0, 2));
  child.stdout.emit('data', bytes.subarray(2));
  child.emit('close', 0);
  const r = await pending;
  assert.equal(r.success, true);
  assert.equal(r.content, text);
});

test('a harness timeout carries errorCode timeout', async () => {
  const r = await runHarness(preset('claude', 'claude-subscription'), 'hi', {
    timeoutMs: 20, spawnImpl: () => fakeChild({ hang: true }), killGroup: () => {},
  });
  assert.equal(r.errorCode, 'timeout');
});
