// Locality predicates (server/middleware/locality.js) across proxy scenarios. req.ip comes from Express's own
// request prototype, so TRUST_PROXY rows see exactly the address Express would derive.
const test = require('node:test')
const assert = require('node:assert/strict')
const express = require('express')
const { isLoopbackClient, isLocalClient, isLocalHttp, isLoopbackSocket, isLoopbackHostHeader, parseTrustProxy } =
  require('../../server/middleware/locality')
const { hasAdminToken } = require('../../server/middleware/require-owner')

const withEnv = (vars, fn) => {
  const saved = Object.fromEntries(Object.keys(vars).map(k => [k, process.env[k]]))
  const apply = (v) => Object.entries(v).forEach(([k, val]) => {
    if (val === undefined) delete process.env[k]
    else process.env[k] = val
  })
  apply(vars)
  try { return fn() } finally { apply(saved) }
}

// A request as Express builds it, with `trust proxy` set from TRUST_PROXY the way server/index.js does.
const expressRequest = ({ trustProxy, socket, xff, host = 'localhost:4420', headers = {} }) => {
  const app = express()
  const trust = parseTrustProxy(trustProxy)
  if (trust !== false) app.set('trust proxy', trust)
  const req = Object.create(app.request)
  req.socket = { remoteAddress: socket }
  req.headers = { host, ...(xff ? { 'x-forwarded-for': xff } : {}), ...headers }
  return req
}

const REMOTE = '203.0.113.7'
const LAN = '192.168.1.20'

// [scenario, request, isLoopbackClient, isLocalClient, strict isLocalHttp]
const SCENARIOS = [
  ['direct IPv4 loopback', { socket: '127.0.0.1' }, true, true, true],
  ['direct 127.0.0.0/8 loopback', { socket: '127.4.5.6', host: '127.0.0.1:4420' }, true, true, true],
  ['direct IPv6 loopback', { socket: '::1', host: '[::1]:4420' }, true, true, true],
  ['direct IPv4-mapped loopback', { socket: '::ffff:127.0.0.1' }, true, true, true],
  ['IPv4-mapped LAN address', { socket: `::ffff:${LAN}` }, false, false, false],
  ['remote client', { socket: LAN }, false, false, false],
  ['remote client spoofing X-Forwarded-For', { socket: LAN, xff: '127.0.0.1' }, false, false, false],
  ['remote client spoofing X-Forwarded-For, TRUST_PROXY=loopback', { trustProxy: 'loopback', socket: LAN, xff: '127.0.0.1' }, false, false, false],
  ['same-host proxy without TRUST_PROXY, remote client', { socket: '127.0.0.1', xff: REMOTE }, false, false, false],
  ['same-host proxy without TRUST_PROXY, spoofed entry ahead of the real one', { socket: '127.0.0.1', xff: `127.0.0.1, ${REMOTE}` }, false, false, false],
  ['same-host proxy without TRUST_PROXY, browser on this machine (Vite xfwd)', { socket: '127.0.0.1', xff: '127.0.0.1' }, true, true, true],
  ['same-host proxy without TRUST_PROXY, X-Real-IP names a remote client', { socket: '127.0.0.1', headers: { 'x-real-ip': REMOTE } }, false, false, false],
  ['same-host proxy without TRUST_PROXY, Forwarded names a remote client', { socket: '127.0.0.1', headers: { forwarded: `for=${REMOTE};proto=http` } }, false, false, false],
  ['same-host proxy without TRUST_PROXY, Forwarded IPv6 loopback with port', { socket: '127.0.0.1', headers: { forwarded: 'for="[::1]:51000"' } }, true, true, true],
  ['same-host proxy with TRUST_PROXY=loopback, remote client', { trustProxy: 'loopback', socket: '127.0.0.1', xff: REMOTE }, false, false, false],
  ['same-host proxy with TRUST_PROXY=loopback, spoofed entry ahead of the real one', { trustProxy: 'loopback', socket: '127.0.0.1', xff: `127.0.0.1, ${REMOTE}` }, false, false, false],
  ['same-host proxy with TRUST_PROXY=loopback, browser on this machine', { trustProxy: 'loopback', socket: '127.0.0.1', xff: '127.0.0.1' }, true, true, true],
  ['same-host IPv6 proxy with TRUST_PROXY=loopback, IPv6 loopback client', { trustProxy: 'loopback', socket: '::1', xff: '::1', host: '[::1]:4420' }, true, true, true],
  // A hop count trusts whoever connects: that is why the strict check never reads req.ip
  ['TRUST_PROXY=1, remote client spoofing X-Forwarded-For directly', { trustProxy: '1', socket: LAN, xff: '127.0.0.1' }, true, true, false],
  ['loopback peer, DNS-rebinding Host', { socket: '127.0.0.1', host: 'rebind.example:4420' }, true, false, false],
  ['loopback peer, foreign Origin', { socket: '127.0.0.1', headers: { origin: 'https://evil.example' } }, true, false, false],
  ['loopback peer, Origin null', { socket: '127.0.0.1', headers: { origin: 'null' } }, true, false, false],
  ['loopback peer, loopback Origin', { socket: '127.0.0.1', headers: { origin: 'http://localhost:4480' } }, true, true, true],
  // Sec-Fetch-Site: what a browser says about who asked. Absent (curl, the CLI) is judged as before.
  ['built app, same-origin fetch', { socket: '127.0.0.1', headers: { 'sec-fetch-site': 'same-origin' } }, true, true, true],
  ['built app, same-origin POST with Origin', { socket: '127.0.0.1', headers: { origin: 'http://localhost:4420', 'sec-fetch-site': 'same-origin' } }, true, true, true],
  ['Vite dev proxy (changeOrigin, xfwd), same-origin fetch', { socket: '127.0.0.1', xff: '127.0.0.1', host: '127.0.0.1:4420', headers: { 'sec-fetch-site': 'same-origin' } }, true, true, true],
  ['address typed into the browser', { socket: '127.0.0.1', headers: { 'sec-fetch-site': 'none' } }, true, true, true],
  ['GET without Origin from another site', { socket: '127.0.0.1', headers: { 'sec-fetch-site': 'cross-site' } }, true, false, false],
  ['GET without Origin from another port on localhost', { socket: '127.0.0.1', headers: { 'sec-fetch-site': 'same-site' } }, true, false, false],
  ['POST from another port on localhost with a loopback Origin', { socket: '127.0.0.1', headers: { origin: 'http://localhost:3000', 'sec-fetch-site': 'same-site' } }, true, false, false],
  ['GET from an opaque-origin (sandboxed) frame', { socket: '127.0.0.1', headers: { 'sec-fetch-site': 'cross-site' } }, true, false, false],
  ['Sec-Fetch-Site in another case', { socket: '127.0.0.1', headers: { 'sec-fetch-site': 'Same-Origin' } }, true, false, false],
  ['Sec-Fetch-Site sent twice', { socket: '127.0.0.1', headers: { 'sec-fetch-site': 'same-origin, cross-site' } }, true, false, false],
  ['Sec-Fetch-Site empty', { socket: '127.0.0.1', headers: { 'sec-fetch-site': '' } }, true, false, false],
  ['same-origin does not excuse a remote client', { socket: LAN, headers: { 'sec-fetch-site': 'same-origin' } }, false, false, false]
]

for (const [name, options, client, localClient, strict] of SCENARIOS) {
  test(`locality: ${name}`, () => withEnv({ TRUST_PROXY: options.trustProxy }, () => {
    const req = expressRequest(options)
    assert.equal(isLoopbackClient(req), client, 'isLoopbackClient')
    assert.equal(isLocalClient(req), localClient, 'isLocalClient')
    assert.equal(isLocalHttp(req), strict, 'isLocalHttp')
    // The strict check reads only the socket and headers, so a socket handshake gives the same answer
    assert.equal(isLoopbackSocket({ handshake: { address: options.socket, headers: req.headers } }), strict, 'isLoopbackSocket')
  }))
}

test('locality: the strict check never falls back to req.ip', () => withEnv({ TRUST_PROXY: 'loopback' }, () => {
  assert.equal(isLocalHttp({ ip: '127.0.0.1', headers: { host: 'localhost:4420' } }), false)
}))

test('locality: Host must literally name this machine, with a valid port', () => {
  for (const host of ['localhost', 'localhost:4420', 'LOCALHOST:80', '127.0.0.1:4420', '[::1]', '[::1]:4420']) {
    assert.equal(isLoopbackHostHeader(host), true, host)
  }
  for (const host of ['localhost:99999', 'localhost:', '127.1', '2130706433', 'localhost.evil.example', 'evil@localhost', '::1', '', undefined]) {
    assert.equal(isLoopbackHostHeader(host), false, String(host))
  }
})

test('hasAdminToken compares ADMIN_TOKEN in constant time and needs it set', () => {
  const req = (authorization) => ({ headers: { authorization } })
  withEnv({ ADMIN_TOKEN: 'secret' }, () => {
    assert.equal(hasAdminToken(req('Bearer secret')), true)
    for (const auth of ['Bearer secreT', 'Bearer secret2', 'Bearer ééé', 'secret', undefined]) {
      assert.equal(hasAdminToken(req(auth)), false, String(auth))
    }
  })
  withEnv({ ADMIN_TOKEN: undefined }, () => assert.equal(hasAdminToken(req('Bearer ')), false))
})
