const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const os = require('os');
const { registerSigninTerminal, lazyRequire } = require('./signin-terminal');

const OK_HELP = async () => ({ stdout: 'Usage: tool login - sign in to your account', stderr: '' });
const wait = (ms = 10) => new Promise((r) => setTimeout(r, ms));

function setup({ address = '127.0.0.1', docker = false, ptyImpl, which, idleMs, maxMs, killMs, execFile, spawnThrows, resizeThrows } = {}) {
  const socket = new EventEmitter();
  socket.handshake = { address, headers: { host: '127.0.0.1:4420' } };
  const out = [];
  const realEmit = EventEmitter.prototype.emit.bind(socket);
  socket.emit = (ev, ...a) => { out.push([ev, ...a]); };
  const calls = { spawn: [], write: [], resize: [], kill: 0, sigs: [], exec: [] };
  let dataCb; let exitCb;
  const pty = ptyImpl === undefined ? {
    spawn: (...args) => {
      if (spawnThrows) throw new Error('posix_spawnp failed.');
      calls.spawn.push(args);
      return {
        onData: (cb) => { dataCb = cb; }, onExit: (cb) => { exitCb = cb; },
        write: (d) => calls.write.push(d),
        resize: (c, r) => { if (resizeThrows) throw new Error('gone'); calls.resize.push([c, r]); },
        kill: (sig) => { calls.kill += 1; calls.sigs.push(sig); },
      };
    },
  } : ptyImpl;
  registerSigninTerminal(socket, {
    ptyImpl: pty, isDocker: () => docker, idleMs, maxMs, killMs,
    which: which || ((n) => ({ path: `/usr/bin/${n}` })),
    execFile: execFile || (async (...a) => { calls.exec.push(a); return OK_HELP(); }),
  });
  return {
    socket, out, calls, send: (ev, p) => realEmit(ev, p),
    open: async (p) => { realEmit('terminal:open', p); await wait(); },
    data: (d) => dataCb(d), exit: (c) => exitCb({ exitCode: c }),
  };
}

test('antigravity spawns absolute agy path with login, allowlisted env and home cwd', async () => {
  const t = setup();
  await t.open({ packageId: 'antigravity' });
  assert.equal(t.calls.spawn[0][0], '/usr/bin/agy');
  assert.deepEqual(t.calls.spawn[0][1], ['login']);
  assert.deepEqual(Object.keys(t.calls.spawn[0][2].env).sort(), ['HOME', 'LANG', 'PATH', 'SHELL', 'TERM', 'USER']);
  assert.ok(t.calls.spawn[0][2].env.PATH.split(':').every((d) => d.startsWith('/')));
  assert.equal(t.calls.spawn[0][2].cwd, os.homedir());
  assert.deepEqual(t.out[0], ['terminal:opened', { packageId: 'antigravity' }]);
});

test('R24: claude spawns auth login; preflight runs the same argv with --help', async () => {
  const t = setup();
  await t.open({ packageId: 'claude' });
  assert.deepEqual(t.calls.spawn[0].slice(0, 2), ['/usr/bin/claude', ['auth', 'login']]);
  assert.deepEqual(t.calls.exec[0].slice(0, 2), ['/usr/bin/claude', ['auth', 'login', '--help']]);
  assert.equal(t.calls.exec[0][2].timeout, 3000);
});

test('spawn receives an absolute path even if which returns a relative one', async () => {
  const t = setup({ which: () => ({ path: 'bin/codex' }) });
  await t.open({ packageId: 'codex' });
  assert.ok(require('path').isAbsolute(t.calls.spawn[0][0]));
});

test('errors without spawn: unknown, non-loopback, no pty, docker, not installed, bad payloads', async () => {
  const cases = [
    [{}, { packageId: 'nope' }, /Unknown/],
    [{}, null, /Unknown/],
    [{}, 'claude', /Unknown/],
    [{ address: '10.0.0.2' }, { packageId: 'claude' }, /local/],
    [{ ptyImpl: null }, { packageId: 'claude' }, /not available/],
    [{ docker: true }, { packageId: 'claude' }, /^Not available in the Docker image$/],
    [{ which: () => null }, { packageId: 'codex' }, /Codex CLI is not installed/],
  ];
  for (const [o, p, re] of cases) {
    const t = setup(o);
    await t.open(p);
    assert.equal(t.out[0][0], 'terminal:error');
    assert.match(t.out[0][1].message, re);
    assert.equal(t.calls.spawn.length, 0);
  }
});

test('preflight: failure, no sign-in text and timeout all refuse with update message', async () => {
  const variants = [
    async () => { throw new Error('exit 1'); },
    async () => ({ stdout: 'starts an interactive coding session', stderr: '' }),
    async () => { const e = new Error('timed out'); e.killed = true; throw e; },
  ];
  for (const execFile of variants) {
    const t = setup({ execFile });
    await t.open({ packageId: 'codex' });
    assert.deepEqual(t.out[0], ['terminal:error', { message: 'Codex CLI is too old to sign in here; update it in Software' }]);
    assert.equal(t.calls.spawn.length, 0);
  }
});

test('spawn throwing replies terminal:error and leaves no terminal behind', async () => {
  const t = setup({ spawnThrows: true });
  await t.open({ packageId: 'codex' });
  assert.deepEqual(t.out[0], ['terminal:error', { message: 'Could not start the sign-in terminal' }]);
  t.send('terminal:input', 'x');
  assert.deepEqual(t.calls.write, []);
  await t.open({ packageId: 'codex' });
  assert.equal(t.out[1][1].message, 'Could not start the sign-in terminal');
});

test('double open is refused, including during the preflight await', async () => {
  let release;
  const slow = () => new Promise((r) => { release = () => r(OK_HELP()); });
  const t = setup({ execFile: slow });
  t.send('terminal:open', { packageId: 'codex' });
  t.send('terminal:open', { packageId: 'codex' });
  assert.deepEqual(t.out[0], ['terminal:error', { message: 'A terminal is already open' }]);
  release();
  await wait();
  assert.equal(t.calls.spawn.length, 1);
  await t.open({ packageId: 'codex' });
  assert.equal(t.calls.spawn.length, 1);
  assert.equal(t.out.at(-1)[0], 'terminal:error');
});

test('disconnect during preflight never spawns', async () => {
  let release;
  const t = setup({ execFile: () => new Promise((r) => { release = () => r(OK_HELP()); }) });
  t.send('terminal:open', { packageId: 'codex' });
  t.send('disconnect');
  release();
  await wait();
  assert.equal(t.calls.spawn.length, 0);
});

test('client-supplied command/cwd/args/env are ignored', async () => {
  const t = setup();
  await t.open({ packageId: 'codex', command: 'bash', args: ['-i'], cwd: '/', env: { A: '1' } });
  assert.equal(t.calls.spawn[0][0], '/usr/bin/codex');
  assert.deepEqual(t.calls.spawn[0][1], ['login']);
  assert.equal(t.calls.spawn[0][2].env.A, undefined);
});

test('disconnect and close send SIGHUP then SIGKILL; input after exit is ignored', async () => {
  const t = setup({ killMs: 20 });
  await t.open({ packageId: 'codex' });
  t.send('disconnect');
  assert.deepEqual(t.calls.sigs, ['SIGHUP']);
  await wait(60);
  assert.deepEqual(t.calls.sigs, ['SIGHUP', 'SIGKILL']);
  const u = setup();
  await u.open({ packageId: 'codex' });
  u.send('terminal:close');
  assert.deepEqual(u.calls.sigs, ['SIGHUP']);
  const v = setup();
  v.send('terminal:input', 'x');
  await v.open({ packageId: 'codex' });
  v.exit(0);
  assert.deepEqual(v.out.at(-1), ['terminal:exit', { code: 0 }]);
  v.send('terminal:input', 'x');
  assert.deepEqual(v.calls.write, []);
});

test('SIGKILL is not sent once the process exited', async () => {
  const t = setup({ killMs: 30 });
  await t.open({ packageId: 'codex' });
  t.send('terminal:close');
  t.exit(0);
  await wait(60);
  assert.deepEqual(t.calls.sigs, ['SIGHUP']);
});

test('input over 4 KB is dropped; output passes through unmodified', async () => {
  const t = setup();
  await t.open({ packageId: 'codex' });
  t.send('terminal:input', 'a'.repeat(4096));
  t.send('terminal:input', 'a'.repeat(4097));
  t.send('terminal:input', 42);
  assert.equal(t.calls.write.length, 1);
  t.data('visit https://x.test/code?c=1 in /home/me');
  assert.deepEqual(t.out.at(-1), ['terminal:output', 'visit https://x.test/code?c=1 in /home/me']);
});

test('resize clamps, ignores non-integers and bad payloads, survives a throwing pty', async () => {
  const t = setup();
  await t.open({ packageId: 'codex' });
  for (const p of [{ cols: 1, rows: 9999 }, { cols: 100.5, rows: 30 }, { cols: '80', rows: 24 }, null, 'x', { cols: 120, rows: 40 }]) {
    t.send('terminal:resize', p);
  }
  assert.deepEqual(t.calls.resize, [[20, 200], [120, 40]]);
  const u = setup({ resizeThrows: true });
  await u.open({ packageId: 'codex' });
  assert.doesNotThrow(() => u.send('terminal:resize', { cols: 80, rows: 24 }));
});

test('idle timeout kills pty and emits exit null', async () => {
  const t = setup({ idleMs: 20 });
  await t.open({ packageId: 'codex' });
  await wait(80);
  assert.equal(t.calls.kill, 1);
  assert.equal(t.out.at(-2)[0], 'terminal:output');
  assert.deepEqual(t.out.at(-1), ['terminal:exit', { code: null }]);
});

test('hard session cap fires despite activity', async () => {
  const t = setup({ maxMs: 60 });
  await t.open({ packageId: 'codex' });
  for (let i = 0; i < 4; i += 1) { t.send('terminal:input', 'x'); await wait(25); }
  assert.equal(t.calls.kill, 1);
  assert.match(t.out.at(-2)[1], /time limit/);
  assert.deepEqual(t.out.at(-1), ['terminal:exit', { code: null }]);
});

test('timers are cleared on exit', async () => {
  const t = setup({ maxMs: 20, idleMs: 20 });
  await t.open({ packageId: 'codex' });
  t.exit(0);
  await wait(60);
  assert.equal(t.calls.kill, 0);
});

test('lazyRequire returns null for a missing module', () => {
  assert.equal(lazyRequire('definitely-not-a-module-xyz'), null);
});

// R32 over a real socket.io connection: a page on another site connects from 127.0.0.1 but carries its Origin.
test('R32: a real socket.io connection with a foreign Origin gets terminal:error on terminal:open', async (t) => {
  const http = require('node:http');
  const { Server } = require('socket.io');
  const { io: connect } = require('socket.io-client');
  const server = http.createServer();
  const io = new Server(server);
  let spawned = 0;
  io.on('connection', (socket) => registerSigninTerminal(socket, {
    ptyImpl: { spawn: () => { spawned += 1; throw new Error('must not spawn'); } }, isDocker: () => false,
    which: (n) => ({ path: `/usr/bin/${n}` }), execFile: OK_HELP,
  }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const clients = [];
  t.after(() => { clients.forEach((c) => c.close()); io.close(); server.close(); });
  const url = `http://127.0.0.1:${server.address().port}`;

  const openWith = (extraHeaders) => new Promise((resolve, reject) => {
    const client = connect(url, { transports: ['websocket'], extraHeaders, reconnection: false });
    clients.push(client);
    client.on('connect_error', reject);
    client.on('terminal:error', (e) => resolve(['error', e.message]));
    client.on('terminal:opened', () => resolve(['opened']));
    client.on('connect', () => client.emit('terminal:open', { packageId: 'claude' }));
  });

  const [kind, message] = await openWith({ origin: 'https://evil.example' });
  assert.equal(kind, 'error');
  assert.match(message, /only available from the local machine/);

  const [kind2, message2] = await openWith({ origin: 'http://localhost:4480', host: 'evil.example' });
  assert.equal(kind2, 'error');
  assert.match(message2, /only available from the local machine/);

  // A browser handshake from another site or another localhost port (no Origin needed)
  for (const site of ['cross-site', 'same-site']) {
    const [kindSite, messageSite] = await openWith({ 'sec-fetch-site': site });
    assert.equal(kindSite, 'error', site);
    assert.match(messageSite, /only available from the local machine/, site);
  }
  assert.equal(spawned, 0);

  // Control: a local Origin passes the guard and reaches the (throwing) spawn.
  const [kind3, message3] = await openWith({ origin: 'http://localhost:4480' });
  assert.equal(kind3, 'error');
  assert.doesNotMatch(message3, /only available from the local machine/);
  assert.equal(spawned, 1);

  // The app's own handshake (same-origin) passes too
  const [kind4, message4] = await openWith({ origin: 'http://localhost:4480', 'sec-fetch-site': 'same-origin' });
  assert.equal(kind4, 'error');
  assert.doesNotMatch(message4, /only available from the local machine/);
  assert.equal(spawned, 2);
});
