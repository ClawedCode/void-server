const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const http = require('http')
const express = require('express')
const { loadOrCreateKey, getKey } = require('../../server/services/owner-key-service')
const ownerRoutes = require('../../server/routes/owner')

loadOrCreateKey(fs.mkdtempSync(path.join(os.tmpdir(), 'owner-routes-')))

const startApp = async (t) => {
  const app = express()
  app.use(express.json())
  app.use('/api/owner', ownerRoutes)
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  t.after(() => new Promise(resolve => server.close(resolve)))
  const { port } = server.address()
  // http.request (unlike fetch) lets the test set Host, as a rebinding page or proxy would.
  return (method, route, headers = {}, body) => new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body)
    const req = http.request({
      host: '127.0.0.1',
      port,
      method,
      path: `/api/owner${route}`,
      headers: {
        host: `127.0.0.1:${port}`,
        ...(payload ? { 'content-type': 'application/json' } : {}),
        ...headers
      }
    }, res => {
      let data = ''
      res.on('data', chunk => { data += chunk })
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(data) }))
    })
    req.on('error', reject)
    req.end(payload)
  })
}

test('GET /key from loopback with a local Host returns the key', async (t) => {
  const call = await startApp(t)
  for (const host of [undefined, 'localhost:4401', '[::1]:4401']) {
    const res = await call('GET', '/key', host ? { host } : {})
    assert.equal(res.status, 200, String(host))
    assert.deepEqual(res.body, { key: getKey() })
  }
})

test('GET /key via the Vite proxy (xfwd, owner on this machine) returns the key', async (t) => {
  const call = await startApp(t)
  const res = await call('GET', '/key', { 'x-forwarded-for': '127.0.0.1' })
  assert.equal(res.status, 200)
  assert.deepEqual(res.body, { key: getKey() })
})

test('GET /key: the app (same-origin) and a typed address unlock; other sites and sandboxed frames do not', async (t) => {
  const call = await startApp(t)
  for (const site of ['same-origin', 'none']) {
    const res = await call('GET', '/key', { 'sec-fetch-site': site })
    assert.equal(res.status, 200, site)
    assert.deepEqual(res.body, { key: getKey() })
  }
  for (const site of ['cross-site', 'same-site']) {
    const res = await call('GET', '/key', { 'sec-fetch-site': site })
    assert.equal(res.status, 403, site)
    assert.equal(res.body.key, undefined)
  }
})

test('GET /key from loopback with non-loopback X-Forwarded-For -> 403', async (t) => {
  const call = await startApp(t)
  for (const headers of [
    { 'x-forwarded-for': '192.168.1.20' },
    { 'x-forwarded-for': '127.0.0.1, 192.168.1.20' },
    { forwarded: 'for=192.0.2.60' },
    { 'x-real-ip': '10.0.0.7' }
  ]) {
    const res = await call('GET', '/key', headers)
    assert.equal(res.status, 403, JSON.stringify(headers))
    assert.equal(res.body.success, false)
    assert.equal(res.body.key, undefined)
  }
})

test('GET /key with a rebinding Host (evil.example) -> 403', async (t) => {
  const call = await startApp(t)
  for (const host of ['evil.example', 'evil.example:4420']) {
    const res = await call('GET', '/key', { host })
    assert.equal(res.status, 403, host)
    assert.equal(res.body.key, undefined)
  }
})

test('POST /verify, GET /status and POST /rotate', async (t) => {
  const call = await startApp(t)
  const key = getKey()
  assert.deepEqual((await call('POST', '/verify', {}, { key })).body, { valid: true })
  assert.deepEqual((await call('POST', '/verify', {}, { key: 'nope' })).body, { valid: false })
  assert.equal((await call('GET', '/status')).body.owner, false)
  assert.equal((await call('GET', '/status', { authorization: `Bearer ${key}` })).body.owner, true)

  assert.equal((await call('POST', '/rotate')).status, 401)
  const rotated = await call('POST', '/rotate', { authorization: `Bearer ${key}` })
  assert.equal(rotated.status, 200)
  assert.match(rotated.body.key, /^[0-9a-f]{64}$/)
  assert.equal((await call('GET', '/status', { authorization: `Bearer ${key}` })).body.owner, false)
  assert.equal((await call('GET', '/status', { authorization: `Bearer ${rotated.body.key}` })).body.owner, true)
})
