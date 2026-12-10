const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { EventEmitter } = require('node:events');

// The route only forwards to the executor: stub it (and the chat service) so nothing real is touched.
const stub = (rel, exports) => {
  const file = require.resolve(path.join(__dirname, rel));
  require.cache[file] = { id: file, filename: file, loaded: true, exports };
};
let next = null;
stub('../services/prompt-executor.js', { executeChat: async () => next });
stub('../services/chat-service.js', {});
const router = require('./chat');

const post = (body) => new Promise((resolve) => {
  const req = new EventEmitter();
  Object.assign(req, { method: 'POST', url: '/c1/message', originalUrl: '/c1/message', headers: {}, body });
  const res = { statusCode: 200 };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; resolve(res); return res; };
  router.handle(req, res, () => resolve(res));
});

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

test('other failures keep their status and success stays 200', async () => {
  next = { success: false, error: 'Chat not found' };
  assert.equal((await post({ content: 'hi' })).statusCode, 404);
  next = { success: false, error: 'boom' };
  assert.equal((await post({ content: 'hi' })).statusCode, 500);
  next = { success: true };
  assert.equal((await post({ content: 'hi' })).statusCode, 200);
});
