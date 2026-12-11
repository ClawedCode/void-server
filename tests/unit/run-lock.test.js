// File-based run locks: one lock file per job (pid + start time); dead-pid or over-age locks are
// stale and taken over.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { createRunLocks } = require('../../server/lib/run-lock')

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'run-lock-'))
const HOUR = 3_600_000

const makeLocks = ({ dir = tmp(), pid = 1000, alive = [], clock = { t: Date.UTC(2026, 2, 10) } } = {}) => ({
  dir,
  clock,
  locks: createRunLocks({ dir, pid, now: () => clock.t, isPidAlive: (p) => p === pid || alive.includes(p) })
})

test('acquire writes pid and start time; a second acquire is refused while held', async () => {
  const { dir, locks, clock } = makeLocks()
  assert.deepEqual(await locks.acquire('backup', { maxRuntimeMs: HOUR }), { ok: true })
  const file = path.join(dir, 'backup.lock')
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { id: 'backup', pid: 1000, startedAt: new Date(clock.t).toISOString() })

  const other = createRunLocks({ dir, pid: 2000, now: () => clock.t, isPidAlive: () => true })
  const refused = await other.acquire('backup', { maxRuntimeMs: HOUR })
  assert.equal(refused.ok, false)
  assert.equal(refused.holder.pid, 1000)

  await locks.release('backup')
  assert.equal(fs.existsSync(file), false)
  assert.equal((await other.acquire('backup', { maxRuntimeMs: HOUR })).ok, true)
})

test('a lock held by a dead pid is stale and taken over', async () => {
  const { dir, clock } = makeLocks()
  const previous = createRunLocks({ dir, pid: 4242, now: () => clock.t, isPidAlive: () => true })
  await previous.acquire('peer-health', { maxRuntimeMs: HOUR })

  const { locks } = makeLocks({ dir, clock })
  const result = await locks.acquire('peer-health', { maxRuntimeMs: HOUR })
  assert.equal(result.ok, true)
  assert.equal(result.takenOver.pid, 4242)
  assert.equal(result.takenOver.reason, 'dead')
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'peer-health.lock'), 'utf8')).pid, 1000)
})

test('a lock older than the max runtime is stale even if its pid lives', async () => {
  const { dir, clock } = makeLocks()
  const previous = createRunLocks({ dir, pid: 5000, now: () => clock.t, isPidAlive: () => true })
  await previous.acquire('slow', { maxRuntimeMs: HOUR })

  const { locks } = makeLocks({ dir, clock, alive: [5000] })
  assert.equal((await locks.acquire('slow', { maxRuntimeMs: HOUR })).ok, false)
  clock.t += HOUR + 1
  const result = await locks.acquire('slow', { maxRuntimeMs: HOUR })
  assert.equal(result.ok, true)
  assert.equal(result.takenOver.reason, 'expired')
})

test('a lock carrying our own pid but not held by us is a leftover from a previous process', async () => {
  const { dir, clock } = makeLocks()
  fs.writeFileSync(path.join(dir, 'x.lock'), JSON.stringify({ id: 'x', pid: 1000, startedAt: new Date(clock.t).toISOString() }))
  const { locks } = makeLocks({ dir, clock })
  const result = await locks.acquire('x', { maxRuntimeMs: HOUR })
  assert.equal(result.ok, true)
  assert.equal(result.takenOver.reason, 'dead')
})

test('a corrupt lock file is stale', async () => {
  const { dir, locks } = makeLocks()
  fs.writeFileSync(path.join(dir, 'x.lock'), '{not json')
  assert.equal((await locks.acquire('x', { maxRuntimeMs: HOUR })).ok, true)
})

test('release leaves a lock that another process took over', async () => {
  const { dir, locks, clock } = makeLocks()
  await locks.acquire('x', { maxRuntimeMs: HOUR })
  fs.writeFileSync(path.join(dir, 'x.lock'), JSON.stringify({ id: 'x', pid: 7, startedAt: new Date(clock.t).toISOString() }))
  await locks.release('x')
  assert.equal(fs.existsSync(path.join(dir, 'x.lock')), true)
})

test('list returns every lock; namespaced ids are file-name safe', async () => {
  const { dir, locks, clock } = makeLocks()
  await locks.acquire('void-plugin-demo:tick', { maxRuntimeMs: HOUR })
  await locks.acquire('backup', { maxRuntimeMs: HOUR })
  assert.ok(fs.readdirSync(dir).every(name => !name.includes(':')))
  const listed = (await locks.list()).sort((a, b) => a.id.localeCompare(b.id))
  assert.deepEqual(listed, [
    { id: 'backup', pid: 1000, startedAt: new Date(clock.t).toISOString() },
    { id: 'void-plugin-demo:tick', pid: 1000, startedAt: new Date(clock.t).toISOString() }
  ])
  await locks.remove('backup')
  assert.deepEqual((await locks.list()).map(l => l.id), ['void-plugin-demo:tick'])
})

test('list on a missing directory is empty', async () => {
  const locks = createRunLocks({ dir: path.join(tmp(), 'nope'), pid: 1, now: Date.now, isPidAlive: () => true })
  assert.deepEqual(await locks.list(), [])
})

test('isPidAlive probes real processes', () => {
  const { isPidAlive } = require('../../server/lib/run-lock')
  assert.equal(isPidAlive(process.pid), true)
  for (const pid of [0, -1, 1.5, null, 'x', 2 ** 22 + 12345]) assert.equal(isPidAlive(pid), false, String(pid))
})
