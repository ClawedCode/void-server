const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');

const { createDevClientProxy } = require('../../server/lib/dev-client-proxy');

const listen = (server) => new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
const close = (server) => new Promise(resolve => server.close(resolve));

// A stand-in for the Vite dev server that records every path it receives
const startUpstream = async () => {
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push(req.url);
    res.end('from-vite');
  });
  const port = await listen(server);
  return { seen, port, server };
};

const startApp = async (vitePort) => {
  const app = express();
  app.use(createDevClientProxy({ port: vitePort }));
  app.use((req, res) => res.status(404).json({ error: 'Not found' }));
  const server = http.createServer(app);
  const port = await listen(server);
  return { port, server };
};

test('client pages are proxied to the dev server; API, health and socket paths stay on Express', async (t) => {
  const upstream = await startUpstream();
  const app = await startApp(upstream.port);
  t.after(async () => { await close(app.server); await close(upstream.server); });

  const get = async (path) => {
    const res = await fetch(`http://127.0.0.1:${app.port}${path}`, { headers: { Authorization: 'Bearer secret' } });
    return { status: res.status, body: await res.text() };
  };

  const page = await get('/settings');
  assert.equal(page.body, 'from-vite');

  for (const path of ['/api/nonexistent', '/health/extra', '/socket.io/?EIO=4']) {
    const res = await get(path);
    assert.equal(res.status, 404, `${path} should not reach the dev server`);
  }
  assert.deepEqual(upstream.seen, ['/settings']);
});
