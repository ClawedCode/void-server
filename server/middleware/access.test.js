const test = require('node:test');
const assert = require('node:assert');
const { requireLoopback, requireLocalOrAdmin, isLoopbackSocket } = require('./access');

const run = (mw, { ip, xff, headers = {} } = {}) => {
  const out = { nexted: false, status: null, body: null };
  const res = { status(c) { out.status = c; return this; }, json(b) { out.body = b; return this; } };
  const h = { ...headers, ...(xff ? { 'x-forwarded-for': xff } : {}) };
  mw({ ip, socket: { remoteAddress: ip }, headers: h }, res, () => { out.nexted = true; });
  return out;
};

const withAdminToken = (token, fn) => {
  const saved = process.env.ADMIN_TOKEN;
  process.env.ADMIN_TOKEN = token;
  try { return fn(); } finally {
    if (saved === undefined) delete process.env.ADMIN_TOKEN; else process.env.ADMIN_TOKEN = saved;
  }
};

test('requireLoopback lets loopback addresses through', () => {
  for (const ip of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) {
    assert.strictEqual(run(requireLoopback, { ip }).nexted, true, ip);
  }
});

test('requireLoopback rejects remote even with a valid admin token', () => {
  const out = withAdminToken('secret', () =>
    run(requireLoopback, { ip: '192.168.1.5', headers: { authorization: 'Bearer secret' } }));
  assert.strictEqual(out.nexted, false);
  assert.strictEqual(out.status, 403);
});

test('loopback peer with a non-loopback X-Forwarded-For is rejected (proxied LAN client)', () => {
  assert.strictEqual(run(requireLoopback, { ip: '127.0.0.1', xff: '192.168.1.5' }).status, 403);
  assert.strictEqual(run(requireLoopback, { ip: '::1', xff: '127.0.0.1, 10.0.0.9' }).status, 403);
  assert.strictEqual(run(requireLocalOrAdmin, { ip: '127.0.0.1', xff: '192.168.1.5' }).status, 403);
});

test('loopback peer with loopback or no X-Forwarded-For is allowed', () => {
  assert.strictEqual(run(requireLoopback, { ip: '127.0.0.1', xff: '127.0.0.1' }).nexted, true);
  assert.strictEqual(run(requireLoopback, { ip: '127.0.0.1', xff: '::ffff:127.0.0.1, ::1' }).nexted, true);
  assert.strictEqual(run(requireLoopback, { ip: '127.0.0.1' }).nexted, true);
});

test('requireLocalOrAdmin accepts remote with admin token only', () => {
  withAdminToken('secret', () => {
    assert.strictEqual(run(requireLocalOrAdmin, { ip: '10.0.0.2', headers: { authorization: 'Bearer secret' } }).nexted, true);
    assert.strictEqual(run(requireLocalOrAdmin, { ip: '10.0.0.2' }).status, 403);
  });
  assert.strictEqual(run(requireLocalOrAdmin, { ip: '127.0.0.1' }).nexted, true);
});

test('isLoopbackSocket checks the handshake address and X-Forwarded-For', () => {
  const sock = (address, xff) => ({ handshake: { address, headers: xff ? { 'x-forwarded-for': xff } : {} } });
  assert.strictEqual(isLoopbackSocket(sock('::ffff:127.0.0.1')), true);
  assert.strictEqual(isLoopbackSocket(sock('127.0.0.1', '127.0.0.1')), true);
  assert.strictEqual(isLoopbackSocket(sock('127.0.0.1', '192.168.1.5')), false);
  assert.strictEqual(isLoopbackSocket(sock('8.8.8.8')), false);
  assert.strictEqual(isLoopbackSocket(null), false);
});
