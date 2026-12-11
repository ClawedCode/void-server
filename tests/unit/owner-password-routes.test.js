const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const express = require('express')
const { loadOrCreateKey, getKey } = require('../../server/services/owner-key-service')
const pw = require('../../server/services/owner-password-service')
const ownerRoutes = require('../../server/routes/owner')

const FAST = { N: 1024, r: 8, p: 1 }

const reset = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'owner-pw-routes-'))
  loadOrCreateKey(dir)
  pw.init(dir, { scryptParams: FAST })
}

let call = null
let server = null
test.after(() => new Promise(resolve => server.close(resolve)))
test.before(async () => {
  const app = express()
  app.use(express.json())
  app.use('/api/owner', ownerRoutes)
  server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  const { port } = server.address()
  call = async (method, route, { token, body, ua } = {}) => {
    const headers = {}
    if (token) headers.authorization = `Bearer ${token}`
    if (body !== undefined) headers['content-type'] = 'application/json'
    if (ua) headers['user-agent'] = ua
    const res = await fetch(`http://127.0.0.1:${port}/api/owner${route}`, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body)
    })
    return { status: res.status, body: await res.json().catch(() => null) }
  }
})

const login = (password, ua) => call('POST', '/login', { body: { password }, ua })

test('status reports whether a password is set', async () => {
  reset()
  assert.deepEqual((await call('GET', '/status')).body, { owner: false, passwordSet: false })
  await pw.setPassword('hunter2hunter2')
  assert.deepEqual((await call('GET', '/status', { token: getKey() })).body, { owner: true, passwordSet: true })
})

test('login without a password set -> 409', async () => {
  reset()
  const res = await login('whatever123')
  assert.equal(res.status, 409)
  assert.equal(res.body.success, false)
})

test('setting a password requires the owner', async () => {
  reset()
  assert.equal((await call('PUT', '/password', { body: { newPassword: 'longenough1' } })).status, 401)
  assert.equal(pw.isPasswordSet(), false)
})

test('the owner sets a password; too-short passwords are refused', async () => {
  reset()
  const short = await call('PUT', '/password', { token: getKey(), body: { newPassword: 'short' } })
  assert.equal(short.status, 400)
  const ok = await call('PUT', '/password', { token: getKey(), body: { newPassword: 'longenough1' } })
  assert.equal(ok.status, 200)
  assert.equal(pw.isPasswordSet(), true)
})

test('changing an existing password needs the current one', async () => {
  reset()
  await pw.setPassword('first-password')
  const missing = await call('PUT', '/password', { token: getKey(), body: { newPassword: 'second-password' } })
  assert.equal(missing.status, 403)
  const wrong = await call('PUT', '/password', { token: getKey(), body: { newPassword: 'second-password', currentPassword: 'nope-nope' } })
  assert.equal(wrong.status, 403)
  const ok = await call('PUT', '/password', { token: getKey(), body: { newPassword: 'second-password', currentPassword: 'first-password' } })
  assert.equal(ok.status, 200)
  assert.equal(await pw.verifyPassword('second-password'), true)
})

test('login: a wrong password is refused, the right one returns a session token that acts as owner', async () => {
  reset()
  await pw.setPassword('correct-password')
  const bad = await login('wrong-password')
  assert.equal(bad.status, 401)
  assert.equal(bad.body.token, undefined)

  const good = await login('correct-password', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)')
  assert.equal(good.status, 200)
  assert.match(good.body.token, /^[0-9a-f]{64}$/)
  assert.notEqual(good.body.token, getKey())

  assert.equal((await call('GET', '/status', { token: good.body.token })).body.owner, true)
  const sessions = (await call('GET', '/sessions', { token: good.body.token })).body.sessions
  assert.equal(sessions.length, 1)
  assert.equal(sessions[0].current, true)
  assert.match(sessions[0].label, /iPhone/)
})

test('a session cannot rotate the owner key', async () => {
  reset()
  await pw.setPassword('correct-password')
  const { token } = (await login('correct-password')).body
  const res = await call('POST', '/rotate', { token })
  assert.equal(res.status, 403)
})

test('changing the password from a session keeps that session and signs out the others', async () => {
  reset()
  await pw.setPassword('correct-password')
  const mine = (await login('correct-password')).body.token
  const other = (await login('correct-password')).body.token
  const res = await call('PUT', '/password', { token: mine, body: { newPassword: 'new-password-1', currentPassword: 'correct-password' } })
  assert.equal(res.status, 200)
  assert.equal((await call('GET', '/status', { token: mine })).body.owner, true)
  assert.equal((await call('GET', '/status', { token: other })).body.owner, false)
})

test('revoking a session by id signs that device out', async () => {
  reset()
  await pw.setPassword('correct-password')
  const { token } = (await login('correct-password')).body
  const [session] = (await call('GET', '/sessions', { token: getKey() })).body.sessions
  assert.equal(session.current, false)
  assert.equal((await call('DELETE', `/sessions/${session.id}`, { token: getKey() })).status, 200)
  assert.equal((await call('GET', '/status', { token })).body.owner, false)
  assert.equal((await call('DELETE', '/sessions/ffffffffffffffff', { token: getKey() })).status, 404)
})

test('signing out all other devices keeps the caller', async () => {
  reset()
  await pw.setPassword('correct-password')
  const mine = (await login('correct-password')).body.token
  const other = (await login('correct-password')).body.token
  const res = await call('DELETE', '/sessions', { token: mine })
  assert.equal(res.status, 200)
  assert.equal(res.body.revoked, 1)
  assert.equal((await call('GET', '/status', { token: mine })).body.owner, true)
  assert.equal((await call('GET', '/status', { token: other })).body.owner, false)
})

test('logout ends the calling session', async () => {
  reset()
  await pw.setPassword('correct-password')
  const { token } = (await login('correct-password')).body
  assert.equal((await call('POST', '/logout', { token })).status, 200)
  assert.equal((await call('GET', '/status', { token })).body.owner, false)
})

test('removing the password needs the current one and signs out every session', async () => {
  reset()
  await pw.setPassword('correct-password')
  const { token } = (await login('correct-password')).body
  assert.equal((await call('DELETE', '/password', { token: getKey(), body: { currentPassword: 'nope-nope' } })).status, 403)
  assert.equal((await call('DELETE', '/password', { token: getKey(), body: { currentPassword: 'correct-password' } })).status, 200)
  assert.equal(pw.isPasswordSet(), false)
  assert.equal((await call('GET', '/status', { token })).body.owner, false)
})

// Runs last: the login limiter is per process and would starve later tests.
test('login attempts are rate limited', async () => {
  reset()
  await pw.setPassword('correct-password')
  let limited = false
  for (let i = 0; i < 15 && !limited; i++) limited = (await login('wrong-password')).status === 429
  assert.equal(limited, true)
})
