// MCP HTTP access: enabled, loopback by socket address (headers can only deny), loopback Host/Origin,
// the MCP bearer key, and a rate limit.
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')
const express = require('express')
const { createMcpStore } = require('../../server/services/mcp/store')
const { checkMcpAccess, createMcpGuard } = require('../../server/middleware/mcp-auth')
const { tmpDir } = require('./helpers/tmp-dir')

const newStore = () => createMcpStore({ dir: path.join(tmpDir('mcp-auth-'), 'mcp') })

const fakeReq = ({ address = '127.0.0.1', headers = {}, key, ip } = {}) => ({
  socket: { remoteAddress: address },
  ip: ip ?? address,
  headers: { host: '127.0.0.1:4401', ...(key && { authorization: `Bearer ${key}` }), ...headers }
})

test('disabled MCP refuses even a local caller', async () => {
  const store = newStore()
  const denied = checkMcpAccess(fakeReq({ key: 'x' }), store)
  assert.equal(denied.status, 403)
  assert.match(denied.error, /disabled/)
})

test('loopback is judged by the socket address; forwarding headers can only deny', async () => {
  const store = newStore()
  const { key } = await store.updateConfig({ enabled: true })
  assert.equal(checkMcpAccess(fakeReq({ key }), store), null)
  assert.equal(checkMcpAccess(fakeReq({ key, address: '::1', headers: { host: '[::1]:4401' } }), store), null)
  assert.equal(checkMcpAccess(fakeReq({ key, address: '::ffff:127.0.0.1', headers: { host: 'localhost:4401' } }), store), null)

  // A LAN peer claiming to be local through X-Forwarded-For, or with a loopback req.ip (trust proxy)
  for (const req of [
    fakeReq({ key, address: '192.168.1.20', headers: { 'x-forwarded-for': '127.0.0.1' } }),
    fakeReq({ key, address: '10.0.0.7', ip: '127.0.0.1' }),
    fakeReq({ key, address: null, ip: '127.0.0.1' })
  ]) {
    assert.equal(checkMcpAccess(req, store).status, 403)
  }
  // A local proxy forwarding a LAN client
  assert.equal(checkMcpAccess(fakeReq({ key, headers: { 'x-forwarded-for': '192.168.1.20' } }), store).status, 403)
})

test('Host and Origin must name this machine (DNS rebinding, browser pages)', async () => {
  const store = newStore()
  const { key } = await store.updateConfig({ enabled: true })
  assert.equal(checkMcpAccess(fakeReq({ key, headers: { host: 'evil.example:4401' } }), store).status, 403)
  assert.equal(checkMcpAccess(fakeReq({ key, headers: { origin: 'https://evil.example' } }), store).status, 403)
  assert.equal(checkMcpAccess(fakeReq({ key, headers: { origin: 'http://localhost:5173' } }), store), null)
})

test('Sec-Fetch-Site, when a browser sends it, must be same-origin or none', async () => {
  const store = newStore()
  const { key } = await store.updateConfig({ enabled: true })
  for (const site of ['same-origin', 'none']) {
    assert.equal(checkMcpAccess(fakeReq({ key, headers: { 'sec-fetch-site': site } }), store), null, site)
  }
  for (const site of ['same-site', 'cross-site']) {
    assert.equal(checkMcpAccess(fakeReq({ key, headers: { 'sec-fetch-site': site } }), store).status, 403, site)
  }
})

test('a missing, wrong or owner key is refused with 401', async () => {
  const store = newStore()
  const { key } = await store.updateConfig({ enabled: true })
  for (const candidate of [undefined, 'wrong', key.toUpperCase(), `${key}0`, 'a'.repeat(64)]) {
    const denied = checkMcpAccess(fakeReq({ key: candidate }), store)
    assert.equal(denied.status, 401, String(candidate))
  }
  const lowerCaseScheme = fakeReq({ headers: { authorization: `bearer ${key}` } })
  assert.equal(checkMcpAccess(lowerCaseScheme, store), null)
})

test('a rotated key replaces the old one at once', async () => {
  const store = newStore()
  const { key } = await store.updateConfig({ enabled: true })
  const rotated = store.rotateKey()
  assert.equal(checkMcpAccess(fakeReq({ key }), store).status, 401)
  assert.equal(checkMcpAccess(fakeReq({ key: rotated }), store), null)
})

test('the guard answers JSON-RPC errors over HTTP and rate limits requests', async (t) => {
  const store = newStore()
  const { key } = await store.updateConfig({ enabled: true })
  const app = express()
  app.post('/mcp', createMcpGuard({ store, limit: 3 }), (req, res) => res.json({ ok: true }))
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  t.after(() => new Promise(resolve => server.close(resolve)))
  const url = `http://127.0.0.1:${server.address().port}/mcp`
  const post = (headers = {}) => fetch(url, { method: 'POST', headers })

  const missing = await post()
  assert.equal(missing.status, 401)
  assert.match(missing.headers.get('www-authenticate'), /^Bearer/)
  const body = await missing.json()
  assert.equal(body.jsonrpc, '2.0')
  assert.equal(body.id, null)
  assert.match(body.error.message, /key/)

  assert.equal((await post({ 'x-forwarded-for': '203.0.113.9', authorization: `Bearer ${key}` })).status, 403)
  assert.equal((await post({ authorization: `Bearer ${key}` })).status, 200)
  // Failed attempts count too: the fourth request in the window is limited
  const limited = await post({ authorization: `Bearer ${key}` })
  assert.equal(limited.status, 429)
  assert.equal((await limited.json()).error.code, -32000)
})
