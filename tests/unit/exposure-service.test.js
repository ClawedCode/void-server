// Network exposure report (server/services/exposure-service.js): bind address, reachable interfaces,
// TLS front ends, auth state, federation and the plain-language warnings, from injected inputs.
const test = require('node:test')
const assert = require('node:assert/strict')
const { createExposureService, classifyAddress, listeningInterfaces } = require('../../server/services/exposure-service')

const LOOPBACK = { lo0: [{ address: '127.0.0.1', family: 'IPv4', internal: true }, { address: '::1', family: 'IPv6', internal: true }] }
const LAN = { en0: [{ address: '192.168.1.20', family: 'IPv4', internal: false }, { address: 'fe80::1', family: 'IPv6', internal: false }] }
const TAILNET = { utun4: [{ address: '100.101.102.103', family: 'IPv4', internal: false }, { address: 'fd7a:115c:a1e0::1', family: 'IPv6', internal: false }] }
const PUBLIC = { eth0: [{ address: '203.0.113.7', family: 'IPv4', internal: false }] }

const tailscaleOff = { state: 'off', url: null, funnel: false, message: 'Tailscale HTTPS is off' }
const tailscaleOn = { state: 'on', url: 'https://void-box.tail1234.ts.net', funnel: false, message: 'On' }

const report = (overrides = {}) => createExposureService({
  interfaces: () => ({ ...LOOPBACK, ...LAN }),
  listenAddress: () => ({ address: '0.0.0.0', family: 'IPv4', port: 4455 }),
  env: {},
  owner: { isPasswordSet: () => false, listSessions: () => [] },
  isFederationEnabled: () => false,
  tailscaleStatus: async () => tailscaleOff,
  ...overrides
}).report()

const ids = (r) => r.warnings.map(w => w.id)

test('classifyAddress sorts addresses into loopback, tailscale, lan and public', () => {
  assert.equal(classifyAddress('127.0.0.1'), 'loopback')
  assert.equal(classifyAddress('::1'), 'loopback')
  assert.equal(classifyAddress('100.64.0.1'), 'tailscale')
  assert.equal(classifyAddress('100.127.255.254'), 'tailscale')
  assert.equal(classifyAddress('100.128.0.1'), 'public')
  assert.equal(classifyAddress('fd7a:115c:a1e0:ab12::1'), 'tailscale')
  for (const lan of ['10.0.0.5', '172.16.0.1', '172.31.255.1', '192.168.0.2', '169.254.1.1', 'fe80::1', 'fd12:3456::1']) {
    assert.equal(classifyAddress(lan), 'lan', lan)
  }
  for (const pub of ['172.32.0.1', '8.8.8.8', '203.0.113.7', '2001:db8::1']) assert.equal(classifyAddress(pub), 'public', pub)
})

test('listeningInterfaces follows the bind address', () => {
  const all = { ...LOOPBACK, ...LAN, ...TAILNET }
  assert.deepEqual(listeningInterfaces(all, '0.0.0.0').map(i => i.address), ['192.168.1.20', '100.101.102.103'])
  assert.deepEqual(listeningInterfaces(all, '::').map(i => i.address), ['192.168.1.20', 'fe80::1', '100.101.102.103', 'fd7a:115c:a1e0::1'])
  assert.deepEqual(listeningInterfaces(all, '127.0.0.1'), [])
  assert.deepEqual(listeningInterfaces(all, '192.168.1.20').map(i => [i.name, i.kind]), [['en0', 'lan']])
  assert.deepEqual(listeningInterfaces(undefined, '0.0.0.0'), [])
})

test('LAN without HTTPS warns about unencrypted password sign-in', async () => {
  const r = await report()
  assert.deepEqual(r.bind, { address: '0.0.0.0', port: 4455, allInterfaces: true })
  assert.equal(r.reachable.beyondLoopback, true)
  assert.equal(r.reachable.lan, true)
  assert.deepEqual(r.reachable.interfaces, [{ name: 'en0', address: '192.168.1.20', family: 'IPv4', kind: 'lan' }])
  assert.equal(r.tls.detected, false)
  const warning = r.warnings.find(w => w.id === 'lan-plain-http')
  assert.equal(warning.level, 'warn')
  assert.match(warning.message, /Listening on the LAN without HTTPS: a password sign-in from another device travels unencrypted/)
  assert.ok(warning.hint)
})

test('loopback only: no reachability, no warnings', async () => {
  const r = await report({ listenAddress: () => ({ address: '127.0.0.1', family: 'IPv4', port: 4455 }) })
  assert.equal(r.reachable.beyondLoopback, false)
  assert.deepEqual(r.reachable.interfaces, [])
  assert.deepEqual(r.warnings, [])
})

test('tailnet-only reachability is not a plain-HTTP warning (WireGuard encrypts it)', async () => {
  const r = await report({ interfaces: () => ({ ...LOOPBACK, ...TAILNET }) })
  assert.equal(r.reachable.beyondLoopback, true)
  assert.equal(r.reachable.lan, false)
  assert.equal(r.reachable.tailnet, true)
  assert.ok(!ids(r).includes('lan-plain-http'))
})

test('Tailscale serve on counts as HTTPS; plain HTTP still open on the LAN is an info note', async () => {
  const r = await report({ tailscaleStatus: async () => tailscaleOn })
  assert.equal(r.tls.detected, true)
  assert.equal(r.tls.tailscaleServe, true)
  assert.equal(r.tls.tailscaleUrl, 'https://void-box.tail1234.ts.net')
  assert.ok(!ids(r).includes('lan-plain-http'))
  const note = r.warnings.find(w => w.id === 'lan-http-still-open')
  assert.equal(note.level, 'info')
  assert.match(note.message, /https:\/\/void-box\.tail1234\.ts\.net/)
})

test('TRUST_PROXY counts as a declared HTTPS front end; a hop count on a LAN-reachable port warns', async () => {
  const proxied = await report({ env: { TRUST_PROXY: 'loopback' } })
  assert.equal(proxied.tls.trustProxy, true)
  assert.equal(proxied.tls.detected, true)
  assert.ok(!ids(proxied).includes('trust-proxy-hops'))

  const hops = await report({ env: { TRUST_PROXY: '1' } })
  assert.ok(ids(hops).includes('trust-proxy-hops'))
  assert.match(hops.warnings.find(w => w.id === 'trust-proxy-hops').message, /X-Forwarded-For/)
})

test('a public address warns about internet reachability', async () => {
  const r = await report({ interfaces: () => ({ ...LOOPBACK, ...PUBLIC }) })
  assert.equal(r.reachable.public, true)
  const w = r.warnings.find(x => x.id === 'public-address')
  assert.equal(w.level, 'warn')
  assert.match(w.message, /203\.0\.113\.7/)
  assert.match(w.message, /4455/)
})

test('auth state: password, active sessions, ADMIN_TOKEN as a boolean only', async () => {
  const r = await report({
    env: { ADMIN_TOKEN: 'super-secret-admin-token-value' },
    owner: { isPasswordSet: () => true, listSessions: () => [{ id: 'a' }, { id: 'b' }] }
  })
  assert.deepEqual(r.auth, { ownerPasswordSet: true, activeSessions: 2, adminTokenSet: true })
  assert.doesNotMatch(JSON.stringify(r), /super-secret-admin-token-value/)
})

test('federation open to unauthenticated peers on the network warns', async () => {
  const r = await report({ isFederationEnabled: () => true, env: { FEDERATION_MODE: 'dht' } })
  assert.deepEqual(r.federation, { enabled: true, mode: 'dht', authMode: 'off' })
  assert.ok(ids(r).includes('federation-open'))

  const authed = await report({ isFederationEnabled: () => true, env: { FEDERATION_AUTH_MODE: 'required' } })
  assert.equal(authed.federation.mode, 'relay')
  assert.ok(!ids(authed).includes('federation-open'))

  const off = await report({ isFederationEnabled: () => false })
  assert.ok(!ids(off).includes('federation-open'))
})

test('funnel on is a warning', async () => {
  const r = await report({ tailscaleStatus: async () => ({ ...tailscaleOn, funnel: true }) })
  assert.equal(r.warnings.find(w => w.id === 'tailscale-funnel').level, 'warn')
})

test('the Tailscale summary carries state and message only', async () => {
  const r = await report({ tailscaleStatus: async () => ({ ...tailscaleOff, hostname: 'x', version: '1' }) })
  assert.deepEqual(r.tailscale, { state: 'off', message: 'Tailscale HTTPS is off' })
})

test('before listen the configured port is reported', async () => {
  const r = await report({ listenAddress: () => null, port: 4999, bindHost: '0.0.0.0' })
  assert.deepEqual(r.bind, { address: '0.0.0.0', port: 4999, allInterfaces: true })
})

test('report text never carries keys or tokens', async () => {
  const r = await report({ env: { ADMIN_TOKEN: 'tok-123456789', FEDERATION_ADMIN_TOKEN: 'fed-987654321', TRUST_PROXY: 'loopback' } })
  const text = JSON.stringify(r)
  assert.doesNotMatch(text, /tok-123456789|fed-987654321/)
})
