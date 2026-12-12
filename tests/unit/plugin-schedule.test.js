// ctx.services.schedule for plugins with the "schedule" capability: ids are namespaced by plugin
// name and a plugin only sees and controls its own jobs.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { createScheduler } = require('../../server/services/scheduler')
const { createPluginSchedule } = require('../../server/services/plugin-api/plugin-schedule')

const makeScheduler = async () => {
  const scheduler = createScheduler({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-schedule-')), log: () => {} })
  await scheduler.start()
  return scheduler
}

test('register namespaces the id by plugin name and records the owner', async (t) => {
  const scheduler = await makeScheduler()
  t.after(() => scheduler.stop())
  const schedule = createPluginSchedule(scheduler, 'void-plugin-demo')
  const job = schedule.register({ id: 'nightly', name: 'Nightly digest', schedule: '0 3 * * *', run: () => {} })
  assert.equal(job.id, 'void-plugin-demo:nightly')
  assert.equal(job.owner, 'void-plugin-demo')
  assert.equal(job.name, 'Nightly digest')
  assert.equal(scheduler.get('void-plugin-demo:nightly').trigger, '0 3 * * *')
})

test('a plugin lists, runs and unregisters only its own jobs', async (t) => {
  const scheduler = await makeScheduler()
  t.after(() => scheduler.stop())
  const run = () => {}
  scheduler.register({ id: 'core-job', name: 'Core', schedule: 'every 1h', run })
  const mine = createPluginSchedule(scheduler, 'void-plugin-a')
  const theirs = createPluginSchedule(scheduler, 'void-plugin-b')
  mine.register({ id: 'tick', schedule: 'every 1h', run })
  theirs.register({ id: 'tick', schedule: 'every 1h', run })

  assert.deepEqual(mine.list().map(j => j.id), ['void-plugin-a:tick'])
  assert.equal(mine.list()[0].name, 'tick', 'name defaults to the id')

  const started = await mine.runNow('tick')
  assert.equal(started.id, 'void-plugin-a:tick')
  await scheduler.idle()

  assert.equal(mine.unregister('tick'), true)
  assert.equal(mine.unregister('core-job'), false, 'cannot reach jobs outside its namespace')
  assert.deepEqual(scheduler.list().map(j => j.id), ['core-job', 'void-plugin-b:tick'])
})

test('plugin job ids must be plain safe ids; conflictsWith is namespaced too', async (t) => {
  const scheduler = await makeScheduler()
  t.after(() => scheduler.stop())
  const schedule = createPluginSchedule(scheduler, 'void-plugin-a')
  const run = () => {}
  for (const id of ['void-plugin-b:tick', '../x', '', undefined, 'a b']) {
    assert.throws(() => schedule.register({ id, schedule: 'every 1h', run }), (err) => err.status === 400, String(id))
  }
  assert.throws(() => schedule.register({ id: 'x', schedule: 'nonsense', run }), (err) => err.status === 400)
  assert.throws(() => schedule.register(), (err) => err.status === 400)

  const job = schedule.register({ id: 'compact', schedule: 'every 1h', conflictsWith: ['import'], run })
  assert.deepEqual(job.conflictsWith, ['void-plugin-a:import'])
  await assert.rejects(schedule.runNow('missing'), (err) => err.status === 404)
})

test('plugins cannot claim settings ownership or another owner', async (t) => {
  const scheduler = await makeScheduler()
  t.after(() => scheduler.stop())
  const schedule = createPluginSchedule(scheduler, 'void-plugin-a')
  const job = schedule.register({ id: 'x', schedule: 'every 1h', run: () => {}, owner: 'core', ownsSettings: true, onUpdate: () => {} })
  assert.equal(job.owner, 'void-plugin-a')
  assert.equal(job.scheduleEditable, true)
})
