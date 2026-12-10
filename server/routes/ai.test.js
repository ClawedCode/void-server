const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const express = require('express');
const router = require('./ai');

// Only requests rejected before any config is read or written.
const withServer = async (fn) => {
  const app = express();
  app.use(express.json());
  app.use('/api/ai', router);
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try { await fn(`http://127.0.0.1:${server.address().port}/api/ai`); } finally { server.close(); }
};

const send = (url, method, body) => fetch(url, {
  method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
});

test('PUT /presets rejects bad ids, unknown harness and unknown backend', async () => {
  await withServer(async (base) => {
    let r = await send(`${base}/presets/Bad%20Id`, 'PUT', { harness: 'direct', backend: 'ollama' });
    assert.strictEqual(r.status, 400);
    assert.strictEqual((await r.json()).code, 'INVALID_ID');
    r = await send(`${base}/presets/ok`, 'PUT', { harness: 'nope', backend: 'ollama' });
    assert.strictEqual((await r.json()).code, 'UNKNOWN_HARNESS');
    r = await send(`${base}/presets/ok`, 'PUT', { harness: 'direct', backend: 'bogus' });
    assert.strictEqual((await r.json()).code, 'UNKNOWN_BACKEND');
  });
});

test('PUT /assignments only accepts chat and embeddings', async () => {
  await withServer(async (base) => {
    const r = await send(`${base}/assignments`, 'PUT', { other: { preset: 'a' } });
    assert.strictEqual(r.status, 400);
    assert.strictEqual((await r.json()).code, 'INVALID_ASSIGNMENTS');
  });
});
