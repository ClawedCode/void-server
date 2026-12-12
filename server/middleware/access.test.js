const test = require('node:test');
const assert = require('node:assert');
const { requireLoopback, requireLocalOrAdmin, isLoopbackSocket, hostHeaderName, isPrivateAddress } = require('./access');
const versionService = require('../services/version-service');

const run = (mw, { ip, xff, host = '127.0.0.1:4420', headers = {} } = {}) => {
  const out = { nexted: false, status: null, body: null };
  const res = { status(c) { out.status = c; return this; }, json(b) { out.body = b; return this; } };
  const h = { ...(host === null ? {} : { host }), ...headers, ...(xff ? { 'x-forwarded-for': xff } : {}) };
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
  const sock = (address, xff) => ({ handshake: { address, headers: { host: 'localhost:4420', ...(xff ? { 'x-forwarded-for': xff } : {}) } } });
  assert.strictEqual(isLoopbackSocket(sock('::ffff:127.0.0.1')), true);
  assert.strictEqual(isLoopbackSocket(sock('127.0.0.1', '127.0.0.1')), true);
  assert.strictEqual(isLoopbackSocket(sock('127.0.0.1', '192.168.1.5')), false);
  assert.strictEqual(isLoopbackSocket(sock('8.8.8.8')), false);
  assert.strictEqual(isLoopbackSocket(null), false);
});

// R32: cross-site pages and DNS rebinding. A browser page on any site connects from 127.0.0.1.
const GUARDS = { requireLoopback, requireLocalOrAdmin };

test('R32: a foreign Origin is refused even from a loopback peer', () => {
  for (const [name, mw] of Object.entries(GUARDS)) {
    assert.strictEqual(run(mw, { ip: '127.0.0.1', headers: { origin: 'https://evil.example' } }).status, 403, name);
  }
});

test('R32: a non-loopback Host is refused from a loopback peer (DNS rebinding)', () => {
  for (const [name, mw] of Object.entries(GUARDS)) {
    assert.strictEqual(run(mw, { ip: '127.0.0.1', host: 'evil.example:4420' }).status, 403, name);
    assert.strictEqual(run(mw, { ip: '127.0.0.1', host: 'evil.example' }).status, 403, name);
    assert.strictEqual(run(mw, { ip: '127.0.0.1', host: 'evil@localhost' }).status, 403, name);
    assert.strictEqual(run(mw, { ip: '127.0.0.1', host: null }).status, 403, `${name} missing Host`);
  }
});

test('R32: Origin null or malformed is refused', () => {
  for (const origin of ['null', 'not a url', 'file:///etc/passwd', '']) {
    assert.strictEqual(run(requireLoopback, { ip: '127.0.0.1', headers: { origin } }).status, 403, origin);
  }
});

test('R32: no Origin with a loopback Host is allowed (curl, E2E API contexts)', () => {
  for (const host of ['localhost', 'localhost:4420', '127.0.0.1:4499', '[::1]:4420', '[::1]', '::1', 'LOCALHOST:4420']) {
    assert.strictEqual(run(requireLoopback, { ip: '127.0.0.1', host }).nexted, true, host);
  }
});

test('R32: loopback Origins are allowed, including the Playwright browser on 127.0.0.1:4499', () => {
  for (const origin of ['http://127.0.0.1:4499', 'http://localhost:4480', 'http://[::1]:4420', 'https://localhost']) {
    assert.strictEqual(run(requireLoopback, { ip: '127.0.0.1', host: '127.0.0.1:4499', headers: { origin } }).nexted, true, origin);
  }
});

test('R32: the Vite dev proxy (changeOrigin, xfwd) keeps working', () => {
  const vite = { ip: '127.0.0.1', host: '127.0.0.1:4420', xff: '127.0.0.1', headers: { origin: 'http://localhost:4480' } };
  for (const [name, mw] of Object.entries(GUARDS)) assert.strictEqual(run(mw, vite).nexted, true, name);
});

test('Sec-Fetch-Site: the app and the command line pass; other sites, ports and sandboxed frames do not', () => {
  const sock = (headers) => ({ handshake: { address: '127.0.0.1', headers: { host: 'localhost:4420', ...headers } } });
  const cases = [
    [{}, true], // curl, the CLI
    [{ 'sec-fetch-site': 'same-origin' }, true], // built app
    [{ 'sec-fetch-site': 'same-origin', origin: 'http://localhost:4480' }, true], // Vite dev proxy
    [{ 'sec-fetch-site': 'none' }, true], // typed address
    [{ 'sec-fetch-site': 'same-site' }, false], // another port on localhost
    [{ 'sec-fetch-site': 'cross-site' }, false], // another site, or the sandboxed audio preview frame
    [{ 'sec-fetch-site': 'cross-site', origin: 'null' }, false]
  ];
  for (const [headers, local] of cases) {
    for (const [name, mw] of Object.entries(GUARDS)) {
      assert.strictEqual(run(mw, { ip: '127.0.0.1', xff: '127.0.0.1', headers }).nexted, local, `${name} ${JSON.stringify(headers)}`);
    }
    assert.strictEqual(isLoopbackSocket(sock(headers)), local, `socket ${JSON.stringify(headers)}`);
  }
});

test('R32: hostHeaderName strips ports and keeps IPv6 brackets', () => {
  assert.strictEqual(hostHeaderName('localhost:4420'), 'localhost');
  assert.strictEqual(hostHeaderName('[::1]:4420'), '[::1]');
  assert.strictEqual(hostHeaderName('::1'), '::1');
  assert.strictEqual(hostHeaderName('a/b'), null);
  assert.strictEqual(hostHeaderName(undefined), null);
});

test('R32: socket variants (handshake Host and Origin)', () => {
  const sock = (headers, address = '127.0.0.1') => ({ handshake: { address, headers } });
  assert.strictEqual(isLoopbackSocket(sock({ host: 'localhost:4420', origin: 'http://localhost:4480' })), true);
  assert.strictEqual(isLoopbackSocket(sock({ host: 'localhost:4420' })), true);
  assert.strictEqual(isLoopbackSocket(sock({ host: 'localhost:4420', origin: 'https://evil.example' })), false);
  assert.strictEqual(isLoopbackSocket(sock({ host: 'evil.example:4420' })), false);
  assert.strictEqual(isLoopbackSocket(sock({ host: 'localhost:4420', origin: 'null' })), false);
  assert.strictEqual(isLoopbackSocket(sock({})), false);
});

// R33: in Docker the browser reaches the server from the bridge gateway (a private address).
const inDocker = (fn) => {
  const real = versionService.isDocker;
  versionService.isDocker = () => true;
  try { return fn(); } finally { versionService.isDocker = real; }
};

test('R33: isPrivateAddress covers 10/8, 172.16/12, 192.168/16 and mapped forms', () => {
  for (const ip of ['10.0.0.1', '172.16.0.1', '172.31.255.255', '192.168.1.5', '::ffff:172.17.0.1']) assert.strictEqual(isPrivateAddress(ip), true, ip);
  for (const ip of ['172.15.0.1', '172.32.0.1', '8.8.8.8', '192.169.0.1', '::ffff:8.8.8.8', '10.0.0', 'fe80::1', undefined]) assert.strictEqual(isPrivateAddress(ip), false, String(ip));
});

test('R33: in Docker, requireLocalOrAdmin accepts a private peer with a loopback Host', () => {
  inDocker(() => {
    assert.strictEqual(run(requireLocalOrAdmin, { ip: '172.17.0.1', host: 'localhost:4420', headers: { origin: 'http://localhost:4420' } }).nexted, true);
    assert.strictEqual(run(requireLocalOrAdmin, { ip: '::ffff:192.168.65.1' }).nexted, true);
  });
});

test('R33: in Docker, Host/Origin checks still apply and public peers are refused', () => {
  inDocker(() => {
    assert.strictEqual(run(requireLocalOrAdmin, { ip: '172.17.0.1', host: 'evil.example:4420' }).status, 403);
    assert.strictEqual(run(requireLocalOrAdmin, { ip: '172.17.0.1', headers: { origin: 'https://evil.example' } }).status, 403);
    assert.strictEqual(run(requireLocalOrAdmin, { ip: '8.8.8.8' }).status, 403);
  });
});

test('R33: requireLoopback is never relaxed in Docker', () => {
  inDocker(() => {
    assert.strictEqual(run(requireLoopback, { ip: '172.17.0.1' }).status, 403);
  });
});

test('R33: outside Docker a private peer is not local', () => {
  const real = versionService.isDocker;
  versionService.isDocker = () => false;
  try { assert.strictEqual(run(requireLocalOrAdmin, { ip: '192.168.1.5' }).status, 403); } finally { versionService.isDocker = real; }
});
