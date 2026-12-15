const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { EventEmitter } = require('node:events');

// The route only forwards to the executor: stub it (and the chat service) so nothing real is touched.
const stub = (rel, exports) => {
  const file = require.resolve(path.join(__dirname, rel));
  require.cache[file] = { id: file, filename: file, loaded: true, exports };
};
const { HttpError } = require('../lib/http-error');

// next: what the stubbed service call resolves to, or an Error it rejects with
let next = null;
const answer = async () => { if (next instanceof Error) throw next; return next; };
let retried = null;
stub('../services/prompt-executor.js', { executeChat: answer, retryReply: (...args) => { retried = args; return answer(); } });
let rated = null;
stub('../services/chat-service.js', { createBranch: answer, deleteBranch: answer, rateMessage: (...args) => { rated = args; return answer(); } });
const router = require('./chat');

const call = (method, url, body = {}) => new Promise((resolve) => {
  const req = new EventEmitter();
  Object.assign(req, { method, url, originalUrl: url, headers: {}, query: {}, body });
  const res = { statusCode: 200, headersSent: false };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; resolve(res); return res; };
  router.handle(req, res, () => resolve(res));
});
const post = (body) => call('POST', '/c1/message', body);

test('PRESET_NOT_READY maps to 409 with the full body', async () => {
  next = { success: false, code: 'PRESET_NOT_READY', error: 'Splash is stopped', fix: { kind: 'startRuntime', runtime: 'splash' }, presetId: 'local' };
  const res = await post({ content: 'hi' });
  assert.equal(res.statusCode, 409);
  assert.deepEqual(res.body, next);
});

test('NO_PRESET_ASSIGNED maps to 409 with the full body', async () => {
  next = { success: false, code: 'NO_PRESET_ASSIGNED', error: 'No preset', fix: { kind: 'openSettings' } };
  const res = await post({ content: 'hi' });
  assert.equal(res.statusCode, 409);
  assert.deepEqual(res.body, next);
});

test('a missing chat or template answers 404 with its message; other failures 500; success 200', async (t) => {
  t.mock.method(console, 'error', () => {});
  next = new HttpError(404, 'Chat "c1" not found');
  let res = await post({ content: 'hi' });
  assert.equal(res.statusCode, 404);
  assert.deepEqual(res.body, { success: false, error: 'Chat "c1" not found' });
  next = { success: false, error: 'boom', provider: 'p' };
  res = await post({ content: 'hi' });
  assert.equal(res.statusCode, 500);
  assert.deepEqual(res.body, next, 'a failed generation keeps its full body');
  next = { success: true };
  assert.equal((await post({ content: 'hi' })).statusCode, 200);
});

test('branch create and delete answer with the status the service throws', async (t) => {
  t.mock.method(console, 'error', () => {});
  const cases = [
    ['POST', '/c1/branch', new HttpError(404, 'Fork point message not found'), 404],
    ['POST', '/c1/branch', new HttpError(404, 'Chat "c1" not found'), 404],
    ['DELETE', '/c1/branch/branch-main', new HttpError(400, 'Cannot delete the main branch'), 400],
    ['DELETE', '/c1/branch/b9', new HttpError(404, 'Branch "b9" not found'), 404]
  ];
  for (const [method, url, error, status] of cases) {
    next = error;
    const res = await call(method, url);
    assert.equal(res.statusCode, status, `${method} ${url}`);
    assert.deepEqual(res.body, { success: false, error: error.message });
  }
  next = { success: true, branch: { id: 'b1' } };
  assert.equal((await call('POST', '/c1/branch')).statusCode, 201);
  assert.equal((await call('DELETE', '/c1/branch/b1')).statusCode, 200);
});

test('rating a reply forwards the chat, message and rating, and answers with the status the service throws', async (t) => {
  t.mock.method(console, 'error', () => {});
  next = { success: true, message: { id: 'm1', rating: 'up' } };
  const res = await call('PUT', '/c1/messages/m1/rating', { rating: 'up' });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(rated, ['c1', 'm1', 'up']);
  assert.deepEqual(res.body, next);
  next = new HttpError(400, 'Only AI replies can be rated');
  assert.equal((await call('PUT', '/c1/messages/m0/rating', { rating: 'up' })).statusCode, 400);
});

test('try again forwards the chat, reply and preset, and maps failures like a message', async (t) => {
  t.mock.method(console, 'error', () => {});
  const retry = (body) => call('POST', '/c1/messages/m2/retry', body);
  next = { success: true, branch: { id: 'b2' } };
  let res = await retry({ providerOverride: 'other', modelType: 'deep' });
  assert.equal(res.statusCode, 201);
  assert.deepEqual(retried, ['c1', 'm2', { providerOverride: 'other', modelType: 'deep', debug: false, useMemory: true, usePluginContext: undefined }]);
  await retry({ usePluginContext: false });
  assert.equal(retried[2].usePluginContext, false, 'the request can keep plugin context out of the new reply');
  await retry({ providerOverride: '' });
  assert.equal(retried[2].providerOverride, undefined, 'an empty preset means the chat preset');
  next = { success: false, code: 'PRESET_NOT_READY', error: 'stopped' };
  assert.equal((await retry({})).statusCode, 409);
  next = new HttpError(400, 'Only AI replies can be tried again');
  res = await retry({});
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.error, 'Only AI replies can be tried again');
});
