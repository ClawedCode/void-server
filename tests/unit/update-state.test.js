// Self-update shared state: status file, run lock with stale detection, lock hand-off from the server.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const {
  createUpdateState, initialStatus, statusFile, lockFile, logFile, previousLogFile, STEPS, isActive
} = require('../../server/lib/update-state')

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'update-state-'))
const T0 = Date.UTC(2026, 11, 10, 9, 0, 0)

const stateFor = (dataDir, { pid = 1000, alive = [], clock = { t: T0 } } = {}) => createUpdateState({
  dataDir, pid, now: () => clock.t, isPidAlive: (p) => p === pid || alive.includes(p)
})

test('initialStatus lists every step as pending', () => {
  const status = initialStatus({ id: 'run-1', trigger: 'server', now: () => T0 })
  assert.equal(status.state, 'starting')
  assert.deepEqual(status.steps.map(s => s.id), ['preflight', 'fast-forward', 'install', 'migrate', 'build', 'restart', 'health'])
  assert.ok(status.steps.every(s => s.state === 'pending'))
  assert.equal(status.steps.length, STEPS.length)
  assert.equal(status.startedAt, new Date(T0).toISOString())
})

test('writeStatus writes the file atomically and readStatus returns it while the holder lives', async () => {
  const dataDir = tmp()
  const state = stateFor(dataDir)
  assert.equal(await state.readStatus(), null)
  assert.equal((await state.acquireLock()).ok, true)
  await state.writeStatus({ ...initialStatus({ id: 'a', now: () => T0 }), state: 'running', pid: 1000 })
  const onDisk = JSON.parse(fs.readFileSync(statusFile(dataDir), 'utf8'))
  assert.equal(onDisk.state, 'running')
  assert.equal(onDisk.updatedAt, new Date(T0).toISOString())
  assert.deepEqual(fs.readdirSync(path.dirname(statusFile(dataDir))).filter(f => f.endsWith('.tmp')), [])
  assert.equal((await state.readStatus()).state, 'running')
})

test('a second acquire is refused while a live process holds the lock', async () => {
  const dataDir = tmp()
  const first = stateFor(dataDir, { pid: 1000 })
  assert.equal((await first.acquireLock()).ok, true)
  const second = stateFor(dataDir, { pid: 2000, alive: [1000] })
  const refused = await second.acquireLock()
  assert.equal(refused.ok, false)
  assert.equal(refused.holder.pid, 1000)
  await first.releaseLock()
  assert.equal(fs.existsSync(lockFile(dataDir)), false)
  assert.equal((await second.acquireLock()).ok, true)
})

test('a lock left by a dead process is stale and taken over', async () => {
  const dataDir = tmp()
  await stateFor(dataDir, { pid: 4242 }).acquireLock()
  const result = await stateFor(dataDir, { pid: 1000 }).acquireLock()
  assert.equal(result.ok, true)
  assert.equal(result.takenOver.pid, 4242)
  assert.equal(result.takenOver.reason, 'dead')
})

test('a lock older than the max runtime is stale even if its pid lives', async () => {
  const dataDir = tmp()
  const clock = { t: T0 }
  await stateFor(dataDir, { pid: 5000, clock }).acquireLock()
  const other = stateFor(dataDir, { pid: 1000, alive: [5000], clock })
  assert.equal((await other.acquireLock()).ok, false)
  clock.t += 61 * 60 * 1000
  const result = await other.acquireLock()
  assert.equal(result.ok, true)
  assert.equal(result.takenOver.reason, 'expired')
})

test('a running status whose updater died reads as failed/interrupted', async () => {
  const dataDir = tmp()
  const worker = stateFor(dataDir, { pid: 7777 })
  await worker.acquireLock()
  await worker.writeStatus({ ...initialStatus({ id: 'b', now: () => T0 }), state: 'running', pid: 7777, currentStep: 'install' })

  const serverWhileAlive = stateFor(dataDir, { pid: 1000, alive: [7777] })
  assert.equal((await serverWhileAlive.readStatus()).state, 'running')

  const serverAfterDeath = stateFor(dataDir, { pid: 1000 })
  const status = await serverAfterDeath.readStatus()
  assert.equal(status.state, 'failed')
  assert.equal(status.result.code, 'interrupted')
  assert.match(status.result.message, /pid 7777/)
  assert.equal(status.currentStep, 'install')
  assert.equal(isActive(status), false)
})

test('a finished status is returned as written, lock or no lock', async () => {
  const dataDir = tmp()
  const state = stateFor(dataDir)
  await state.writeStatus({ ...initialStatus({ id: 'c', now: () => T0 }), state: 'succeeded', result: { outcome: 'updated' } })
  assert.equal((await state.readStatus()).state, 'succeeded')
})

test('the updater adopts the lock only from the pid that took it', async () => {
  const dataDir = tmp()
  const clock = { t: T0 }
  const server = stateFor(dataDir, { pid: 1000, clock })
  await server.acquireLock({ handoff: true })
  assert.equal(JSON.parse(fs.readFileSync(lockFile(dataDir), 'utf8')).handoff, true)
  clock.t += 5000

  const stranger = stateFor(dataDir, { pid: 3000, clock })
  assert.equal(await stranger.adoptLock(999), false)

  const worker = stateFor(dataDir, { pid: 2000, clock })
  assert.equal(await worker.adoptLock(1000), true)
  const lock = JSON.parse(fs.readFileSync(lockFile(dataDir), 'utf8'))
  assert.equal(lock.pid, 2000)
  assert.equal(lock.startedAt, new Date(T0).toISOString())
  assert.equal(lock.handoff, undefined)
  // a second adoption of the same hand-off is impossible
  assert.equal(await stateFor(dataDir, { pid: 2001, clock }).adoptLock(1000), false)

  // The server no longer holds it: its release leaves the worker's lock alone
  await server.releaseLock()
  assert.equal(fs.existsSync(lockFile(dataDir)), true)
  await worker.releaseLock()
  assert.equal(fs.existsSync(lockFile(dataDir)), false)
})

test('adoptLock fails when there is no lock or the lock is no hand-off', async () => {
  assert.equal(await stateFor(tmp(), { pid: 2000 }).adoptLock(1000), false)
  const dataDir = tmp()
  await stateFor(dataDir, { pid: 1000 }).acquireLock()
  assert.equal(await stateFor(dataDir, { pid: 2000, alive: [1000] }).adoptLock(1000), false)
})

test('our own pid is not stale: a second start from the same server is refused', async () => {
  const dataDir = tmp()
  const server = stateFor(dataDir, { pid: 1000 })
  assert.equal((await server.acquireLock({ handoff: true })).ok, true)
  const again = await server.acquireLock({ handoff: true })
  assert.equal(again.ok, false)
  assert.equal(again.holder.pid, 1000)
})

test('a hand-off nobody adopted within two minutes is stale', async () => {
  const dataDir = tmp()
  const clock = { t: T0 }
  const server = stateFor(dataDir, { pid: 1000, clock })
  await server.acquireLock({ handoff: true })
  clock.t += 60 * 1000
  assert.equal((await server.acquireLock({ handoff: true })).ok, false)
  clock.t += 61 * 1000
  const retry = await server.acquireLock({ handoff: true })
  assert.equal(retry.ok, true)
  assert.equal(retry.takenOver.reason, 'not-adopted')
})

test('a corrupt lock file is stale', async () => {
  const dataDir = tmp()
  fs.mkdirSync(path.dirname(lockFile(dataDir)), { recursive: true })
  fs.writeFileSync(lockFile(dataDir), '{"pid":')
  const result = await stateFor(dataDir).acquireLock()
  assert.equal(result.ok, true)
  assert.equal(result.takenOver.reason, 'corrupt')
})

test('rotateLog keeps the previous run as update.prev.log', async () => {
  const dataDir = tmp()
  const state = stateFor(dataDir)
  await state.rotateLog()
  fs.writeFileSync(logFile(dataDir), 'run one\n')
  await state.rotateLog()
  assert.equal(fs.existsSync(logFile(dataDir)), false)
  assert.equal(fs.readFileSync(previousLogFile(dataDir), 'utf8'), 'run one\n')
})
