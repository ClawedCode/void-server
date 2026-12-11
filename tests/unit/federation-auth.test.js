const test = require('node:test')
const assert = require('node:assert/strict')
const { requireFederationAuth, isLoopbackAddress } = require('../../server/middleware/federation-auth')

const fakeRes = () => {
  const res = { statusCode: 200, body: undefined }
  res.status = (code) => { res.statusCode = code; return res }
  res.json = (body) => { res.body = body; return res }
  return res
}

const run = ({ ip, authorization, path = '/peers' }) => {
  const req = { ip, path, headers: authorization ? { authorization } : {} }
  const res = fakeRes()
  let nextCalled = false
  requireFederationAuth()(req, res, () => { nextCalled = true })
  return { req, res, nextCalled }
}

// Runs fn with env vars set, restoring the previous values afterwards.
const withEnv = (vars, fn) => {
  const saved = Object.fromEntries(Object.keys(vars).map(k => [k, process.env[k]]))
  const apply = (v) => Object.entries(v).forEach(([k, val]) => {
    if (val === undefined) delete process.env[k]
    else process.env[k] = val
  })
  apply(vars)
  try { return fn() } finally { apply(saved) }
}

test('isLoopbackAddress covers all of 127.0.0.0/8, ::1 and IPv4-mapped loopback', () => {
  for (const ip of ['127.0.0.1', '127.1.2.3', '127.255.255.254', '::1', '::ffff:127.0.0.1', '::ffff:127.9.8.7']) {
    assert.equal(isLoopbackAddress(ip), true, ip)
  }
  for (const ip of ['128.0.0.1', '10.0.0.1', '::ffff:10.0.0.1', '127.0.0.1.evil.example', '', undefined, null, 42]) {
    assert.equal(isLoopbackAddress(ip), false, String(ip))
  }
})

test('a 127.x.y.z peer counts as local when auth is on', () => {
  withEnv({ FEDERATION_AUTH_MODE: 'token', FEDERATION_AUTH_ALLOW_LOCAL: undefined, FEDERATION_AUTH_TOKEN: 'abc' }, () => {
    const { req, nextCalled } = run({ ip: '127.4.5.6' })
    assert.equal(nextCalled, true)
    assert.equal(req.federationAuth.role, 'local')
  })
})

test('multi-byte token of the same string length is rejected, not thrown', () => {
  withEnv({
    FEDERATION_AUTH_MODE: 'token',
    FEDERATION_AUTH_TOKEN: 'abc',
    FEDERATION_ADMIN_TOKEN: 'xyz'
  }, () => {
    const { res, nextCalled } = run({ ip: '10.0.0.8', authorization: 'Bearer ééé' })
    assert.equal(nextCalled, false)
    assert.equal(res.statusCode, 403)
  })
})

test('valid peer and admin tokens still map to roles', () => {
  withEnv({
    FEDERATION_AUTH_MODE: 'token',
    FEDERATION_AUTH_TOKEN: 'peer-token',
    FEDERATION_ADMIN_TOKEN: 'admin-token'
  }, () => {
    assert.equal(run({ ip: '10.0.0.8', authorization: 'Bearer peer-token' }).req.federationAuth.role, 'peer')
    assert.equal(run({ ip: '10.0.0.8', authorization: 'Bearer admin-token' }).req.federationAuth.role, 'admin')
    assert.equal(run({ ip: '10.0.0.8', authorization: 'Bearer nope' }).res.statusCode, 403)
  })
})
