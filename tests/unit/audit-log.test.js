const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const express = require('express')
const { loadOrCreateKey, getKey } = require('../../server/services/owner-key-service')
const ownerPassword = require('../../server/services/owner-password-service')
const { registerSecret } = require('../../server/lib/scrub')
const { createAuditLog, actorOf } = require('../../server/services/audit-log')
const { createAuditRoutes } = require('../../server/routes/audit')
const { tmpDir } = require('./helpers/tmp-dir')

const keyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'audit-key-'))
loadOrCreateKey(keyDir)
ownerPassword.init(keyDir, { scryptParams: { N: 1024, r: 8, p: 1 } })

const auditDir = () => path.join(tmpDir('audit-'), 'audit')
const ownerReq = () => ({ headers: { authorization: `Bearer ${getKey()}` } })
const clockAt = (iso) => { let t = new Date(iso).getTime(); return () => new Date(t++) }
const readLines = (file) => fs.readFileSync(file, 'utf8').split('\n').filter(Boolean)

test('record appends one JSON line per event to data/audit/YYYY-MM.jsonl', async () => {
  const dir = auditDir()
  const audit = createAuditLog({ dir, now: clockAt('2026-03-15T10:00:00.000Z') })
  const entry = await audit.record(ownerReq(), 'plugin.install', 'void-plugin-demo', { source: 'catalog' })
  assert.equal(entry.action, 'plugin.install')
  const file = path.join(dir, '2026-03.jsonl')
  const [line] = readLines(file)
  assert.deepEqual(JSON.parse(line), {
    ts: '2026-03-15T10:00:00.000Z',
    actor: { type: 'owner-key', label: 'Owner key' },
    action: 'plugin.install',
    target: 'void-plugin-demo',
    detail: { source: 'catalog' }
  })
})

test('the log is append-only: earlier bytes never change', async () => {
  const dir = auditDir()
  const audit = createAuditLog({ dir, now: clockAt('2026-03-01T00:00:00.000Z') })
  await audit.record(ownerReq(), 'a.one', 'x')
  await audit.record(ownerReq(), 'a.two', 'y')
  const file = path.join(dir, '2026-03.jsonl')
  const before = fs.readFileSync(file, 'utf8')
  await audit.record(ownerReq(), 'a.three', 'z')
  const after = fs.readFileSync(file, 'utf8')
  assert.ok(after.startsWith(before))
  assert.equal(readLines(file).length, 3)
  assert.ok(after.endsWith('\n'))
})

test('concurrent records keep call order', async () => {
  const dir = auditDir()
  const audit = createAuditLog({ dir, now: clockAt('2026-03-01T00:00:00.000Z') })
  await Promise.all(Array.from({ length: 40 }, (_, i) => audit.record(null, 'order.test', String(i))))
  const targets = readLines(path.join(dir, '2026-03.jsonl')).map(l => JSON.parse(l).target)
  assert.deepEqual(targets, Array.from({ length: 40 }, (_, i) => String(i)))
})

test('flush waits for records nobody awaited', async () => {
  const dir = auditDir()
  const audit = createAuditLog({ dir, now: clockAt('2026-03-01T00:00:00.000Z') })
  for (let i = 0; i < 5; i++) audit.record(null, 'flush.test', String(i))
  await audit.flush()
  assert.equal(readLines(path.join(dir, '2026-03.jsonl')).length, 5)
  await audit.flush() // nothing pending
})

test('events roll over into a new file each month', async () => {
  const dir = auditDir()
  let now = new Date('2026-01-31T23:59:59.000Z')
  const audit = createAuditLog({ dir, now: () => now })
  await audit.record(null, 'month.jan', 'a')
  now = new Date('2026-02-01T00:00:01.000Z')
  await audit.record(null, 'month.feb', 'b')
  assert.deepEqual(fs.readdirSync(dir).sort(), ['2026-01.jsonl', '2026-02.jsonl'])
  assert.deepEqual(await audit.months(), ['2026-02', '2026-01'])
  assert.deepEqual((await audit.list({ month: '2026-01' })).events.map(e => e.action), ['month.jan'])
  assert.deepEqual((await audit.list({})).events.map(e => e.action), ['month.feb'])
})

test('list returns newest first with a before cursor', async () => {
  const dir = auditDir()
  const audit = createAuditLog({ dir, now: clockAt('2026-04-02T00:00:00.000Z') })
  for (let i = 0; i < 25; i++) await audit.record(null, 'page.item', String(i))

  const first = await audit.list({ month: '2026-04', limit: 10 })
  assert.deepEqual(first.events.map(e => e.target), ['24', '23', '22', '21', '20', '19', '18', '17', '16', '15'])
  assert.equal(first.nextBefore, 15)
  const second = await audit.list({ month: '2026-04', limit: 10, before: first.nextBefore })
  assert.deepEqual(second.events.map(e => e.target), ['14', '13', '12', '11', '10', '9', '8', '7', '6', '5'])
  const third = await audit.list({ month: '2026-04', limit: 10, before: second.nextBefore })
  assert.deepEqual(third.events.map(e => e.target), ['4', '3', '2', '1', '0'])
  assert.equal(third.nextBefore, null)
  assert.deepEqual(third.events.map(e => e.seq), [4, 3, 2, 1, 0])
})

test('an exact final page has no next cursor', async () => {
  const dir = auditDir()
  const audit = createAuditLog({ dir, now: clockAt('2026-04-02T00:00:00.000Z') })
  for (let i = 0; i < 4; i++) await audit.record(null, 'page.item', String(i))
  const page = await audit.list({ month: '2026-04', limit: 4 })
  assert.equal(page.events.length, 4)
  assert.equal(page.nextBefore, null)
})

test('list filters by action prefix', async () => {
  const dir = auditDir()
  const audit = createAuditLog({ dir, now: clockAt('2026-05-01T00:00:00.000Z') })
  await audit.record(null, 'wallet.create', 'w1')
  await audit.record(null, 'plugin.install', 'p1')
  await audit.record(null, 'wallet.delete', 'w1')
  await audit.record(null, 'walletx.other', 'nope')
  const page = await audit.list({ month: '2026-05', action: 'wallet.' })
  assert.deepEqual(page.events.map(e => e.action), ['wallet.delete', 'wallet.create'])
})

test('a missing month lists nothing; a torn or corrupt line is skipped', async () => {
  const dir = auditDir()
  const audit = createAuditLog({ dir, now: clockAt('2026-06-01T00:00:00.000Z') })
  assert.deepEqual((await audit.list({ month: '2020-01' })).events, [])
  await audit.record(null, 'ok.one', 'a')
  fs.appendFileSync(path.join(dir, '2026-06.jsonl'), 'not json\n{"ts":"2026-06-01T00:00:00')
  const page = await audit.list({ month: '2026-06' })
  assert.deepEqual(page.events.map(e => e.action), ['ok.one'])
})

test('actor labels: key holder, admin token, password session, plugin and system', async (t) => {
  assert.deepEqual(actorOf(ownerReq()), { type: 'owner-key', label: 'Owner key' })
  assert.deepEqual(actorOf(null), { type: 'system', label: 'System' })
  assert.deepEqual(actorOf({ headers: {} }), { type: 'unknown', label: 'Unknown' })

  const token = `admin-${'z9'.repeat(14)}`
  process.env.ADMIN_TOKEN = token
  t.after(() => { delete process.env.ADMIN_TOKEN })
  assert.deepEqual(actorOf({ headers: { authorization: `Bearer ${token}` } }), { type: 'admin-token', label: 'Admin token' })

  const { token: sessionToken, session } = ownerPassword.createSession('iPhone · Safari')
  assert.deepEqual(actorOf({ headers: { authorization: `Bearer ${sessionToken}` } }),
    { type: 'session', id: session.id, label: 'iPhone · Safari' })

  assert.deepEqual(actorOf({ headers: {}, auditActor: { type: 'plugin', label: 'void-plugin-demo' } }),
    { type: 'plugin', label: 'void-plugin-demo' })
  assert.deepEqual(actorOf({ headers: {}, federationAuth: { role: 'admin' } }), { type: 'federation-admin', label: 'Federation admin token' })
  assert.deepEqual(actorOf({ headers: {}, federationAuth: { role: 'local', isLocal: true } }), { type: 'local', label: 'Local caller' })
})

test('target and detail are scrubbed and kept small', async () => {
  const dir = auditDir()
  const audit = createAuditLog({ dir, now: clockAt('2026-07-01T00:00:00.000Z') })
  const secret = `audit-secret-${'m2'.repeat(12)}`
  registerSecret(secret)
  const entry = await audit.record(null, 'config.test', `t ${secret}`, {
    note: `value ${secret}`,
    key: ['sk', 'Lp4'.repeat(10)].join('-'),
    long: 'x'.repeat(5000)
  })
  assert.equal(entry.target, 't [redacted:secret]')
  assert.equal(entry.detail.note, 'value [redacted:secret]')
  assert.equal(entry.detail.key, '[redacted:api-key]')
  assert.ok(entry.detail.long.length <= 301)
  const raw = fs.readFileSync(path.join(dir, '2026-07.jsonl'), 'utf8')
  assert.ok(!raw.includes(secret))
})

test('audit files are owner-only (0600)', async () => {
  const dir = auditDir()
  const audit = createAuditLog({ dir, now: clockAt('2026-08-01T00:00:00.000Z') })
  await audit.record(null, 'mode.check', 'x')
  assert.equal(fs.statSync(path.join(dir, '2026-08.jsonl')).mode & 0o777, 0o600)
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700)
})

test('a failed write never rejects into the caller', async (t) => {
  const lines = []
  t.mock.method(console, 'log', (...args) => lines.push(args.join(' ')))
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'audit-blocked-')), 'blocked')
  fs.writeFileSync(file, 'a file where the directory should be')
  const audit = createAuditLog({ dir: file })
  assert.equal(await audit.record(null, 'will.fail', 'x'), null)
  assert.match(lines.join('\n'), /Audit write failed/)
})

// ---- GET /api/audit ----

const startRoutes = async (t, audit) => {
  const app = express()
  app.use('/api/audit', createAuditRoutes({ audit }))
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  t.after(() => new Promise(resolve => server.close(resolve)))
  return async (query, { owner = true } = {}) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/audit${query}`, {
      headers: owner ? { authorization: `Bearer ${getKey()}` } : {}
    })
    return { status: res.status, body: await res.json() }
  }
}

test('GET /api/audit needs the owner', async (t) => {
  const get = await startRoutes(t, createAuditLog({ dir: auditDir() }))
  assert.equal((await get('', { owner: false })).status, 401)
})

test('GET /api/audit pages newest first and lists months', async (t) => {
  const dir = auditDir()
  const audit = createAuditLog({ dir, now: clockAt('2026-09-09T00:00:00.000Z') })
  for (let i = 0; i < 5; i++) await audit.record(ownerReq(), i % 2 ? 'wallet.send' : 'plugin.enable', String(i))
  const get = await startRoutes(t, audit)

  const first = await get('?month=2026-09&limit=2')
  assert.equal(first.status, 200)
  assert.equal(first.body.success, true)
  assert.deepEqual(first.body.months, ['2026-09'])
  assert.deepEqual(first.body.events.map(e => e.target), ['4', '3'])
  const next = await get(`?month=2026-09&limit=2&before=${first.body.nextBefore}`)
  assert.deepEqual(next.body.events.map(e => e.target), ['2', '1'])
  const filtered = await get('?month=2026-09&action=wallet.')
  assert.deepEqual(filtered.body.events.map(e => e.target), ['3', '1'])
})

test('GET /api/audit rejects malformed parameters', async (t) => {
  const get = await startRoutes(t, createAuditLog({ dir: auditDir() }))
  for (const query of ['?month=2026-13', '?month=../etc', '?limit=0', '?limit=abc', '?before=-1', '?action=a%20b']) {
    assert.equal((await get(query)).status, 400, query)
  }
  assert.equal((await get('?limit=9999')).status, 200)
})
