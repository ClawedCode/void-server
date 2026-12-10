const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const os = require('node:os');
const express = require('express');
const { asyncRoute } = require('./async-route');

test('a rejecting handler answers 500 JSON with the home path redacted, and the server keeps serving', async (t) => {
  let unhandled = null;
  const onUnhandled = (err) => { unhandled = err; };
  process.on('unhandledRejection', onUnhandled);
  t.after(() => process.off('unhandledRejection', onUnhandled));

  const app = express();
  app.get('/reject', asyncRoute(async () => { throw new Error(`boom at ${os.homedir()}/secret`); }));
  app.get('/throw', asyncRoute(() => { throw new Error('sync boom'); }));
  app.get('/ok', asyncRoute(async (req, res) => res.json({ ok: true })));
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;

  const rejected = await fetch(`${base}/reject`);
  assert.equal(rejected.status, 500);
  const body = await rejected.json();
  assert.equal(body.success, false);
  assert.equal(body.error, 'boom at ~/secret');

  const thrown = await fetch(`${base}/throw`);
  assert.equal(thrown.status, 500);
  assert.deepEqual(await thrown.json(), { success: false, error: 'sync boom' });

  assert.deepEqual(await (await fetch(`${base}/ok`)).json(), { ok: true });
  await new Promise((r) => setImmediate(r));
  assert.equal(unhandled, null);
});
