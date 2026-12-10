const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { loadOrCreateKey, getKey } = require('../../server/services/owner-key-service')
const {
  requireOwner, isOwner, isLoopback, isLoopbackHost, extractToken, parseTrustProxy
} = require('../../server/middleware/require-owner')

loadOrCreateKey(fs.mkdtempSync(path.join(os.tmpdir(), 'require-owner-')))

const fakeReq = ({ remoteAddress = '127.0.0.1', ip, authorization } = {}) => ({
  socket: { remoteAddress },
  ip: ip ?? remoteAddress,
  headers: authorization ? { authorization } : {}
})

const fakeRes = () => {
  const res = { statusCode: 200, body: undefined }
  res.status = (code) => { res.statusCode = code; return res }
  res.json = (body) => { res.body = body; return res }
  return res
}

const run = (req) => {
  const res = fakeRes()
  let nextCalled = false
  requireOwner(req, res, () => { nextCalled = true })
  return { res, nextCalled }
}

const setEnv = (vars) => Object.entries(vars).forEach(([k, v]) => {
  if (v === undefined) delete process.env[k]
  else process.env[k] = v
})

// Runs fn with env vars set, restoring the previous values afterwards.
const withEnv = (vars, fn) => {
  const saved = Object.fromEntries(Object.keys(vars).map(k => [k, process.env[k]]))
  setEnv(vars)
  return Promise.resolve().then(fn).finally(() => setEnv(saved))
}

test('requireOwner: loopback without key -> 401', () => withEnv({ ADMIN_TOKEN: undefined }, () => {
  const { res, nextCalled } = run(fakeReq({ remoteAddress: '127.0.0.1' }))
  assert.equal(nextCalled, false)
  assert.equal(res.statusCode, 401)
  assert.deepEqual(res.body, { success: false, error: 'Owner key required' })
}))

test('requireOwner: valid bearer -> next()', () => {
  const { res, nextCalled } = run(fakeReq({ remoteAddress: '10.0.0.9', authorization: `Bearer ${getKey()}` }))
  assert.equal(nextCalled, true)
  assert.equal(res.body, undefined)
})

test('requireOwner: wrong bearer -> 401', () => withEnv({ ADMIN_TOKEN: undefined }, () => {
  const { res, nextCalled } = run(fakeReq({ authorization: 'Bearer nope' }))
  assert.equal(nextCalled, false)
  assert.equal(res.statusCode, 401)
}))

test('requireOwner: ADMIN_TOKEN -> next()', () => withEnv({ ADMIN_TOKEN: 'script-token-123' }, () => {
  assert.equal(run(fakeReq({ remoteAddress: '10.0.0.9', authorization: 'Bearer script-token-123' })).nextCalled, true)
  assert.equal(run(fakeReq({ remoteAddress: '10.0.0.9', authorization: 'Bearer script-token-12' })).nextCalled, false)
}))

test('requireOwner: empty ADMIN_TOKEN never matches', () => withEnv({ ADMIN_TOKEN: '' }, () => {
  assert.equal(run(fakeReq({ authorization: 'Bearer ' })).nextCalled, false)
  assert.equal(isOwner(fakeReq()), false)
}))

test('extractToken reads Bearer header only', () => {
  assert.equal(extractToken(fakeReq({ authorization: 'Bearer abc123' })), 'abc123')
  assert.equal(extractToken(fakeReq({ authorization: 'bearer abc123' })), 'abc123')
  assert.equal(extractToken(fakeReq({ authorization: 'Basic abc123' })), null)
  assert.equal(extractToken(fakeReq({ authorization: 'Bearer ' })), null)
  assert.equal(extractToken(fakeReq()), null)
})

test('isLoopback accepts IPv4, IPv6 and mapped loopback', () => withEnv({ TRUST_PROXY: undefined }, () => {
  for (const addr of ['127.0.0.1', '127.1.2.3', '::1', '::ffff:127.0.0.1']) {
    assert.equal(isLoopback(fakeReq({ remoteAddress: addr })), true, addr)
  }
  for (const addr of ['10.0.0.1', '192.168.1.2', '::ffff:10.0.0.1', '1127.0.0.1', '', undefined]) {
    assert.equal(isLoopback({ socket: { remoteAddress: addr }, ip: addr, headers: {} }), false, String(addr))
  }
}))

test('isLoopback without TRUST_PROXY refuses a same-host proxy forwarding a LAN client', () => withEnv({ TRUST_PROXY: undefined }, () => {
  const viaProxy = (headers) => isLoopback({ socket: { remoteAddress: '127.0.0.1' }, ip: '127.0.0.1', headers })
  assert.equal(viaProxy({ 'x-forwarded-for': '192.168.1.20' }), false)
  assert.equal(viaProxy({ 'x-forwarded-for': '127.0.0.1, 192.168.1.20' }), false)
  assert.equal(viaProxy({ 'x-forwarded-for': ['127.0.0.1', '192.168.1.20'] }), false)
  assert.equal(viaProxy({ forwarded: 'for=192.0.2.60;proto=http' }), false)
  assert.equal(viaProxy({ forwarded: 'for="[2001:db8::1]:4711"' }), false)
  assert.equal(viaProxy({ forwarded: 'for=unknown' }), false)
  assert.equal(viaProxy({ 'x-real-ip': '10.0.0.7' }), false)
  // The owner's own browser through the Vite proxy (xfwd) still counts as loopback
  assert.equal(viaProxy({ 'x-forwarded-for': '127.0.0.1' }), true)
  assert.equal(viaProxy({ 'x-forwarded-for': '::1, ::ffff:127.0.0.1' }), true)
  assert.equal(viaProxy({ forwarded: 'for="[::1]:51000", for=127.0.0.1:4000' }), true)
  assert.equal(viaProxy({ 'x-real-ip': '127.0.0.1' }), true)
}))

test('isLoopbackHost accepts only local host names', () => {
  for (const host of ['localhost', 'localhost:4401', '127.0.0.1:4420', '[::1]:4401', 'LOCALHOST:80']) {
    assert.equal(isLoopbackHost({ headers: { host } }), true, host)
  }
  for (const host of ['evil.example', 'evil.example:4401', 'localhost.evil.example', '127.0.0.1.nip.io', '192.168.1.5:4401', '', undefined]) {
    assert.equal(isLoopbackHost({ headers: { host } }), false, String(host))
  }
})

test('parseTrustProxy: off values, hop counts, address lists; refuses true', () => {
  for (const off of [undefined, '', ' ', 'false', 'FALSE', '0']) assert.equal(parseTrustProxy(off), false, String(off))
  assert.equal(parseTrustProxy('1'), 1)
  assert.equal(parseTrustProxy('loopback'), 'loopback')
  assert.equal(parseTrustProxy('loopback, 10.0.0.0/8'), 'loopback, 10.0.0.0/8')
  for (const unsafe of ['true', 'TRUE', ' true ']) assert.throws(() => parseTrustProxy(unsafe), /TRUST_PROXY=true is unsafe/)
})

test('isLoopback treats TRUST_PROXY=false and 0 as unset', async () => {
  const spoofed = { socket: { remoteAddress: '10.0.0.5' }, ip: '127.0.0.1', headers: { 'x-forwarded-for': '127.0.0.1' } }
  await withEnv({ TRUST_PROXY: 'false' }, () => assert.equal(isLoopback(spoofed), false))
  await withEnv({ TRUST_PROXY: '0' }, () => assert.equal(isLoopback(spoofed), false))
})

test('isLoopback ignores X-Forwarded-For unless TRUST_PROXY', async () => {
  // Express derives req.ip from X-Forwarded-For only when trust proxy is enabled.
  const proxied = { socket: { remoteAddress: '10.0.0.5' }, ip: '127.0.0.1', headers: { 'x-forwarded-for': '127.0.0.1' } }
  await withEnv({ TRUST_PROXY: undefined }, () => assert.equal(isLoopback(proxied), false))
  await withEnv({ TRUST_PROXY: '1' }, () => assert.equal(isLoopback(proxied), true))
  const remoteViaLocalProxy = { socket: { remoteAddress: '127.0.0.1' }, ip: '203.0.113.7', headers: { 'x-forwarded-for': '203.0.113.7' } }
  await withEnv({ TRUST_PROXY: '1' }, () => assert.equal(isLoopback(remoteViaLocalProxy), false))
})
