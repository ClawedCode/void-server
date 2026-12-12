// /api/policy: owner-only rule editing (audited), a test endpoint that logs nothing, stats and recent violations.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const express = require('express')
const { errorHandler } = require('../../server/middleware/error-handler')
const { loadOrCreateKey, getKey } = require('../../server/services/owner-key-service')
const { ownerGate } = require('../../server/middleware/owner-gate')
const { createPolicyService } = require('../../server/services/policy-service')
const { createPolicyRoutes } = require('../../server/routes/policy')

loadOrCreateKey(fs.mkdtempSync(path.join(os.tmpdir(), 'policy-routes-key-')))

const startApp = async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'policy-routes-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const policy = createPolicyService({ dir })
  const audited = []
  const audit = { record: (req, action, target, detail) => { audited.push([action, target, detail]) } }
  const app = express()
  app.use(express.json())
  app.use(ownerGate)
  app.use('/api/policy', createPolicyRoutes({ policy, audit }))
  app.use(errorHandler)
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve) }))
  t.mock.method(console, 'log', () => {})
  const base = `http://127.0.0.1:${server.address().port}/api/policy`
  const call = async (method, route, { body, owner = true } = {}) => {
    const headers = { 'content-type': 'application/json', ...(owner && { authorization: `Bearer ${getKey()}` }) }
    const res = await fetch(`${base}${route}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
    return { status: res.status, body: await res.json().catch(() => null) }
  }
  return { dir, policy, call, audited }
}

const rule = (extra = {}) => ({ id: 'pw', name: 'Passwords', pattern: 'password', flags: 'i', exceptions: [], appliesTo: ['chat'], action: 'flag', enabled: true, ...extra })

test('every policy route needs the owner', async (t) => {
  const { call } = await startApp(t)
  for (const [method, route] of [['GET', '/rules'], ['PUT', '/rules'], ['POST', '/test'], ['GET', '/stats'], ['GET', '/violations']]) {
    assert.equal((await call(method, route, { owner: false, body: method === 'GET' ? undefined : {} })).status, 401, `${method} ${route}`)
  }
})

test('GET /rules starts empty and lists the surfaces and actions', async (t) => {
  const { call } = await startApp(t)
  const res = await call('GET', '/rules')
  assert.equal(res.status, 200)
  assert.deepEqual(res.body, { success: true, rules: [], surfaces: ['chat', 'plugins', 'discord'], actions: ['revise', 'block', 'flag'] })
})

test('PUT /rules saves, audits which rules changed (never patterns), and refuses bad rules', async (t) => {
  const { call, audited, dir } = await startApp(t)
  const first = await call('PUT', '/rules', { body: { rules: [rule(), rule({ id: 'b', name: 'B', pattern: 'bad' })] } })
  assert.equal(first.status, 200)
  assert.equal(first.body.rules.length, 2)
  const second = await call('PUT', '/rules', { body: { rules: [rule({ action: 'block' }), rule({ id: 'c', name: 'C', pattern: 'cee' })] } })
  assert.equal(second.status, 200)
  assert.deepEqual(audited, [
    ['policy.rules.update', null, { added: ['pw', 'b'], removed: [], changed: [], total: 2, enabled: 2 }],
    ['policy.rules.update', null, { added: ['c'], removed: ['b'], changed: ['pw'], total: 2, enabled: 2 }]
  ])
  assert.ok(!JSON.stringify(audited).includes('password'))

  const invalid = await call('PUT', '/rules', { body: { rules: [rule({ pattern: '(a+)+$' })] } })
  assert.equal(invalid.status, 400)
  assert.match(invalid.body.error, /backtrack/)
  assert.equal((await call('PUT', '/rules', { body: {} })).status, 400)
  assert.equal(audited.length, 2, 'refused saves are not audited')
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'rules.json'), 'utf8')).rules.map(r => r.id), ['pw', 'c'])
})

test('POST /test returns spans without logging; bad input is a 400', async (t) => {
  const { call, dir } = await startApp(t)
  await call('PUT', '/rules', { body: { rules: [rule({ exceptions: ['password manager'] })] } })
  const res = await call('POST', '/test', { body: { text: 'my Password, a password manager' } })
  assert.equal(res.status, 200)
  assert.deepEqual(res.body.matches, [
    { ruleId: 'pw', start: 3, end: 11, excepted: false, enabled: true, action: 'flag' },
    { ruleId: 'pw', start: 15, end: 23, excepted: true, enabled: true, action: 'flag' }
  ])
  assert.deepEqual(res.body.violations, [{ ruleId: 'pw', name: 'Passwords', action: 'flag', count: 1 }])
  assert.equal((await call('POST', '/test', { body: { text: 'password', surface: 'plugins' } })).body.matches.length, 0)
  assert.equal(fs.existsSync(path.join(dir, 'violations.jsonl')), false)
  assert.equal((await call('POST', '/test', { body: { text: 42 } })).status, 400)
  assert.equal((await call('POST', '/test', { body: { text: 'x'.repeat(20001) } })).status, 400)
  assert.equal((await call('POST', '/test', { body: { text: 'x', surface: 'email' } })).status, 400)
})

test('GET /stats and /violations report recorded violations, codes only', async (t) => {
  const { call, policy } = await startApp(t)
  await call('PUT', '/rules', { body: { rules: [rule()] } })
  await policy.enforce('password one', { surface: 'chat' })
  await policy.enforce('password two', { surface: 'chat' })
  const stats = await call('GET', '/stats')
  assert.equal(stats.status, 200)
  assert.equal(stats.body.windows.find(w => w.id === '24h').total, 2)
  const recent = await call('GET', '/violations?limit=1')
  assert.equal(recent.status, 200)
  assert.equal(recent.body.violations.length, 1)
  assert.deepEqual(Object.keys(recent.body.violations[0]).sort(), ['action', 'attempt', 'hash', 'length', 'ruleId', 'surface', 'ts'])
  assert.ok(!JSON.stringify(recent.body).includes('two'))
  assert.equal((await call('GET', '/violations?limit=0')).status, 400)
})
