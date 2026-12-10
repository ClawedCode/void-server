const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { EventEmitter } = require('node:events');

// The route only forwards to the executor: stub it so no providers or templates are needed.
const execFile = require.resolve(path.join(__dirname, '../services/prompt-executor.js'));
let next = null;
require.cache[execFile] = {
  id: execFile, filename: execFile, loaded: true,
  exports: { executePrompt: async () => next, getAvailableProviders: () => [], initialize() {} },
};
const router = require('./prompts');

const post = (body) => new Promise((resolve) => {
  const req = new EventEmitter();
  Object.assign(req, { method: 'POST', url: '/execute', originalUrl: '/execute', headers: {}, body });
  const res = { statusCode: 200 };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; resolve(res); return res; };
  router.handle(req, res, () => resolve(res));
});

test('PRESET_NOT_READY maps to 409 with the full body', async () => {
  next = { success: false, code: 'PRESET_NOT_READY', error: 'Splash is stopped', fix: { kind: 'startRuntime', runtime: 'splash' }, presetId: 'local' };
  const res = await post({ templateId: 't' });
  assert.equal(res.statusCode, 409);
  assert.deepEqual(res.body, next);
});

test('NO_PRESET_ASSIGNED maps to 409', async () => {
  next = { success: false, code: 'NO_PRESET_ASSIGNED', error: 'No preset', fix: { kind: 'openSettings' } };
  const res = await post({ templateId: 't' });
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.code, 'NO_PRESET_ASSIGNED');
});

test('a successful run stays 200', async () => {
  next = { success: true, content: 'hi' };
  const res = await post({ templateId: 't' });
  assert.equal(res.statusCode, 200);
});
