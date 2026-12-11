// POST /api/version/update and GET /api/version/update/status: owner-only, one run at a time, audited,
// and the updater is started as `node scripts/update.js --detach ...` without a shell (fake spawn here).
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { EventEmitter } = require('events')
const express = require('express')
const { loadOrCreateKey, getKey } = require('../../server/services/owner-key-service')
const { createVersionRoutes } = require('../../server/routes/version')
const { createUpdateControl } = require('../../server/services/update-control')
const { lockFile, statusFile, createUpdateState } = require('../../server/lib/update-state')

loadOrCreateKey(fs.mkdtempSync(path.join(os.tmpdir(), 'version-routes-key-')))

// Fake child_process.spawn: the launcher "exits" with `code` right away; nothing runs.
const fakeSpawn = ({ code = 0, output = '' } = {}) => {
  const calls = []
  const spawn = (file, args, opts) => {
    calls.push({ file, args, opts })
    const child = new EventEmitter()
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    child.kill = () => {}
    setImmediate(() => {
      if (output) child.stdout.emit('data', Buffer.from(output))
      child.emit('close', code)
    })
    return child
  }
  return { spawn, calls }
}

const fakeAudit = () => {
  const events = []
  return { events, record: (req, action, target, detail) => { events.push({ action, target, detail }); return Promise.resolve() } }
}

const fakeVersionService = ({ docker = false } = {}) => ({
  isDocker: () => docker,
  getCurrentVersion: () => '0.18.0',
  triggerWatchtowerUpdate: async () => ({ success: true, message: 'Update triggered.' })
})

const startApp = async (t, { spawn = fakeSpawn(), docker = false, alive = () => true } = {}) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'version-routes-'))
  const audit = fakeAudit()
  const updateControl = createUpdateControl({ dataDir, spawn: spawn.spawn, isPidAlive: alive })
  const app = express()
  app.use(express.json())
  app.use('/api/version', createVersionRoutes({ versionService: fakeVersionService({ docker }), updateControl, audit }))
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve) }))
  t.mock.method(console, 'log', () => {})
  const { port } = server.address()
  const call = async (method, route, { owner = true } = {}) => {
    const res = await fetch(`http://127.0.0.1:${port}/api/version${route}`, {
      method, headers: owner ? { authorization: `Bearer ${getKey()}` } : {}
    })
    return { status: res.status, body: await res.json().catch(() => null) }
  }
  return { call, dataDir, audit, spawn }
}

test('the update routes need the owner and start nothing without it', async (t) => {
  const app = await startApp(t)
  assert.equal((await app.call('POST', '/update', { owner: false })).status, 401)
  assert.equal((await app.call('GET', '/update/status', { owner: false })).status, 401)
  assert.equal(app.spawn.calls.length, 0)
  assert.equal(app.audit.events.length, 0)
  assert.equal(fs.existsSync(lockFile(app.dataDir)), false)
})

test('POST /update starts the detached updater with an argument array, takes the lock and audits it', async (t) => {
  const app = await startApp(t)
  const res = await app.call('POST', '/update')
  assert.equal(res.status, 202)
  assert.equal(res.body.success, true)
  assert.equal(res.body.mode, 'native')
  assert.match(res.body.id, /^\d{4}-\d{2}-\d{2}T/)

  const [launch] = app.spawn.calls
  assert.equal(launch.file, process.execPath)
  assert.ok(launch.args[0].endsWith(path.join('scripts', 'update.js')))
  assert.deepEqual(launch.args.slice(1), ['--detach', '--adopt-lock', String(process.pid), '--run-id', res.body.id])
  assert.notEqual(launch.opts.shell, true)

  const lock = JSON.parse(fs.readFileSync(lockFile(app.dataDir), 'utf8'))
  assert.equal(lock.pid, process.pid)
  assert.equal(lock.handoff, true)
  const status = JSON.parse(fs.readFileSync(statusFile(app.dataDir), 'utf8'))
  assert.equal(status.id, res.body.id)
  assert.equal(status.state, 'starting')
  assert.equal(status.trigger, 'server')
  assert.deepEqual(app.audit.events, [{ action: 'system.update', target: res.body.id, detail: { mode: 'native' } }])
})

test('a second POST while an update runs is refused with 409 and starts nothing', async (t) => {
  const app = await startApp(t)
  const first = await app.call('POST', '/update')
  assert.equal(first.status, 202)
  const second = await app.call('POST', '/update')
  assert.equal(second.status, 409)
  assert.match(second.body.error, /already running/)
  assert.equal(second.body.status.id, first.body.id)
  assert.equal(app.spawn.calls.length, 1)
  assert.equal(app.audit.events.length, 1)

  // still refused after the updater adopted the lock
  const worker = createUpdateState({ dataDir: app.dataDir, pid: 424242, isPidAlive: () => true })
  assert.equal(await worker.adoptLock(process.pid), true)
  assert.equal((await app.call('POST', '/update')).status, 409)
})

test('a lock left by a dead updater is stale: a new update starts', async (t) => {
  const app = await startApp(t, { alive: (pid) => pid === process.pid })
  const dead = createUpdateState({ dataDir: app.dataDir, pid: 999999, isPidAlive: () => true })
  await dead.acquireLock()
  await dead.writeStatus({ id: 'old', state: 'running', pid: 999999, steps: [] })

  const before = await app.call('GET', '/update/status')
  assert.equal(before.body.running, false)
  assert.equal(before.body.status.state, 'failed')
  assert.equal(before.body.status.result.code, 'interrupted')

  const res = await app.call('POST', '/update')
  assert.equal(res.status, 202)
  assert.equal(JSON.parse(fs.readFileSync(lockFile(app.dataDir), 'utf8')).pid, process.pid)
})

test('a launcher that fails releases the lock and reports the failure in the status', async (t) => {
  const app = await startApp(t, { spawn: fakeSpawn({ code: 1, output: 'Error: Cannot find module' }) })
  const res = await app.call('POST', '/update')
  assert.equal(res.status, 500)
  assert.match(res.body.error, /Cannot find module/)
  assert.equal(fs.existsSync(lockFile(app.dataDir)), false)
  const status = await app.call('GET', '/update/status')
  assert.equal(status.body.status.state, 'failed')
  assert.equal(status.body.status.result.code, 'launch-failed')
  assert.equal(app.audit.events.length, 0)
})

test('GET /update/status returns the status and whether it is running', async (t) => {
  const app = await startApp(t)
  const empty = await app.call('GET', '/update/status')
  assert.equal(empty.status, 200)
  assert.deepEqual(empty.body, { success: true, status: null, running: false })

  const started = await app.call('POST', '/update')
  const running = await app.call('GET', '/update/status')
  assert.equal(running.body.running, true)
  assert.equal(running.body.status.id, started.body.id)
  assert.deepEqual(running.body.status.steps.map(s => s.id), ['preflight', 'fast-forward', 'install', 'migrate', 'build', 'restart', 'health'])
})

test('in Docker the update still goes to Watchtower and never starts the updater', async (t) => {
  const app = await startApp(t, { docker: true })
  const res = await app.call('POST', '/update')
  assert.equal(res.status, 200)
  assert.equal(res.body.success, true)
  assert.equal(app.spawn.calls.length, 0)
  assert.deepEqual(app.audit.events.map(e => e.detail), [{ mode: 'docker' }])
})
