const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const pw = require('../../server/services/owner-password-service')

// Cheap scrypt cost so the suite stays fast; production uses the default (much higher) cost.
const FAST = { N: 1024, r: 8, p: 1 }
const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'owner-pw-'))
const fresh = () => { const dir = tempDir(); pw.init(dir, { scryptParams: FAST }); return dir }

test('no password is set on a fresh install', () => {
  fresh()
  assert.equal(pw.isPasswordSet(), false)
})

test('setPassword stores only a salted hash with mode 0600, and verifies', async () => {
  const dir = fresh()
  await pw.setPassword('correct horse battery')
  assert.equal(pw.isPasswordSet(), true)
  const file = path.join(dir, '.owner-password.json')
  assert.equal(fs.statSync(file).mode & 0o777, 0o600)
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /correct horse/)
  assert.equal(await pw.verifyPassword('correct horse battery'), true)
  assert.equal(await pw.verifyPassword('wrong password!'), false)
  assert.equal(await pw.verifyPassword(''), false)
  assert.equal(await pw.verifyPassword(undefined), false)
})

test('the password survives a reload', async () => {
  const dir = fresh()
  await pw.setPassword('persisted password')
  pw.init(dir, { scryptParams: FAST })
  assert.equal(await pw.verifyPassword('persisted password'), true)
})

test('setPassword rejects passwords shorter than 8 or longer than 256 characters', async () => {
  fresh()
  await assert.rejects(pw.setPassword('short'), /at least 8/)
  await assert.rejects(pw.setPassword('x'.repeat(257)), /at most 256/)
  await assert.rejects(pw.setPassword(42), /at least 8/)
})

test('verifyPassword is false when no password is set', async () => {
  fresh()
  assert.equal(await pw.verifyPassword('anything at all'), false)
})

test('sessions: create, verify, list without the token, revoke', () => {
  const dir = fresh()
  const { token, session } = pw.createSession('iPhone Safari')
  assert.match(token, /^[0-9a-f]{64}$/)
  assert.equal(pw.verifySession(token).id, session.id)
  assert.equal(pw.verifySession('nope'), null)
  assert.equal(pw.verifySession(undefined), null)
  const listed = pw.listSessions()
  assert.equal(listed.length, 1)
  assert.equal(listed[0].label, 'iPhone Safari')
  assert.equal(listed[0].token, undefined)
  assert.doesNotMatch(fs.readFileSync(path.join(dir, '.owner-sessions.json'), 'utf8'), new RegExp(token))
  assert.equal(fs.statSync(path.join(dir, '.owner-sessions.json')).mode & 0o777, 0o600)
  assert.equal(pw.revokeSession(session.id), true)
  assert.equal(pw.verifySession(token), null)
  assert.equal(pw.revokeSession(session.id), false)
})

test('sessions survive a reload; expired ones do not', () => {
  const dir = fresh()
  const { token } = pw.createSession('laptop')
  const { token: old } = pw.createSession('old', { ttlMs: -1 })
  pw.init(dir, { scryptParams: FAST })
  assert.ok(pw.verifySession(token))
  assert.equal(pw.verifySession(old), null)
  assert.equal(pw.listSessions().length, 1)
})

test('revokeAllSessions can keep one session', () => {
  fresh()
  const a = pw.createSession('a')
  const b = pw.createSession('b')
  const removed = pw.revokeAllSessions({ exceptId: a.session.id })
  assert.deepEqual(removed, [b.session.id])
  assert.ok(pw.verifySession(a.token))
  assert.equal(pw.verifySession(b.token), null)
})

test('changing or clearing the password does not itself touch sessions (routes decide)', async () => {
  fresh()
  await pw.setPassword('first password')
  const { token } = pw.createSession('x')
  await pw.setPassword('second password')
  assert.ok(pw.verifySession(token))
  pw.clearPassword()
  assert.equal(pw.isPasswordSet(), false)
})
