// Scheduler + feature registry: a job tagged with a feature is suspended while the feature is off
// (no timer, no runs, Run now refused) and re-armed as soon as it is back on, without a restart.
// The owner's own job settings and history are never touched. Fake clock, temp data dir.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { createScheduler } = require('../../server/services/scheduler')
const { createFakeClock } = require('./helpers/fake-clock')

const MIN = 60 * 1000
const START = new Date(2026, 2, 10, 12).getTime()
const iso = (ms) => new Date(ms).toISOString()

// Same surface as the feature registry: isEnabled(id) and subscribe(fn) -> unsubscribe.
const fakeFeatures = (state = {}) => {
  const subscribers = new Set()
  return {
    isEnabled: (id) => state[id] !== false,
    subscribe: (fn) => { subscribers.add(fn); return () => subscribers.delete(fn) },
    set: (id, enabled) => {
      const previous = state[id] !== false
      state[id] = enabled
      if (previous !== enabled) subscribers.forEach(fn => fn({ id, enabled, previous }))
    },
    subscriberCount: () => subscribers.size
  }
}

const makeScheduler = async (features, { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sched-features-')) } = {}) => {
  const clock = createFakeClock(START)
  const scheduler = createScheduler({
    dir,
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    random: () => 0.5,
    bootGraceMs: 30 * 1000,
    staggerMs: 10 * 1000,
    pid: 1000,
    isPidAlive: (p) => p === 1000,
    log: () => {},
    features
  })
  clock.settle = async () => {
    await new Promise(resolve => setImmediate(resolve))
    await scheduler.idle()
  }
  await scheduler.start()
  return { scheduler, clock, dir }
}

test('a job whose feature is off is suspended: listed, not armed, never run', async () => {
  const features = fakeFeatures({ net: false })
  const { scheduler, clock } = await makeScheduler(features)
  let runs = 0
  scheduler.register({ id: 'peers', name: 'Peers', schedule: 'every 5m', feature: 'net', run: () => { runs++ } })
  scheduler.register({ id: 'other', name: 'Other', schedule: 'every 5m', run: () => {} })

  const job = scheduler.get('peers')
  assert.equal(job.enabled, true, "the owner's toggle is untouched")
  assert.equal(job.feature, 'net')
  assert.equal(job.suspended, 'Feature disabled: net')
  assert.equal(job.nextRun, null)
  assert.equal(scheduler.get('other').suspended, null)

  await clock.advance(30 * MIN)
  assert.equal(runs, 0)
  await assert.rejects(scheduler.runNow('peers'), { status: 409, message: /Feature disabled/ })
})

test('turning the feature back on re-arms the job live; turning it off again stops it', async () => {
  const features = fakeFeatures({ net: false })
  const { scheduler, clock } = await makeScheduler(features)
  const runs = []
  scheduler.register({ id: 'peers', name: 'Peers', schedule: 'every 5m', feature: 'net', run: () => { runs.push(clock.now()) } })
  await clock.advance(7 * MIN)

  features.set('net', true)
  assert.equal(scheduler.get('peers').suspended, null)
  assert.equal(scheduler.get('peers').nextRun, iso(START + 12 * MIN), 'a full period from the moment it came back')
  await clock.advance(5 * MIN)
  assert.deepEqual(runs, [START + 12 * MIN])

  features.set('net', false)
  assert.equal(scheduler.get('peers').nextRun, null)
  await clock.advance(30 * MIN)
  assert.equal(runs.length, 1, 'no runs while off')
})

test('a job the owner paused stays paused when its feature comes back', async () => {
  const features = fakeFeatures({ net: true })
  const { scheduler, clock } = await makeScheduler(features)
  let runs = 0
  scheduler.register({ id: 'peers', name: 'Peers', schedule: 'every 5m', feature: 'net', run: () => { runs++ } })
  await scheduler.update('peers', { enabled: false })
  features.set('net', false)
  features.set('net', true)
  assert.equal(scheduler.get('peers').enabled, false)
  assert.equal(scheduler.get('peers').nextRun, null)
  await clock.advance(30 * MIN)
  assert.equal(runs, 0)
})

test('a feature turned off while its job runs lets the run finish and arms nothing after it', async () => {
  const features = fakeFeatures({ net: true })
  const { scheduler, clock } = await makeScheduler(features)
  let release
  let runs = 0
  scheduler.register({
    id: 'peers', name: 'Peers', schedule: 'every 5m', feature: 'net',
    run: () => { runs++; return new Promise(resolve => { release = resolve }) }
  })
  await clock.advance(5 * MIN)
  assert.equal(scheduler.get('peers').running, true)
  features.set('net', false)
  release()
  await clock.advance(1)
  const job = scheduler.get('peers')
  assert.equal(job.running, false)
  assert.equal(job.lastResult, 'ok')
  assert.equal(job.nextRun, null)
  await clock.advance(30 * MIN)
  assert.equal(runs, 1)
})

test('suspension keeps the stored history and toggles', async () => {
  const features = fakeFeatures({ net: true })
  const { scheduler, clock, dir } = await makeScheduler(features)
  scheduler.register({ id: 'peers', name: 'Peers', schedule: 'every 5m', feature: 'net', run: () => {} })
  await clock.advance(5 * MIN)
  features.set('net', false)
  await scheduler.flush()
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8')).jobs.peers
  assert.equal(saved.lastResult, 'ok')
  assert.equal(saved.lastRun, iso(START + 5 * MIN))
  assert.equal(saved.enabled, undefined, 'no owner toggle was written')
})

test('without a feature registry, a feature tag changes nothing', async () => {
  const { scheduler } = await makeScheduler(undefined)
  scheduler.register({ id: 'peers', name: 'Peers', schedule: 'every 5m', feature: 'net', run: () => {} })
  assert.equal(scheduler.get('peers').suspended, null)
  assert.equal(scheduler.get('peers').nextRun, iso(START + 5 * MIN))
})

test('the feature tag is validated', async () => {
  const { scheduler } = await makeScheduler(fakeFeatures())
  assert.throws(() => scheduler.register({ id: 'x', schedule: 'every 5m', feature: 7, run: () => {} }), { status: 400 })
})
