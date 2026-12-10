const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { runJob, runStreaming, installerEnv, redactHome, resetJobs } = require('./jobs');

const fakeRes = () => {
  const res = new EventEmitter();
  res.headers = {}; res.chunks = []; res.writableEnded = false;
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; res.writableEnded = true; return res; };
  res.setHeader = (k, v) => { res.headers[k] = v; };
  res.write = (c) => { res.chunks.push(c); };
  res.end = () => { res.writableEnded = true; };
  return res;
};

beforeEach(() => resetJobs());

test('disconnect aborts the job and releases the lock; busy returns 409', async () => {
  const req1 = new EventEmitter();
  const res1 = fakeRes();
  let sig;
  const first = runJob(res1, req1, 'one', (emit, signal) => new Promise((_, reject) => {
    sig = signal;
    signal.addEventListener('abort', () => reject(new Error('aborted')));
  }));

  const res2 = fakeRes();
  assert.equal(await runJob(res2, new EventEmitter(), 'two', async () => {}), false);
  assert.equal(res2.statusCode, 409);
  assert.deepEqual({ code: res2.body.code, running: res2.body.running }, { code: 'JOB_BUSY', running: 'one' });

  res1.emit('close');
  assert.equal(sig.aborted, true);
  await first;

  const res3 = fakeRes();
  assert.equal(await runJob(res3, new EventEmitter(), 'three', async (emit) => emit('hi')), true);
  assert.equal(res3.headers['Content-Type'], 'text/event-stream');
  assert.equal(res3.headers['Cache-Control'], 'no-cache');
  assert.equal(res3.headers.Connection, 'keep-alive');
  assert.equal(res3.chunks[0], 'data: {"type":"line","line":"hi"}\n\n');
  assert.equal(res3.chunks.at(-1), 'data: {"type":"done"}\n\n');
});

// Real HTTP: express.json() consumes the body, after which Node emits 'close' on the request.
// A job must survive that and only abort when the client really goes away.
const http = require('node:http');
const express = require('express');

const startServer = (t, job) => new Promise((resolve) => {
  const app = express();
  app.use(express.json());
  app.post('/job', (req, res) => runJob(res, req, 'http-job', job));
  const server = http.createServer(app);
  t.after(() => { server.closeAllConnections(); server.close(); });
  server.listen(0, '127.0.0.1', () => resolve(server));
});

test('real HTTP: a JSON POST does not abort the job; it streams done', async (t) => {
  let aborted = null;
  const server = await startServer(t, async (emit, signal) => {
    await new Promise((r) => setTimeout(r, 100));
    aborted = signal.aborted;
    emit('worked');
  });
  const { port } = server.address();
  const res = await fetch(`http://127.0.0.1:${port}/job`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: 'x' }),
  });
  const text = await res.text();
  assert.equal(aborted, false);
  assert.match(text, /"line":"worked"/);
  assert.match(text, /\{"type":"done"\}/);
});

test('real HTTP: a client abort mid-stream aborts the job signal', async (t) => {
  let signalRef;
  let resolveAborted;
  const abortedSeen = new Promise((r) => { resolveAborted = r; });
  const server = await startServer(t, (emit, signal) => new Promise((resolve) => {
    signalRef = signal;
    emit('started');
    signal.addEventListener('abort', () => { resolveAborted(true); resolve(); });
  }));
  const { port } = server.address();
  const client = new AbortController();
  const res = await fetch(`http://127.0.0.1:${port}/job`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}', signal: client.signal,
  });
  const reader = res.body.getReader();
  await reader.read(); // first frame arrives: the job is running
  assert.equal(signalRef.aborted, false);
  client.abort();
  const timeout = new Promise((r) => setTimeout(() => r(false), 2000));
  assert.equal(await Promise.race([abortedSeen, timeout]), true);
});

test('a failing job emits an error frame and releases the lock', async () => {
  const res = fakeRes();
  await runJob(res, new EventEmitter(), 'bad', async () => { throw new Error('boom'); });
  assert.equal(res.chunks.at(-1), 'data: {"type":"error","error":"boom"}\n\n');
  assert.equal(await runJob(fakeRes(), new EventEmitter(), 'next', async () => {}), true);
});

test('installerEnv keeps only PATH, HOME, USER, LANG and proxy vars', () => {
  const env = installerEnv({ PATH: '/bin', HOME: '/h', USER: 'u', LANG: 'C', HTTPS_PROXY: 'p', SECRET_TOKEN: 'x', OPENAI_API_KEY: 'k' });
  assert.deepEqual(Object.keys(env).sort(), ['HOME', 'HTTPS_PROXY', 'LANG', 'PATH', 'USER']);
});

test('redactHome replaces the home directory with ~', () => {
  assert.equal(redactHome('/Users/me/.local/bin/x and /Users/me', '/Users/me'), '~/.local/bin/x and ~');
});

test('runStreaming streams lines and resolves the exit code', async () => {
  const lines = [];
  const r = await runStreaming(process.execPath, ['-e', 'console.log("a");console.error("b");process.exit(3)'], { emit: (l) => lines.push(l) });
  assert.equal(r.code, 3);
  assert.deepEqual(lines.sort(), ['a', 'b']);
});

test('runStreaming kills the process group on abort and never rejects', async () => {
  const ac = new AbortController();
  const p = runStreaming(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { signal: ac.signal });
  setTimeout(() => ac.abort(), 100);
  const r = await p;
  assert.notEqual(r.code, 0);
  assert.equal((await runStreaming('/nonexistent/binary', [])).code, -1);
});

const fakeChild = () => {
  const child = new EventEmitter();
  child.pid = 99999999;
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  return child;
};

test('abort after the child has exited does not throw', async () => {
  const child = fakeChild();
  const ac = new AbortController();
  const p = runStreaming('x', [], { signal: ac.signal, spawnFn: () => child });
  child.emit('exit', 0);
  assert.doesNotThrow(() => ac.abort());
  child.emit('close', 0);
  assert.equal((await p).code, 0);
});

test('abort with a vanished process group (ESRCH) does not throw', async () => {
  const child = fakeChild();
  const ac = new AbortController();
  const p = runStreaming('x', [], { signal: ac.signal, spawnFn: () => child });
  assert.doesNotThrow(() => ac.abort());
  child.emit('close', null);
  assert.equal((await p).code, -1);
});
