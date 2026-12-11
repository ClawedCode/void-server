// The scheduler reports every job failure as an incident (source = job id) and resolves the job's
// incidents when it next succeeds, so individual jobs need no incident code of their own.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { createScheduler } = require('../../server/services/scheduler')
const { createIncidentStore } = require('../../server/services/incident-service')
const { createFakeClock } = require('./helpers/fake-clock')

const MIN = 60 * 1000
const START = Date.UTC(2026, 11, 10, 12)
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'sched-incidents-'))

const makeScheduler = async (incidents) => {
  const clock = createFakeClock(START)
  const logs = []
  const scheduler = createScheduler({
    dir: tmp(),
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    random: () => 0.5,
    pid: 1000,
    isPidAlive: (p) => p === 1000,
    log: (line) => logs.push(line),
    incidents
  })
  clock.settle = async () => {
    await new Promise(resolve => setImmediate(resolve))
    await scheduler.idle()
  }
  await scheduler.start()
  return { scheduler, clock, logs }
}

const recorder = () => {
  const calls = []
  return {
    calls,
    report: async (source, error) => { calls.push(['report', source, error.message]) },
    resolve: async (source) => { calls.push(['resolve', source]) }
  }
}

test('a failed run reports, a successful run resolves, with the job id as source', async () => {
  const incidents = recorder()
  const { scheduler, clock } = await makeScheduler(incidents)
  let fail = true
  scheduler.register({ id: 'peer-health', schedule: 'every 5m', run: () => { if (fail) throw new Error('peer 3 timed out') } })
  await clock.advance(5 * MIN)
  fail = false
  await clock.advance(5 * MIN)
  assert.deepEqual(incidents.calls, [
    ['report', 'peer-health', 'peer 3 timed out'],
    ['resolve', 'peer-health']
  ])
  await scheduler.stop({ timeoutMs: 10 })
})

test('a failing incident store never breaks the scheduler', async () => {
  const incidents = {
    report: async () => { throw new Error('disk full') },
    resolve: () => { throw new Error('sync throw') }
  }
  const { scheduler, clock, logs } = await makeScheduler(incidents)
  let runs = 0
  let fail = true
  scheduler.register({ id: 'tick', schedule: 'every 5m', run: () => { runs++; if (fail) throw new Error('boom') } })
  await clock.advance(5 * MIN)
  fail = false
  await clock.advance(5 * MIN)
  await clock.advance(5 * MIN)
  assert.equal(runs, 3)
  assert.equal(scheduler.get('tick').lastResult, 'ok')
  assert.ok(logs.some(l => l.includes('incident') && l.includes('disk full')))
  await scheduler.stop({ timeoutMs: 10 })
})

test('with the real store: a job failure opens one incident, repeats count, success resolves it', async () => {
  const events = []
  const store = createIncidentStore({ file: path.join(tmp(), 'incidents.json'), notify: (e) => events.push(e), log: () => {} })
  const { scheduler, clock } = await makeScheduler(store)
  let n = 0
  scheduler.register({ id: 'dht-refresh', schedule: 'every 5m', run: () => { n++; if (n <= 3) throw new Error(`bucket ${n} refresh failed`) } })
  await clock.advance(15 * MIN)
  let { open } = await store.list()
  assert.equal(open.length, 1)
  assert.equal(open[0].source, 'dht-refresh')
  assert.equal(open[0].count, 3)
  assert.deepEqual(events, ['incident:opened'])
  await clock.advance(5 * MIN);
  ({ open } = await store.list())
  assert.equal(open.length, 0)
  assert.deepEqual(events, ['incident:opened', 'incident:resolved'])
  await scheduler.stop({ timeoutMs: 10 })
})

test('without an incidents option the scheduler runs as before', async () => {
  const { scheduler, clock } = await makeScheduler(undefined)
  scheduler.register({ id: 'tick', schedule: 'every 5m', run: () => { throw new Error('boom') } })
  await clock.advance(5 * MIN)
  assert.equal(scheduler.get('tick').lastResult, 'error')
  await scheduler.stop({ timeoutMs: 10 })
})
