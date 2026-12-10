const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const { registerSigninTerminal, lazyRequire } = require('./signin-terminal');

function setup({ address = '127.0.0.1', docker = false, ptyImpl, which, idleMs } = {}) {
  const socket = new EventEmitter();
  socket.handshake = { address, headers: {} };
  const out = [];
  const realEmit = EventEmitter.prototype.emit.bind(socket);
  socket.emit = (ev, ...a) => { out.push([ev, ...a]); };
  const calls = { spawn: [], write: [], resize: [], kill: 0 };
  let dataCb; let exitCb;
  const pty = ptyImpl === undefined ? {
    spawn: (...args) => {
      calls.spawn.push(args);
      return {
        onData: (cb) => { dataCb = cb; }, onExit: (cb) => { exitCb = cb; },
        write: (d) => calls.write.push(d), resize: (c, r) => calls.resize.push([c, r]),
        kill: () => { calls.kill += 1; },
      };
    },
  } : ptyImpl;
  registerSigninTerminal(socket, { ptyImpl: pty, isDocker: () => docker, which: which || (() => ({ path: '/x' })), idleMs });
  const send = (ev, p) => realEmit(ev, p);
  return { socket, out, calls, send, data: (d) => dataCb(d), exit: (c) => exitCb({ exitCode: c }) };
}

test('antigravity spawns agy login with allowlisted env and home cwd', () => {
  const t = setup();
  t.send('terminal:open', { packageId: 'antigravity' });
  assert.deepEqual(t.calls.spawn[0][0], 'agy');
  assert.deepEqual(t.calls.spawn[0][1], ['login']);
  assert.deepEqual(Object.keys(t.calls.spawn[0][2].env).sort(), ['HOME', 'LANG', 'PATH', 'SHELL', 'TERM', 'USER']);
  assert.equal(t.calls.spawn[0][2].cwd, require('os').homedir());
  assert.deepEqual(t.out[0], ['terminal:opened', { packageId: 'antigravity' }]);
});

test('R24: claude spawns auth login', () => {
  const t = setup();
  t.send('terminal:open', { packageId: 'claude' });
  assert.deepEqual(t.calls.spawn[0].slice(0, 2), ['claude', ['auth', 'login']]);
});

test('unknown package, non-loopback, missing pty, docker, not installed all error without spawn', () => {
  const cases = [
    [{}, { packageId: 'nope' }, /Unknown/],
    [{ address: '10.0.0.2' }, { packageId: 'claude' }, /local/],
    [{ ptyImpl: null }, { packageId: 'claude' }, /not available/],
    [{ docker: true }, { packageId: 'claude' }, /^Not available in the Docker image$/],
    [{ which: () => null }, { packageId: 'codex' }, /Codex CLI is not installed/],
  ];
  for (const [o, p, re] of cases) {
    const t = setup(o);
    t.send('terminal:open', p);
    assert.equal(t.out[0][0], 'terminal:error');
    assert.match(t.out[0][1].message, re);
    assert.equal(t.calls.spawn.length, 0);
  }
});

test('client-supplied command/cwd/args/env are ignored', () => {
  const t = setup();
  t.send('terminal:open', { packageId: 'codex', command: 'bash', args: ['-i'], cwd: '/', env: { A: '1' } });
  assert.equal(t.calls.spawn[0][0], 'codex');
  assert.deepEqual(t.calls.spawn[0][1], ['login']);
  assert.equal(t.calls.spawn[0][2].env.A, undefined);
});

test('disconnect and close kill the pty; input after exit is ignored', () => {
  const t = setup();
  t.send('terminal:open', { packageId: 'codex' });
  t.send('disconnect');
  assert.equal(t.calls.kill, 1);
  const u = setup();
  u.send('terminal:open', { packageId: 'codex' });
  u.send('terminal:close');
  assert.equal(u.calls.kill, 1);
  const v = setup();
  v.send('terminal:input', 'x');
  v.send('terminal:open', { packageId: 'codex' });
  v.exit(0);
  assert.deepEqual(v.out.at(-1), ['terminal:exit', { code: 0 }]);
  v.send('terminal:input', 'x');
  assert.deepEqual(v.calls.write, []);
});

test('input over 4 KB is dropped; output passes through unmodified', () => {
  const t = setup();
  t.send('terminal:open', { packageId: 'codex' });
  t.send('terminal:input', 'a'.repeat(4096));
  t.send('terminal:input', 'a'.repeat(4097));
  t.send('terminal:input', 42);
  assert.equal(t.calls.write.length, 1);
  t.data('visit https://x.test/code?c=1 in /Users/me');
  assert.deepEqual(t.out.at(-1), ['terminal:output', 'visit https://x.test/code?c=1 in /Users/me']);
});

test('resize clamps and ignores non-integers', () => {
  const t = setup();
  t.send('terminal:open', { packageId: 'codex' });
  t.send('terminal:resize', { cols: 1, rows: 9999 });
  t.send('terminal:resize', { cols: 100.5, rows: 30 });
  t.send('terminal:resize', { cols: '80', rows: 24 });
  t.send('terminal:resize', { cols: 120, rows: 40 });
  assert.deepEqual(t.calls.resize, [[20, 200], [120, 40]]);
});

test('idle timeout kills pty and emits exit null', async () => {
  const t = setup({ idleMs: 20 });
  t.send('terminal:open', { packageId: 'codex' });
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(t.calls.kill, 1);
  assert.equal(t.out.at(-2)[0], 'terminal:output');
  assert.deepEqual(t.out.at(-1), ['terminal:exit', { code: null }]);
});

test('lazyRequire returns null for a missing module', () => {
  assert.equal(lazyRequire('definitely-not-a-module-xyz'), null);
});
