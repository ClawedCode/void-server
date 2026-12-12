const test = require('node:test')
const assert = require('node:assert/strict')
const { requireFederationAuth, requireFederationRole, peerHasTrust, isLoopbackAddress } = require('../../server/middleware/federation-auth')

const fakeRes = () => {
  const res = { statusCode: 200, body: undefined }
  res.status = (code) => { res.statusCode = code; return res }
  res.json = (body) => { res.body = body; return res }
  return res
}

// A request as Express sees it: `ip` is the TCP peer, `headers` whatever a proxy or browser added.
const request = ({ ip, authorization, headers = {}, path = '/peers' }) => ({
  ip,
  socket: { remoteAddress: ip },
  path,
  headers: { host: 'localhost:4420', ...(authorization ? { authorization } : {}), ...headers }
})

const run = (options) => {
  const req = request(options)
  const res = fakeRes()
  let nextCalled = false
  requireFederationAuth()(req, res, () => { nextCalled = true })
  return { req, res, nextCalled }
}

// requireFederationAuth followed by the admin role check, as an owner-action route runs them.
const admin = (options) => {
  const req = request(options)
  const res = fakeRes()
  let nextCalled = false
  requireFederationAuth()(req, res, () => {
    requireFederationRole('admin')(req, res, () => { nextCalled = true })
  })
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

test('the owner (key or password session) is a federation admin from a remote address', () => {
  const fs = require('fs')
  const os = require('os')
  const path = require('path')
  const { loadOrCreateKey, getKey } = require('../../server/services/owner-key-service')
  const ownerPassword = require('../../server/services/owner-password-service')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fed-owner-'))
  loadOrCreateKey(dir)
  ownerPassword.init(dir, { scryptParams: { N: 1024, r: 8, p: 1 } })
  const { token } = ownerPassword.createSession('phone')
  withEnv({ FEDERATION_AUTH_MODE: 'token', FEDERATION_AUTH_TOKEN: 'peer-token', FEDERATION_ADMIN_TOKEN: undefined }, () => {
    for (const credential of [getKey(), token]) {
      const { req, nextCalled } = run({ ip: '192.168.1.50', authorization: `Bearer ${credential}` })
      assert.equal(nextCalled, true)
      assert.equal(req.federationAuth.role, 'admin')
    }
    const peer = run({ ip: '192.168.1.50', authorization: 'Bearer peer-token' })
    assert.equal(peer.req.federationAuth.role, 'peer')
  })
})

test('federation admin actions need a local caller or the owner, even with auth mode off', () => {
  const { getKey } = require('../../server/services/owner-key-service')
  withEnv({ FEDERATION_AUTH_MODE: undefined, FEDERATION_AUTH_ALLOW_LOCAL: undefined }, () => {
    const remote = admin({ ip: '192.168.1.50' })
    assert.equal(remote.nextCalled, false)
    assert.equal(remote.res.statusCode, 403)
    assert.equal(admin({ ip: '192.168.1.50', authorization: `Bearer ${getKey()}` }).nextCalled, true)
    assert.equal(admin({ ip: '127.0.0.1' }).nextCalled, true)
  })
})

test('a client that a same-host proxy forwarded is not local', () => {
  const forwarded = [
    { 'x-forwarded-for': '192.168.1.50' },
    { 'x-forwarded-for': '127.0.0.1, 192.168.1.50' },
    { forwarded: 'for=192.168.1.50;proto=http' },
    { 'x-real-ip': '192.168.1.50' }
  ]
  withEnv({ FEDERATION_AUTH_MODE: undefined, FEDERATION_AUTH_ALLOW_LOCAL: undefined, TRUST_PROXY: undefined }, () => {
    for (const headers of forwarded) {
      const { req, res, nextCalled } = admin({ ip: '127.0.0.1', headers })
      assert.equal(req.federationAuth.isLocal, false, JSON.stringify(headers))
      assert.equal(nextCalled, false, JSON.stringify(headers))
      assert.equal(res.statusCode, 403)
    }
    assert.equal(admin({ ip: '127.0.0.1', headers: { 'x-forwarded-for': '127.0.0.1' } }).nextCalled, true)
  })
  withEnv({ FEDERATION_AUTH_MODE: 'token', FEDERATION_AUTH_TOKEN: 'abc', TRUST_PROXY: undefined }, () => {
    const { res, nextCalled } = run({ ip: '127.0.0.1', headers: { 'x-forwarded-for': '192.168.1.50' } })
    assert.equal(nextCalled, false)
    assert.equal(res.statusCode, 401)
  })
})

test('with TRUST_PROXY the address Express derived decides, not the proxy socket', () => {
  withEnv({ FEDERATION_AUTH_MODE: undefined, FEDERATION_AUTH_ALLOW_LOCAL: undefined, TRUST_PROXY: 'loopback' }, () => {
    const viaProxy = (ip) => {
      const req = { ...request({ ip }), socket: { remoteAddress: '127.0.0.1' } }
      requireFederationAuth()(req, fakeRes(), () => {})
      return req.federationAuth.isLocal
    }
    assert.equal(viaProxy('192.168.1.50'), false)
    assert.equal(viaProxy('127.0.0.1'), true)
  })
})

test('a loopback request under another Host or from another site is not local', () => {
  withEnv({ FEDERATION_AUTH_MODE: undefined, FEDERATION_AUTH_ALLOW_LOCAL: undefined, TRUST_PROXY: undefined }, () => {
    for (const headers of [
      { host: 'rebind.example:4420' },
      { origin: 'https://evil.example' },
      { origin: 'null' },
      { origin: 'http://localhost.evil.example' }
    ]) {
      const { res, nextCalled } = admin({ ip: '127.0.0.1', headers })
      assert.equal(nextCalled, false, JSON.stringify(headers))
      assert.equal(res.statusCode, 403)
    }
    for (const headers of [{ origin: 'http://localhost:4480' }, { host: '127.0.0.1:4420', origin: 'http://127.0.0.1:4420' }, { host: '[::1]:4420' }]) {
      assert.equal(admin({ ip: '127.0.0.1', headers }).nextCalled, true, JSON.stringify(headers))
    }
  })
})

test('a browser request from another site or a sandboxed frame is not local, even without Origin', () => {
  withEnv({ FEDERATION_AUTH_MODE: undefined, FEDERATION_AUTH_ALLOW_LOCAL: undefined, TRUST_PROXY: undefined }, () => {
    for (const site of ['cross-site', 'same-site']) {
      assert.equal(admin({ ip: '127.0.0.1', headers: { 'sec-fetch-site': site } }).nextCalled, false, site)
    }
    for (const site of ['same-origin', 'none']) {
      assert.equal(admin({ ip: '127.0.0.1', headers: { 'sec-fetch-site': site } }).nextCalled, true, site)
    }
  })
})

test('the owner has the admin role with auth mode off, so the peer trust gate lets them through', () => {
  const { getKey } = require('../../server/services/owner-key-service')
  withEnv({ FEDERATION_AUTH_MODE: undefined }, () => {
    const owner = run({ ip: '192.168.1.50', authorization: `Bearer ${getKey()}` })
    assert.equal(owner.req.federationAuth.role, 'admin')
    assert.equal(owner.req.federationAuth.isLocal, false)
    assert.equal(run({ ip: '192.168.1.50' }).req.federationAuth.role, 'bypass')
  })
})

test('peerHasTrust accepts only the listed levels unless trust gating is off', () => {
  const levels = ['verified', 'trusted']
  withEnv({ FEDERATION_TRUST_GATING: undefined }, () => {
    assert.equal(peerHasTrust({ trustLevel: 'verified' }, levels), true)
    assert.equal(peerHasTrust({ trustLevel: 'trusted' }, levels), true)
    for (const peer of [{ trustLevel: 'seen' }, { trustLevel: 'blocked' }, { trustLevel: 'unknown' }, {}, null]) {
      assert.equal(peerHasTrust(peer, levels), false, JSON.stringify(peer))
    }
  })
  withEnv({ FEDERATION_TRUST_GATING: 'false' }, () => {
    assert.equal(peerHasTrust({ trustLevel: 'seen' }, levels), true)
  })
})
