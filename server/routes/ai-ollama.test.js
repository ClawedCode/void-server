const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const router = require('./ai');
const legacyRouter = require('./ollama');
const ollamaService = require('../services/ollama-service');
const ollama = require('../services/ai/runtimes/ollama');
const { runJob, resetJobs } = require('../services/ai/jobs');

const makeRes = () => {
  const res = new EventEmitter();
  res.headers = {}; res.chunks = []; res.writableEnded = false; res.statusCode = 200;
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; res.writableEnded = true; res.emit('finish'); return res; };
  res.setHeader = (k, v) => { res.headers[k] = v; };
  res.write = (c) => { res.chunks.push(c); };
  res.end = () => { res.writableEnded = true; res.emit('finish'); };
  return res;
};

const send = (r, method, url, { address = '127.0.0.1', body = {} } = {}) => new Promise((resolve) => {
  const req = new EventEmitter();
  Object.assign(req, { method, url, originalUrl: url, headers: {}, socket: { remoteAddress: address }, body });
  const res = makeRes();
  res.on('finish', () => resolve(res));
  r.handle(req, res, () => resolve(res));
});

const realPull = ollamaService.pullModel;
beforeEach(() => { resetJobs(); ollama.resetOllamaDeps(); });
afterEach(() => { ollamaService.pullModel = realPull; resetJobs(); ollama.resetOllamaDeps(); });

for (const model of [undefined, '', 'bad model', '-x', 'a;b', 'x'.repeat(129), 42]) {
  test(`pull: invalid model ${JSON.stringify(model)} -> 400`, async () => {
    ollamaService.pullModel = () => assert.fail('must not pull');
    const res = await send(router, 'POST', '/runtimes/ollama/pull', { body: { model } });
    assert.equal(res.statusCode, 400);
  });
}

test('pull: non-loopback -> 403', async () => {
  const res = await send(router, 'POST', '/runtimes/ollama/pull', { address: '192.168.1.20', body: { model: 'llama3.2:3b' } });
  assert.equal(res.statusCode, 403);
});

test('legacy pull and delete are loopback-only too', async () => {
  const pull = await send(legacyRouter, 'POST', '/pull', { address: '192.168.1.20', body: { model: 'llama3.2:3b' } });
  const del = await send(legacyRouter, 'DELETE', '/models/x', { address: '192.168.1.20' });
  assert.deepEqual([pull.statusCode, del.statusCode], [403, 403]);
});

test('pull: busy -> 409 JOB_BUSY', async () => {
  let release;
  const hold = new Promise((r) => { release = r; });
  const holder = runJob(makeRes(), new EventEmitter(), 'other-job', () => hold);
  ollamaService.pullModel = () => assert.fail('must not pull');
  const res = await send(router, 'POST', '/runtimes/ollama/pull', { body: { model: 'llama3.2:3b' } });
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.code, 'JOB_BUSY');
  release();
  await holder;
});

test('pull: streams progress lines, passes the abort signal and invalidates the status cache', async () => {
  let seenSignal;
  ollamaService.pullModel = async (model, onProgress, opts) => {
    seenSignal = opts.signal;
    onProgress({ status: 'pulling manifest' });
    onProgress({ status: 'downloading', total: 200, completed: 100 });
    return { success: true };
  };
  let calls = 0;
  ollama.setOllamaDeps({ env: {}, getSettings: () => ({}), fetchImpl: async () => { calls++; return { ok: false }; } });
  await ollama.ollamaStatus();
  const before = calls;
  const res = await send(router, 'POST', '/runtimes/ollama/pull', { body: { model: 'llama3.2:3b' } });
  const frames = res.chunks.map((c) => JSON.parse(c.replace(/^data: /, '')));
  assert.deepEqual(frames.map((f) => f.line ?? f.type), ['pulling manifest', 'downloading 50%', 'done']);
  assert.ok(seenSignal instanceof AbortSignal);
  await ollama.ollamaStatus();
  assert.ok(calls > before);
});

test('pull: a failed pull ends with an error frame', async () => {
  ollamaService.pullModel = async () => ({ success: false, error: 'pull model manifest: file does not exist' });
  const res = await send(router, 'POST', '/runtimes/ollama/pull', { body: { model: 'nope:1' } });
  const last = JSON.parse(res.chunks.at(-1).replace(/^data: /, ''));
  assert.equal(last.type, 'error');
});
