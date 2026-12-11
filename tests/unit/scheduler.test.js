// Core scheduler: triggers, persisted state, chained long timers, boot grace, conflict deferral,
// run locks, toggles and the shutdown drain. Every test uses a fake clock and a temp data dir.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { createScheduler, MAX_TIMER_MS } = require('../../server/services/scheduler')
const { createFakeClock } = require('./helpers/fake-clock')

const at = (y, mo, d, h = 0, mi = 0, s = 0) => new Date(y, mo - 1, d, h, mi, s).getTime()
const iso = (ms) => new Date(ms).toISOString()
const SEC = 1000
const MIN = 60 * SEC
const HOUR = 60 * MIN
const DAY = 24 * HOUR
const START = at(2026, 3, 10, 12)
const PID = 1000

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'scheduler-'))

const deferred = () => {
  let resolve
  let reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

const makeScheduler = async ({ dir = tmp(), clock = createFakeClock(START), start = true, isPidAlive = (p) => p === PID, ...options } = {}) => {
  const logs = []
  const scheduler = createScheduler({
    dir,
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    random: () => 0.5,
    bootGraceMs: 30 * SEC,
    staggerMs: 10 * SEC,
    lockRetryMs: MIN,
    drainTimeoutMs: 5 * SEC,
    pid: PID,
    isPidAlive,
    log: (line) => logs.push(line),
    ...options
  })
  clock.settle = async () => {
    await new Promise(resolve => setImmediate(resolve))
    await scheduler.idle()
  }
  if (start) await scheduler.start()
  return { scheduler, clock, logs, dir }
}

const readState = (dir) => JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8'))

test('an interval job runs every period and records its result', async () => {
  const { scheduler, clock, dir } = await makeScheduler()
  const runs = []
  scheduler.register({ id: 'tick', name: 'Tick', schedule: 'every 5m', run: (ctx) => { runs.push([clock.now(), ctx.reason]) } })

  assert.equal(scheduler.get('tick').nextRun, iso(START + 5 * MIN))
  await clock.advance(5 * MIN - 1)
  assert.equal(runs.length, 0)
  await clock.advance(1)
  assert.deepEqual(runs, [[START + 5 * MIN, 'schedule']])
  await clock.advance(10 * MIN)
  assert.equal(runs.length, 3)

  const job = scheduler.get('tick')
  assert.equal(job.lastResult, 'ok')
  assert.equal(job.lastError, null)
  assert.equal(job.lastRun, iso(START + 15 * MIN))
  assert.equal(job.lastDurationMs, 0)
  assert.equal(job.nextRun, iso(START + 20 * MIN))
  assert.equal(job.owner, 'core')
  assert.equal(job.trigger, 'every 5m')

  await scheduler.flush()
  const saved = readState(dir).jobs.tick
  assert.equal(saved.lastRun, iso(START + 15 * MIN))
  assert.equal(saved.nextRun, iso(START + 20 * MIN))
  assert.equal(saved.lastResult, 'ok')
})

test('a failing job records and logs its error, and keeps its schedule', async () => {
  const { scheduler, clock, logs } = await makeScheduler()
  scheduler.register({
    id: 'flaky',
    name: 'Flaky',
    schedule: 'every 1m',
    run: async () => { throw new Error('peer unreachable') }
  })
  await clock.advance(MIN)
  const job = scheduler.get('flaky')
  assert.equal(job.lastResult, 'error')
  assert.equal(job.lastError, 'peer unreachable')
  assert.equal(job.nextRun, iso(START + 2 * MIN))
  assert.ok(logs.some(line => line.startsWith('❌') && line.includes('flaky') && line.includes('peer unreachable')))
})

test('persisted state round-trips across a restart', async () => {
  const dir = tmp()
  const first = await makeScheduler({ dir })
  first.scheduler.register({ id: 'tick', name: 'Tick', schedule: 'every 1h', run: () => {} })
  await first.clock.advance(HOUR)
  await first.scheduler.update('tick', { schedule: 'every 2h' })
  await first.scheduler.stop()

  const clock = createFakeClock(START + HOUR + 10 * MIN)
  const second = await makeScheduler({ dir, clock })
  second.scheduler.register({ id: 'tick', name: 'Tick', schedule: 'every 1h', run: () => {} })
  const job = second.scheduler.get('tick')
  assert.equal(job.trigger, 'every 2h', 'edited schedule survives the restart')
  assert.equal(job.lastRun, iso(START + HOUR))
  assert.equal(job.lastResult, 'ok')
  assert.equal(job.nextRun, iso(START + 3 * HOUR))
})

test('delays beyond the setTimeout limit are chained, never overflowing', async () => {
  const { scheduler, clock } = await makeScheduler()
  const runs = []
  scheduler.register({ id: 'slow', name: 'Slow', schedule: 'every 40d', run: () => { runs.push(clock.now()) } })
  assert.ok(clock.delays.length > 0)
  assert.ok(clock.delays.every(ms => ms <= MAX_TIMER_MS), `delays ${clock.delays}`)
  assert.equal(MAX_TIMER_MS, 2 ** 31 - 1)

  await clock.advance(25 * DAY)
  assert.deepEqual(runs, [])
  await clock.advance(15 * DAY - 1)
  assert.deepEqual(runs, [])
  await clock.advance(1)
  assert.deepEqual(runs, [START + 40 * DAY])
  assert.ok(clock.delays.every(ms => ms <= MAX_TIMER_MS))
})

test('jobs that came due while the server was down run once after the boot grace, staggered', async () => {
  const dir = tmp()
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({
    version: 1,
    jobs: {
      a: { nextRun: iso(START - 3 * DAY), lastRun: iso(START - 4 * DAY), scheduleKey: JSON.stringify({ type: 'cron', cron: '0 2 * * *' }) },
      b: { nextRun: iso(START - HOUR), scheduleKey: JSON.stringify({ type: 'interval', everyMs: 300_000 }) }
    }
  }))
  const { scheduler, clock, logs } = await makeScheduler({ dir })
  const runs = []
  scheduler.register({ id: 'a', name: 'A', schedule: '0 2 * * *', run: () => { runs.push(['a', clock.now()]) } })
  scheduler.register({ id: 'b', name: 'B', schedule: 'every 5m', run: () => { runs.push(['b', clock.now()]) } })

  await clock.advance(30 * SEC - 1)
  assert.deepEqual(runs, [])
  await clock.advance(1)
  assert.deepEqual(runs, [['a', START + 30 * SEC]])
  await clock.advance(10 * SEC)
  assert.deepEqual(runs, [['a', START + 30 * SEC], ['b', START + 40 * SEC]])

  // then back on their normal schedules: a at 02:00 tomorrow, b five minutes after its catch-up
  assert.equal(scheduler.get('a').nextRun, iso(at(2026, 3, 11, 2)))
  assert.equal(scheduler.get('b').nextRun, iso(START + 40 * SEC + 5 * MIN))
  assert.ok(logs.some(line => line.includes('missed') && line.includes(' a ')))
})

test('a catch-up run falling in quiet hours waits for them to end', async () => {
  const dir = tmp()
  const schedule = { type: 'interval', everyMs: HOUR, quietHours: { start: '11:00', end: '13:00' } }
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ version: 1, jobs: { q: { nextRun: iso(START - DAY), scheduleKey: JSON.stringify(schedule) } } }))
  const { scheduler, clock } = await makeScheduler({ dir })
  const runs = []
  scheduler.register({ id: 'q', name: 'Q', schedule, run: () => { runs.push(clock.now()) } })
  await clock.advance(30 * SEC)
  assert.deepEqual(runs, [])
  assert.equal(scheduler.get('q').nextRun, iso(at(2026, 3, 10, 13)))
  await clock.advance(HOUR)
  assert.deepEqual(runs, [at(2026, 3, 10, 13)])
})

test('a job never overlaps itself: a run still going defers the next', async () => {
  const { scheduler, clock } = await makeScheduler()
  let active = 0
  let maxActive = 0
  let runs = 0
  const gates = []
  scheduler.register({
    id: 'long',
    name: 'Long',
    schedule: 'every 1m',
    run: () => {
      runs++
      active++
      maxActive = Math.max(maxActive, active)
      const gate = deferred()
      gates.push(gate)
      return gate.promise.finally(() => { active-- })
    }
  })
  await clock.advance(MIN)
  assert.equal(runs, 1)
  await clock.advance(5 * MIN)
  assert.equal(runs, 1, 'no second run while the first is going')
  assert.equal(scheduler.get('long').running, true)
  gates[0].resolve()
  await clock.advance(0)
  assert.equal(scheduler.get('long').running, false)
  assert.equal(scheduler.get('long').nextRun, iso(START + 7 * MIN), 'next period counts from the end of an overrun')
  await clock.advance(MIN)
  assert.equal(runs, 2)
  gates[1].resolve()
  await clock.advance(0)
  assert.equal(maxActive, 1)
})

test('conflictsWith defers a job until the conflicting job finishes', async () => {
  const { scheduler, clock, logs } = await makeScheduler()
  const order = []
  const gate = deferred()
  scheduler.register({ id: 'backup', name: 'Backup', schedule: 'every 10m', run: () => { order.push(['backup', clock.now()]); return gate.promise } })
  scheduler.register({ id: 'compact', name: 'Compact', schedule: 'every 11m', conflictsWith: ['backup'], run: () => { order.push(['compact', clock.now()]) } })

  await clock.advance(10 * MIN)
  await clock.advance(MIN)
  assert.deepEqual(order, [['backup', START + 10 * MIN]], 'compact is held back')
  assert.equal(scheduler.get('compact').deferred, 'waiting for backup')
  assert.ok(logs.some(line => line.includes('compact') && line.includes('backup') && line.startsWith('⏳')))

  await assert.rejects(scheduler.runNow('compact'), (err) => err.status === 409 && /backup/.test(err.message))

  await clock.advance(2 * MIN)
  gate.resolve()
  await clock.advance(0)
  assert.deepEqual(order, [['backup', START + 10 * MIN], ['compact', START + 13 * MIN]])
  assert.equal(scheduler.get('compact').deferred, null)
  assert.equal(scheduler.get('backup').nextRun, iso(START + 20 * MIN))
})

test('runs are announced to the owner as they start and finish (jobs:changed)', async () => {
  const notes = []
  const { scheduler, clock } = await makeScheduler({ notify: (event, payload) => notes.push([event, payload]) })
  const gate = deferred()
  scheduler.register({ id: 'job', name: 'Job', schedule: 'manual', enabled: false, run: () => gate.promise })
  const { done } = await scheduler.runNow('job')
  assert.deepEqual(notes, [['jobs:changed', { id: 'job', running: true }]])
  gate.resolve()
  await done
  await clock.settle()
  assert.deepEqual(notes, [['jobs:changed', { id: 'job', running: true }], ['jobs:changed', { id: 'job', running: false }]])
  await scheduler.stop()
})

test('runNow starts a job immediately, refuses while running and for unknown ids', async () => {
  const { scheduler, clock } = await makeScheduler()
  const gate = deferred()
  const reasons = []
  scheduler.register({ id: 'job', name: 'Job', schedule: 'manual', enabled: false, run: (ctx) => { reasons.push(ctx.reason); return gate.promise } })
  assert.equal(scheduler.get('job').nextRun, null)

  const { job, done } = await scheduler.runNow('job')
  assert.equal(job.running, true)
  assert.deepEqual(reasons, ['manual'])
  await assert.rejects(scheduler.runNow('job'), (err) => err.status === 409)
  await assert.rejects(scheduler.runNow('nope'), (err) => err.status === 404)
  gate.resolve()
  await done
  await clock.advance(0)
  assert.equal(scheduler.get('job').lastResult, 'ok')
  assert.equal(scheduler.get('job').nextRun, null, 'a disabled job stays unscheduled after a manual run')
})

test('toggling a job stops and starts it immediately; editing the schedule reschedules', async () => {
  const { scheduler, clock, dir } = await makeScheduler()
  const runs = []
  scheduler.register({ id: 'tick', name: 'Tick', schedule: 'every 10m', run: () => { runs.push(clock.now()) } })

  const off = await scheduler.update('tick', { enabled: false })
  assert.equal(off.enabled, false)
  assert.equal(off.nextRun, null)
  assert.equal(clock.pending(), 0, 'no timer left behind')
  await clock.advance(HOUR)
  assert.deepEqual(runs, [])

  const on = await scheduler.update('tick', { enabled: true })
  assert.equal(on.nextRun, iso(START + HOUR + 10 * MIN))

  const edited = await scheduler.update('tick', { schedule: '30 14 * * *' })
  assert.equal(edited.trigger, '30 14 * * *')
  assert.equal(edited.nextRun, iso(at(2026, 3, 10, 14, 30)))
  assert.equal(clock.pending(), 1)
  await clock.advance(2 * HOUR)
  assert.deepEqual(runs, [at(2026, 3, 10, 14, 30)])

  await scheduler.flush()
  assert.deepEqual(readState(dir).jobs.tick.schedule, { type: 'cron', cron: '30 14 * * *' })
  assert.equal(readState(dir).jobs.tick.enabled, true)

  await assert.rejects(scheduler.update('tick', { schedule: 'often' }), (err) => err.status === 400)
  await assert.rejects(scheduler.update('tick', { enabled: 'yes' }), (err) => err.status === 400)
  await assert.rejects(scheduler.update('tick', { other: 1 }), (err) => err.status === 400)
  await assert.rejects(scheduler.update('tick', {}), (err) => err.status === 400)
  await assert.rejects(scheduler.update('missing', { enabled: true }), (err) => err.status === 404)
})

test('a job that owns its settings forwards toggles and keeps its schedule locked', async () => {
  const { scheduler } = await makeScheduler()
  const updates = []
  scheduler.register({
    id: 'backup',
    name: 'Backup',
    schedule: '0 2 * * *',
    enabled: false,
    ownsSettings: true,
    onUpdate: (patch) => { updates.push(patch) },
    run: () => {}
  })
  assert.equal(scheduler.get('backup').scheduleEditable, false)
  await assert.rejects(scheduler.update('backup', { schedule: 'every 1h' }), (err) => err.status === 400)
  const job = await scheduler.update('backup', { enabled: true })
  assert.deepEqual(updates, [{ enabled: true }])
  assert.equal(job.enabled, true)
  assert.equal(job.nextRun, iso(at(2026, 3, 11, 2)))

  // re-registering with the owner's own flag wins over the stored toggle
  scheduler.register({ id: 'backup', name: 'Backup', schedule: '0 3 * * *', enabled: false, ownsSettings: true, run: () => {} })
  assert.equal(scheduler.get('backup').enabled, false)
  assert.equal(scheduler.get('backup').nextRun, null)
})

test('a random-window job keeps its chosen time across a restart', async () => {
  const dir = tmp()
  const first = await makeScheduler({ dir, random: () => 0.25 })
  first.scheduler.register({ id: 'w', name: 'W', schedule: 'daily 02:00-04:00', run: () => {} })
  assert.equal(first.scheduler.get('w').nextRun, iso(at(2026, 3, 11, 2, 30)))
  await first.scheduler.stop()

  const second = await makeScheduler({ dir, clock: createFakeClock(START + HOUR), random: () => 0.9 })
  const runs = []
  second.scheduler.register({ id: 'w', name: 'W', schedule: 'daily 02:00-04:00', run: () => { runs.push(second.clock.now()) } })
  assert.equal(second.scheduler.get('w').nextRun, iso(at(2026, 3, 11, 2, 30)))
  await second.clock.advance(DAY)
  assert.deepEqual(runs, [at(2026, 3, 11, 2, 30)])
  // the next window picks again (0.9 of 02:00-04:00 = 03:48)
  assert.equal(second.scheduler.get('w').nextRun, iso(at(2026, 3, 12, 3, 48)))
})

test('boot logs and records a run interrupted by a restart, then clears its lock', async () => {
  const dir = tmp()
  fs.mkdirSync(path.join(dir, 'locks'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'locks', 'backup.lock'), JSON.stringify({ id: 'backup', pid: 4242, startedAt: iso(START - 5 * MIN) }))
  const { scheduler, logs } = await makeScheduler({ dir })
  scheduler.register({ id: 'backup', name: 'Backup', schedule: 'manual', run: () => {} })
  const job = scheduler.get('backup')
  assert.equal(job.lastResult, 'interrupted')
  assert.equal(job.lastRun, iso(START - 5 * MIN))
  assert.match(job.lastError, /interrupted/i)
  assert.ok(logs.some(line => line.startsWith('⚠️') && line.includes('backup') && line.includes('4242')))
  assert.deepEqual(fs.readdirSync(path.join(dir, 'locks')), [])
})

test('a run held by another live process is not started twice, then retried', async () => {
  const dir = tmp()
  const live = new Set([PID, 5555])
  fs.mkdirSync(path.join(dir, 'locks'), { recursive: true })
  const lockFile = path.join(dir, 'locks', 'tick.lock')
  fs.writeFileSync(lockFile, JSON.stringify({ id: 'tick', pid: 5555, startedAt: iso(START) }))
  const { scheduler, clock, logs } = await makeScheduler({ dir, isPidAlive: (p) => live.has(p) })
  const runs = []
  scheduler.register({ id: 'tick', name: 'Tick', schedule: 'every 5m', run: () => { runs.push(clock.now()) } })

  await clock.advance(5 * MIN)
  assert.deepEqual(runs, [], 'the other process still holds the lock')
  assert.ok(logs.some(line => line.includes('tick') && line.includes('5555')))
  await assert.rejects(scheduler.runNow('tick'), (err) => err.status === 409)

  // the old process died mid-run: its lock is stale and taken over on the retry
  live.delete(5555)
  await clock.advance(MIN)
  assert.deepEqual(runs, [START + 6 * MIN])
  assert.ok(logs.some(line => line.includes('took over') && line.includes('5555')))
  assert.equal(fs.existsSync(lockFile), false, 'released after the run')
})

test('a lock older than the max runtime is taken over even if its pid lives', async () => {
  const dir = tmp()
  fs.mkdirSync(path.join(dir, 'locks'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'locks', 'tick.lock'), JSON.stringify({ id: 'tick', pid: 5555, startedAt: iso(START - 2 * HOUR) }))
  const { scheduler, clock } = await makeScheduler({ dir, isPidAlive: () => true })
  const runs = []
  scheduler.register({ id: 'tick', name: 'Tick', schedule: 'every 5m', maxRuntimeMs: HOUR, run: () => { runs.push(clock.now()) } })
  await clock.advance(5 * MIN)
  assert.deepEqual(runs, [START + 5 * MIN])
})

test('stop waits for running jobs, aborts their signal and starts nothing new', async () => {
  const { scheduler, clock, logs } = await makeScheduler()
  const gate = deferred()
  let signal
  let runs = 0
  scheduler.register({ id: 'work', name: 'Work', schedule: 'every 1m', run: (ctx) => { runs++; signal = ctx.signal; return gate.promise } })
  scheduler.register({ id: 'other', name: 'Other', schedule: 'every 2m', run: () => { runs++ } })
  await clock.advance(MIN)
  assert.equal(runs, 1)

  let settled = false
  const stopping = scheduler.stop().then((result) => { settled = true; return result })
  await clock.advance(SEC)
  assert.equal(signal.aborted, true)
  assert.equal(settled, false)
  gate.resolve()
  const result = await stopping
  assert.deepEqual(result, { drained: true, pending: [] })
  assert.equal(scheduler.get('work').lastResult, 'ok')

  await clock.advance(HOUR)
  assert.equal(runs, 1, 'nothing runs after stop')
  assert.equal(clock.pending(), 0)
  await assert.rejects(scheduler.runNow('other'), (err) => err.status === 503)
  assert.ok(logs.some(line => line.includes('Scheduler stopped')))
})

test('stop gives up after the drain timeout and reports what is still running', async () => {
  const { scheduler, clock } = await makeScheduler()
  scheduler.register({ id: 'stuck', name: 'Stuck', schedule: 'every 1m', run: () => new Promise(() => {}) })
  await clock.advance(MIN)
  const stopping = scheduler.stop()
  await clock.advance(5 * SEC)
  assert.deepEqual(await stopping, { drained: false, pending: ['stuck'] })
})

test('unregister and unregisterOwner remove jobs and their timers', async () => {
  const { scheduler, clock } = await makeScheduler()
  const run = () => {}
  scheduler.register({ id: 'core-job', name: 'Core', schedule: 'every 1m', run })
  scheduler.register({ id: 'void-plugin-a:one', name: 'One', owner: 'void-plugin-a', schedule: 'every 1m', run })
  scheduler.register({ id: 'void-plugin-a:two', name: 'Two', owner: 'void-plugin-a', schedule: 'every 1m', run })
  assert.equal(clock.pending(), 3)
  assert.equal(scheduler.unregisterOwner('void-plugin-a'), 2)
  assert.deepEqual(scheduler.list().map(j => j.id), ['core-job'])
  assert.equal(scheduler.unregister('core-job'), true)
  assert.equal(scheduler.unregister('core-job'), false)
  assert.equal(clock.pending(), 0)
})

test('register validates the job definition', async () => {
  const { scheduler } = await makeScheduler()
  const run = () => {}
  for (const def of [
    { id: 'bad id', name: 'x', schedule: 'every 1m', run },
    { id: '../x', name: 'x', schedule: 'every 1m', run },
    { id: 'ok', name: 'x', schedule: 'nonsense', run },
    { id: 'ok', name: 'x', schedule: 'every 1m' },
    { id: 'ok', name: 'x', schedule: 'every 1m', run, enabled: 'yes' },
    { id: 'ok', name: 'x', schedule: 'every 1m', run, maxRuntimeMs: -1 },
    { id: 'ok', name: 'x', schedule: 'every 1m', run, conflictsWith: ['no spaces'] }
  ]) {
    assert.throws(() => scheduler.register(def), (err) => err.status === 400, JSON.stringify(def))
  }
})

test('jobs registered before start are armed by start; nothing is armed until then', async () => {
  const { scheduler, clock } = await makeScheduler({ start: false })
  const runs = []
  scheduler.register({ id: 'early', name: 'Early', schedule: 'every 1m', run: () => { runs.push(clock.now()) } })
  assert.equal(clock.pending(), 0)
  assert.equal(scheduler.list().length, 1)
  await scheduler.start()
  await clock.advance(MIN)
  assert.deepEqual(runs, [START + MIN])
})

test('list is sorted core first, then by owner and name', async () => {
  const { scheduler } = await makeScheduler()
  const run = () => {}
  scheduler.register({ id: 'void-plugin-b:x', name: 'X', owner: 'void-plugin-b', schedule: 'manual', run })
  scheduler.register({ id: 'zeta', name: 'Zeta', schedule: 'manual', run })
  scheduler.register({ id: 'alpha', name: 'Alpha', schedule: 'manual', run })
  scheduler.register({ id: 'void-plugin-a:y', name: 'Y', owner: 'void-plugin-a', schedule: 'manual', run })
  assert.deepEqual(scheduler.list().map(j => j.id), ['alpha', 'zeta', 'void-plugin-a:y', 'void-plugin-b:x'])
})

test('a corrupt state file or an invalid stored edit falls back to defaults, with a warning', async () => {
  const corruptDir = tmp()
  fs.writeFileSync(path.join(corruptDir, 'state.json'), '{oops')
  const corrupt = await makeScheduler({ dir: corruptDir })
  corrupt.scheduler.register({ id: 'tick', name: 'Tick', schedule: 'every 5m', run: () => {} })
  assert.equal(corrupt.scheduler.get('tick').nextRun, iso(START + 5 * MIN))
  assert.ok(corrupt.logs.some(line => line.startsWith('⚠️') && line.includes('state')))

  const editedDir = tmp()
  fs.writeFileSync(path.join(editedDir, 'state.json'), JSON.stringify({ version: 1, jobs: { tick: { schedule: { type: 'interval', everyMs: 5 } } } }))
  const edited = await makeScheduler({ dir: editedDir })
  edited.scheduler.register({ id: 'tick', name: 'Tick', schedule: 'every 5m', run: () => {} })
  assert.equal(edited.scheduler.get('tick').trigger, 'every 5m')
  assert.ok(edited.logs.some(line => line.includes('ignoring invalid stored schedule')))
})

test('a job unregistered mid-run records its result but is not rescheduled', async () => {
  const { scheduler, clock, dir } = await makeScheduler()
  const gate = deferred()
  let signal
  scheduler.register({ id: 'gone', name: 'Gone', schedule: 'every 1m', run: (ctx) => { signal = ctx.signal; return gate.promise } })
  await clock.advance(MIN)
  scheduler.unregister('gone')
  assert.equal(signal.aborted, true)
  gate.resolve()
  await clock.advance(0)
  assert.equal(clock.pending(), 0)
  await scheduler.flush()
  assert.equal(readState(dir).jobs.gone.lastResult, 'ok')
})

test('disabling a running job clears its next run at once; the run still finishes', async () => {
  const { scheduler, clock } = await makeScheduler()
  const gate = deferred()
  scheduler.register({ id: 'busy', name: 'Busy', schedule: 'every 1m', run: () => gate.promise })
  await clock.advance(MIN)
  const job = await scheduler.update('busy', { enabled: false })
  assert.equal(job.running, true)
  assert.equal(job.nextRun, null)
  gate.resolve()
  await clock.advance(0)
  assert.equal(scheduler.get('busy').lastResult, 'ok')
  assert.equal(scheduler.get('busy').nextRun, null)
  assert.equal(clock.pending(), 0)
})
