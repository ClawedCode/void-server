// Browser error reports: POST /api/client-errors validates, redacts, dedupes, rate limits and appends
// to data/logs/client-errors.jsonl (rotated at a size cap); GET groups them by fingerprint.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const express = require('express')
const { errorHandler } = require('../../server/middleware/error-handler')
const { loadOrCreateKey, getKey } = require('../../server/services/owner-key-service')
const { ownerGate } = require('../../server/middleware/owner-gate')
const { createClientErrorLog, pagePattern } = require('../../server/services/client-errors')
const { createClientErrorRoutes } = require('../../server/routes/client-errors')
const { tmpDir } = require('./helpers/tmp-dir')

loadOrCreateKey(fs.mkdtempSync(path.join(os.tmpdir(), 'client-errors-key-')))

const KEY = 'sk-proj-abcdefghijklmnop1234567890'
const tmp = () => tmpDir('client-errors-')

const recorder = () => {
  const calls = []
  return { calls, report: async (source, error) => { calls.push([source, error]) }, resolve: async () => {} }
}

const makeLog = (options = {}) => {
  const dir = tmp()
  let t = Date.UTC(2026, 11, 10, 12)
  const incidents = recorder()
  const log = createClientErrorLog({ dir, now: () => t, incidents, ...options })
  return { log, dir, incidents, file: path.join(dir, 'client-errors.jsonl'), advance: (ms) => { t += ms } }
}

const report = (overrides = {}) => ({
  message: 'Uncaught TypeError: Cannot read properties of undefined (reading \'map\')',
  stack: 'TypeError: Cannot read properties of undefined (reading \'map\')\n    at List (http://localhost:4401/assets/index-B9x_2kQe.js:12:5)',
  source: 'http://localhost:4401/assets/index-B9x_2kQe.js',
  line: 12,
  col: 5,
  url: '/chat/5d0c7c0e-1f0a-4b7e-9c1a-2a3b4c5d6e7f',
  userAgent: 'Mozilla/5.0 Test',
  time: '2026-12-10T12:00:00.000Z',
  ...overrides
})

const readLines = (file) => fs.readFileSync(file, 'utf8').trim().split('\n').map(l => JSON.parse(l))

test('valid reports are appended and grouped by fingerprint', async () => {
  const { log, file } = makeLog()
  const a = await log.record(report())
  const b = await log.record(report({ message: 'ReferenceError: x is not defined', stack: '' }))
  assert.equal(a.stored, true)
  assert.notEqual(a.fingerprint, b.fingerprint)
  assert.equal(readLines(file).length, 2)
  const { groups } = await log.list()
  assert.equal(groups.length, 2)
  const group = groups.find(g => g.fingerprint === a.fingerprint)
  assert.equal(group.count, 1)
  assert.equal(group.errorClass, 'TypeError')
  assert.ok(group.firstSeen && group.lastSeen)
  assert.match(group.sample.stack, /at List/)
  assert.deepEqual(group.pages, ['/chat/5d0c7c0e-1f0a-4b7e-9c1a-2a3b4c5d6e7f'])
})

test('invalid reports are rejected with 400', async () => {
  const { log } = makeLog()
  for (const bad of [null, [], 'text', {}, { message: '' }, { message: 42 }, report({ line: 'twelve' }), report({ col: -1 }),
    report({ stack: { a: 1 } }), report({ url: 5 }), report({ time: {} })]) {
    await assert.rejects(log.record(bad), { status: 400 }, JSON.stringify(bad))
  }
})

test('long fields are capped', async () => {
  const { log, file } = makeLog()
  await log.record(report({ message: 'm'.repeat(5000), stack: 's'.repeat(20000), userAgent: 'u'.repeat(1000) }))
  const [line] = readLines(file)
  assert.ok(line.message.length <= 1001)
  assert.ok(line.stack.length <= 8001)
  assert.ok(line.userAgent.length <= 301)
})

test('secrets, query strings and fragments are removed from every field', async () => {
  const { log, file } = makeLog()
  await log.record(report({
    message: `Request failed: Authorization: Bearer ${KEY} for http://localhost:4401/api/x?token=abc123#frag`,
    stack: `Error: ${KEY}\n    at f (http://localhost:4401/assets/app.js?v=secret-query:1:2)`,
    source: 'http://localhost:4401/assets/app.js?v=secret-query#x',
    url: 'http://localhost:4401/settings?apiKey=hunter22#tab',
    userAgent: `Agent ${KEY}`
  }))
  const text = fs.readFileSync(file, 'utf8')
  assert.equal(text.includes(KEY), false)
  assert.equal(text.includes('token=abc123'), false)
  assert.equal(text.includes('secret-query'), false)
  assert.equal(text.includes('hunter22'), false)
  assert.equal(text.includes('#frag'), false)
  const [line] = readLines(file)
  assert.equal(line.url, '/settings')
  assert.equal(line.source, 'http://localhost:4401/assets/app.js')
  assert.match(line.stack, /app\.js:1:2/)
  assert.match(line.message, /\[redacted/)
})

test('repeats within the dedupe window are counted, not written', async () => {
  const { log, file, advance } = makeLog({ dedupeMs: 60_000 })
  const first = await log.record(report())
  advance(1000)
  const second = await log.record(report({ line: 99, url: '/chat/other' }))
  assert.equal(second.fingerprint, first.fingerprint, 'line numbers and ids do not split a group')
  assert.equal(second.stored, false)
  assert.equal(readLines(file).length, 1)
  let [group] = (await log.list()).groups
  assert.equal(group.count, 2)

  advance(60_000)
  const third = await log.record(report())
  assert.equal(third.stored, true)
  const lines = readLines(file)
  assert.equal(lines.length, 2)
  assert.equal(lines[1].repeats, 1, 'the next written line carries the suppressed count');
  [group] = (await log.list()).groups
  assert.equal(group.count, 3)
})

test('each written report is announced to the owner once; deduped repeats are not', async () => {
  const notes = []
  const { log, advance } = makeLog({ dedupeMs: 60_000, notify: (event, payload) => notes.push([event, payload]) })
  const first = await log.record(report())
  advance(1000)
  await log.record(report())
  assert.deepEqual(notes, [['client-errors:recorded', { fingerprint: first.fingerprint }]])
  advance(60_000)
  await log.record(report())
  assert.equal(notes.length, 2)
})

test('the log rotates at its size cap and keeps one previous file', async () => {
  const { log, dir, advance } = makeLog({ maxBytes: 2000, dedupeMs: 0 })
  for (let i = 0; i < 30; i++) {
    advance(1000)
    await log.record(report({ message: `Error number ${i} in widget ${'w'.repeat(i)}`, stack: '' }))
  }
  const files = fs.readdirSync(dir).sort()
  assert.deepEqual(files, ['client-errors.1.jsonl', 'client-errors.jsonl'])
  for (const f of files) assert.ok(fs.statSync(path.join(dir, f)).size <= 2000, f)
  const mode = fs.statSync(path.join(dir, 'client-errors.jsonl')).mode & 0o777
  assert.equal(mode, 0o600)
})

test('each report feeds the incident store with source client:<page pattern>', async () => {
  const { log, incidents } = makeLog()
  await log.record(report())
  assert.equal(incidents.calls.length, 1)
  assert.equal(incidents.calls[0][0], 'client:/chat/:id')
  assert.equal(incidents.calls[0][1].name, 'TypeError')
  assert.equal(pagePattern('/wallet/9b0c33e1aa21f005/tx/42'), '/wallet/:id/tx/:id')
  assert.equal(pagePattern('/plugins/void-plugin-mud'), '/plugins/void-plugin-mud')
  assert.equal(pagePattern(''), '/')
})

test('an incident store failure does not lose the report', async () => {
  const lines = []
  const { log, file } = makeLog({ incidents: { report: async () => { throw new Error('store offline') } }, log: (l) => lines.push(l) })
  const result = await log.record(report())
  assert.equal(result.stored, true)
  assert.equal(readLines(file).length, 1)
  await new Promise(resolve => setImmediate(resolve))
  assert.ok(lines.some(l => l.includes('store offline')))
})

// ---- HTTP ----

const startApp = async (t, options = {}) => {
  const dir = tmp()
  const clientErrors = createClientErrorLog({ dir, incidents: recorder() })
  const app = express()
  app.use(express.json())
  app.use(ownerGate)
  app.use('/api/client-errors', createClientErrorRoutes({ clientErrors, ...options }))
  app.use(errorHandler)
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve) }))
  t.mock.method(console, 'log', () => {})
  const base = `http://127.0.0.1:${server.address().port}/api/client-errors`
  const call = async (method, body, { owner = true, raw } = {}) => {
    const res = await fetch(base, {
      method,
      headers: { 'content-type': 'application/json', ...(owner ? { authorization: `Bearer ${getKey()}` } : {}) },
      body: raw ?? (body === undefined ? undefined : JSON.stringify(body))
    })
    return { status: res.status, body: await res.json().catch(() => null) }
  }
  return { call, dir }
}

test('an unauthenticated POST gets 401 and writes nothing', async (t) => {
  const { call, dir } = await startApp(t)
  assert.equal((await call('POST', report(), { owner: false })).status, 401)
  assert.equal((await call('GET', undefined, { owner: false })).status, 401)
  assert.deepEqual(fs.readdirSync(dir), [])
})

test('the owner can post reports and read the groups', async (t) => {
  const { call } = await startApp(t)
  const posted = await call('POST', report())
  assert.equal(posted.status, 202)
  assert.equal(posted.body.success, true)
  assert.match(posted.body.fingerprint, /^[0-9a-f]{16}$/)
  assert.equal((await call('POST', { message: '' })).status, 400)
  const listed = await call('GET')
  assert.equal(listed.status, 200)
  assert.equal(listed.body.groups.length, 1)
})

test('bodies over 16 KB are refused with 413', async (t) => {
  const { call, dir } = await startApp(t)
  const res = await call('POST', report({ stack: 'x'.repeat(17 * 1024) }))
  assert.equal(res.status, 413)
  assert.deepEqual(fs.readdirSync(dir), [])
})

test('posts beyond the rate limit get 429', async (t) => {
  const { call } = await startApp(t, { rateLimit: { windowMs: 60_000, limit: 3 } })
  const statuses = []
  for (let i = 0; i < 5; i++) statuses.push((await call('POST', report({ message: `Error ${i}` }))).status)
  assert.deepEqual(statuses, [202, 202, 202, 429, 429])
})
