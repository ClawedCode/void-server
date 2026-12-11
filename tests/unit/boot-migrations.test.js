const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')
const express = require('express')
const { runBootMigrations, MIGRATE_SCRIPT } = require('../../server/lib/boot-migrations')
const { createDegradedGate } = require('../../server/middleware/degraded-gate')

const captureLog = () => {
  const lines = []
  const push = (level) => (...args) => lines.push(`${level} ${args.join(' ')}`)
  return { lines, log: { info: push('info'), warn: push('warn'), error: push('error') } }
}

test('boot runs the core migrations in a child process and blocks until it exits', () => {
  const calls = []
  const spawn = (cmd, args, opts) => { calls.push({ cmd, args, opts }); return { status: 0, signal: null } }
  const { log, lines } = captureLog()
  const env = { VOID_DATA_DIR: '/tmp/somewhere' }

  const result = runBootMigrations({ spawn, env, log })

  assert.deepEqual(result, { ok: true })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].cmd, process.execPath)
  assert.deepEqual(calls[0].args, [MIGRATE_SCRIPT, '--core'])
  assert.equal(calls[0].opts.env, env)
  assert.equal(calls[0].opts.stdio, 'inherit')
  assert.equal(calls[0].opts.shell, undefined)
  assert.equal(path.basename(MIGRATE_SCRIPT), 'migrate.js')
  assert.deepEqual(lines, [])
})

test('a failed migration run leaves the server degraded with a clear log, never a throw', () => {
  const spawn = () => ({ status: 1, signal: null })
  const { log, lines } = captureLog()

  const result = runBootMigrations({ spawn, env: {}, log })

  assert.equal(result.ok, false)
  assert.match(result.reason, /exited with code 1/)
  const out = lines.join('\n')
  assert.match(out, /error .*Data migrations did not complete/)
  assert.match(out, /DEGRADED/)
  assert.match(out, /npm run migrations/)
})

test('a child that cannot start or is killed also means degraded', () => {
  const { log } = captureLog()
  const noSpawn = runBootMigrations({ spawn: () => ({ status: null, error: new Error('spawn ENOENT') }), env: {}, log })
  assert.equal(noSpawn.ok, false)
  assert.match(noSpawn.reason, /spawn ENOENT/)

  const killed = runBootMigrations({ spawn: () => ({ status: null, signal: 'SIGKILL' }), env: {}, log })
  assert.equal(killed.ok, false)
  assert.match(killed.reason, /SIGKILL/)
})

// --- degraded gate ---------------------------------------------------------------------------------

let server = null
let base = null
test.before(async () => {
  const app = express()
  app.use(createDegradedGate('migration core:002-x failed'))
  app.all('*', (req, res) => res.json({ reached: req.path }))
  server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  base = `http://127.0.0.1:${server.address().port}`
})
test.after(() => new Promise(resolve => server.close(resolve)))

test('degraded gate answers 503 for data APIs', async () => {
  for (const [method, route] of [
    ['GET', '/api/memories'],
    ['POST', '/api/chat/abc'],
    ['GET', '/api/plugins'],
    ['GET', '/API/Prompts'],
    ['GET', '/wallet/api/wallet/groups'],
    ['GET', '/api/mud/games']
  ]) {
    const res = await fetch(`${base}${route}`, { method })
    assert.equal(res.status, 503, `${method} ${route}`)
    const body = await res.json()
    assert.equal(body.success, false)
    assert.equal(body.degraded, true)
    assert.match(body.error, /migrations/i)
  }
})

test('degraded gate leaves sign-in, logs, restart, version, health and pages reachable', async () => {
  for (const route of ['/api/owner/status', '/api/pm2/logs', '/api/version', '/api/version/update', '/health', '/', '/wallet', '/assets/x.js']) {
    const res = await fetch(`${base}${route}`)
    assert.equal(res.status, 200, route)
  }
})
