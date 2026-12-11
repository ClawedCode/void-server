// Owner actions land in the audit log with the right actor (end-to-end through the real routes).
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')

const dataDir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'audit-sites-')), 'data')
process.env.VOID_DATA_DIR = dataDir

const express = require('express')
const { loadOrCreateKey, getKey } = require('../../server/services/owner-key-service')
const ownerPassword = require('../../server/services/owner-password-service')
const ownerRoutes = require('../../server/routes/owner')
const audit = require('../../server/services/audit-log')

loadOrCreateKey(dataDir)
ownerPassword.init(dataDir, { scryptParams: { N: 1024, r: 8, p: 1 } })

let call = null
let server = null
test.before(async () => {
  const app = express()
  app.use(express.json())
  app.use('/api/owner', ownerRoutes)
  server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  const { port } = server.address()
  call = async (method, route, { token, body, ua } = {}) => {
    const headers = { 'content-type': 'application/json' }
    if (token) headers.authorization = `Bearer ${token}`
    if (ua) headers['user-agent'] = ua
    const res = await fetch(`http://127.0.0.1:${port}/api/owner${route}`, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body)
    })
    return { status: res.status, body: await res.json().catch(() => null) }
  }
})
test.after(() => new Promise(resolve => server.close(resolve)))

// record() is fire-and-forget at call sites; give the append queue a moment.
const latest = async (n) => {
  await new Promise(resolve => setTimeout(resolve, 50))
  return (await audit.list({ limit: n })).events
}

test('owner password, sign-in and session actions are audited with device labels', async () => {
  assert.equal((await call('PUT', '/password', { token: getKey(), body: { newPassword: 'correct-horse-1' } })).status, 200)
  const login = await call('POST', '/login', { body: { password: 'correct-horse-1' }, ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) Version/17.0 Mobile Safari/604.1' })
  assert.equal(login.status, 200)
  const phone = login.body.token

  const other = await call('POST', '/login', { body: { password: 'correct-horse-1' }, ua: 'Mozilla/5.0 (Windows NT 10.0) Firefox/120.0' })
  const otherId = (await call('GET', '/sessions', { token: phone })).body.sessions.find(s => s.label === 'Windows · Firefox').id
  assert.equal(other.status, 200)
  assert.equal((await call('DELETE', `/sessions/${otherId}`, { token: phone })).status, 200)
  assert.equal((await call('POST', '/logout', { token: phone })).status, 200)

  const events = await latest(10)
  assert.deepEqual(events.map(e => e.action), [
    'owner.session.signout', 'owner.session.revoke', 'owner.login', 'owner.login', 'owner.password.set'
  ])
  assert.deepEqual(events[0].actor.label, 'iPhone · Safari')
  assert.equal(events[0].actor.type, 'session')
  assert.equal(events[1].target, otherId)
  assert.equal(events[1].actor.label, 'iPhone · Safari')
  assert.equal(events[4].actor.type, 'owner-key')
  const raw = fs.readdirSync(path.join(dataDir, 'audit')).map(f => fs.readFileSync(path.join(dataDir, 'audit', f), 'utf8')).join('')
  assert.ok(!raw.includes('correct-horse-1'))
  assert.ok(!raw.includes(phone))
})

test('key rotation is recorded with the key holder as actor even though the key changed', async () => {
  const oldKey = getKey()
  const res = await call('POST', '/rotate', { token: oldKey })
  assert.equal(res.status, 200)
  const [event] = await latest(1)
  assert.equal(event.action, 'owner.key.rotate')
  assert.deepEqual(event.actor, { type: 'owner-key', label: 'Owner key' })
  const raw = fs.readdirSync(path.join(dataDir, 'audit')).map(f => fs.readFileSync(path.join(dataDir, 'audit', f), 'utf8')).join('')
  assert.ok(!raw.includes(res.body.key))
  assert.ok(!raw.includes(oldKey))
})

test('removing the password is recorded before every session ends', async () => {
  const res = await call('DELETE', '/password', { token: getKey(), body: { currentPassword: 'correct-horse-1' } })
  assert.equal(res.status, 200)
  const [event] = await latest(1)
  assert.equal(event.action, 'owner.password.remove')
  assert.equal(event.actor.type, 'owner-key')
  assert.equal(typeof event.detail.revokedSessions, 'number')
})
