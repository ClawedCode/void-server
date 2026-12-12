// runHarness options for callers that run a harness somewhere other than its isolated directory and watch it
// (the checkout capability's agent console): cwd, onOutput, signal and the exit code in the result.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('node:events');
const { runHarness } = require('./run-harness');

const preset = (harness, backend, extra = {}) => ({ harness, backend, models: {}, apiKey: '', timeout: 2000, ...extra });

const fakeChild = ({ chunks = [], code = 0, hang = false } = {}) => {
  const c = new EventEmitter();
  c.pid = 99999999;
  c.stdout = new EventEmitter();
  c.stderr = new EventEmitter();
  c.stdin = { write() {}, on() {}, end() {} };
  c.kills = [];
  c.kill = (s) => { c.kills.push(s); c.emit('close', null); };
  if (!hang) {
    setImmediate(() => {
      for (const [stream, data] of chunks) c[stream].emit('data', data);
      c.emit('close', code);
    });
  }
  return c;
};

test('cwd replaces the isolated working directory and is not created', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-cwd-'));
  let opts;
  const r = await runHarness(preset('codex', 'codex-subscription'), 'hi', {
    cwd: dir,
    spawnImpl: (c, a, o) => { opts = o; return fakeChild({ chunks: [['stdout', 'ok']] }); },
  });
  assert.equal(r.success, true);
  assert.equal(opts.cwd, dir);
  const missing = path.join(dir, 'nope');
  const refused = await runHarness(preset('codex', 'codex-subscription'), 'hi', {
    cwd: missing,
    spawnImpl: () => { throw new Error('must not spawn'); },
  });
  assert.equal(refused.success, false);
  assert.match(refused.error, /working directory/);
  assert.equal(fs.existsSync(missing), false);
});

test('onOutput gets decoded chunks per stream as they arrive, multibyte splits included', async () => {
  const seen = [];
  const euro = Buffer.from('€');
  const r = await runHarness(preset('codex', 'codex-subscription'), 'hi', {
    onOutput: (text, stream) => seen.push([stream, text]),
    spawnImpl: () => fakeChild({ chunks: [['stdout', euro.subarray(0, 1)], ['stdout', Buffer.concat([euro.subarray(1), Buffer.from(' done')])], ['stderr', 'warn']] }),
  });
  assert.equal(r.success, true);
  assert.equal(r.content, '€ done');
  assert.equal(seen.filter(([s]) => s === 'stdout').map(([, t]) => t).join(''), '€ done');
  assert.deepEqual(seen.filter(([s]) => s === 'stderr'), [['stderr', 'warn']]);
});

test('the exit code is part of the result', async () => {
  const ok = await runHarness(preset('codex', 'codex-subscription'), 'hi', { spawnImpl: () => fakeChild({ chunks: [['stdout', 'x']] }) });
  assert.equal(ok.exitCode, 0);
  const failed = await runHarness(preset('codex', 'codex-subscription'), 'hi', { spawnImpl: () => fakeChild({ chunks: [['stderr', 'bad']], code: 3 }) });
  assert.equal(failed.success, false);
  assert.equal(failed.exitCode, 3);
});

test('aborting the signal kills the process group and resolves cancelled', async () => {
  const child = fakeChild({ hang: true });
  const groupKills = [];
  const controller = new AbortController();
  const pending = runHarness(preset('codex', 'codex-subscription'), 'hi', {
    signal: controller.signal,
    spawnImpl: () => child,
    killGroup: (pid, sig) => groupKills.push([pid, sig]),
  });
  setImmediate(() => controller.abort());
  const r = await pending;
  assert.equal(r.success, false);
  assert.equal(r.errorCode, 'cancelled');
  assert.deepEqual(child.kills, ['SIGKILL']);
  if (process.platform !== 'win32') assert.deepEqual(groupKills, [[-child.pid, 'SIGKILL']]);
});

test('an already aborted signal never spawns', async () => {
  const controller = new AbortController();
  controller.abort();
  const r = await runHarness(preset('codex', 'codex-subscription'), 'hi', {
    signal: controller.signal,
    spawnImpl: () => { throw new Error('must not spawn'); },
  });
  assert.equal(r.errorCode, 'cancelled');
});
