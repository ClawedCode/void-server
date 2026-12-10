const test = require('node:test');
const assert = require('node:assert');
const { requireLoopback, requireLocalOrAdmin, isLoopbackSocket } = require('./access');

const run = (mw, { ip, headers = {} } = {}) => {
  const out = { nexted: false, status: null, body: null };
  const res = { status(c) { out.status = c; return this; }, json(b) { out.body = b; return this; } };
  mw({ ip, headers }, res, () => { out.nexted = true; });
  return out;
};

test('requireLoopback lets loopback addresses through', () => {
  for (const ip of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) {
    assert.strictEqual(run(requireLoopback, { ip }).nexted, true, ip);
  }
});

test('requireLoopback rejects remote even with a valid admin token', () => {
  process.env.ADMIN_TOKEN = 'secret';
  const out = run(requireLoopback, { ip: '192.168.1.5', headers: { authorization: 'Bearer secret' } });
  delete process.env.ADMIN_TOKEN;
  assert.strictEqual(out.nexted, false);
  assert.strictEqual(out.status, 403);
});

test('requireLocalOrAdmin accepts remote with admin token only', () => {
  process.env.ADMIN_TOKEN = 'secret';
  assert.strictEqual(run(requireLocalOrAdmin, { ip: '10.0.0.2', headers: { authorization: 'Bearer secret' } }).nexted, true);
  const denied = run(requireLocalOrAdmin, { ip: '10.0.0.2' });
  delete process.env.ADMIN_TOKEN;
  assert.strictEqual(denied.status, 403);
  assert.strictEqual(run(requireLocalOrAdmin, { ip: '127.0.0.1' }).nexted, true);
});

test('isLoopbackSocket checks the remote address', () => {
  assert.strictEqual(isLoopbackSocket({ remoteAddress: '::ffff:127.0.0.1' }), true);
  assert.strictEqual(isLoopbackSocket({ remoteAddress: '8.8.8.8' }), false);
  assert.strictEqual(isLoopbackSocket(null), false);
});
