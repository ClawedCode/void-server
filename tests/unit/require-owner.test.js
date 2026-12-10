const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { loadOrCreateKey, getKey } = require('../../server/services/owner-key-service')
const { requireOwner, isOwner, isLoopback, extractToken } = require('../../server/middleware/require-owner')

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

test('isLoopback ignores X-Forwarded-For unless TRUST_PROXY', async () => {
  // Express derives req.ip from X-Forwarded-For only when trust proxy is enabled.
  const proxied = { socket: { remoteAddress: '10.0.0.5' }, ip: '127.0.0.1', headers: { 'x-forwarded-for': '127.0.0.1' } }
  await withEnv({ TRUST_PROXY: undefined }, () => assert.equal(isLoopback(proxied), false))
  await withEnv({ TRUST_PROXY: '1' }, () => assert.equal(isLoopback(proxied), true))
  const remoteViaLocalProxy = { socket: { remoteAddress: '127.0.0.1' }, ip: '203.0.113.7', headers: { 'x-forwarded-for': '203.0.113.7' } }
  await withEnv({ TRUST_PROXY: '1' }, () => assert.equal(isLoopback(remoteViaLocalProxy), false))
})
