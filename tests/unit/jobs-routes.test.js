// /api/jobs: batch status, toggles/schedule edits and run-now. Owner-only, validated input.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const express = require('express')
const { errorHandler } = require('../../server/middleware/error-handler')
const { loadOrCreateKey, getKey } = require('../../server/services/owner-key-service')
const { createScheduler } = require('../../server/services/scheduler')
const { createJobsRoutes } = require('../../server/routes/jobs')

loadOrCreateKey(fs.mkdtempSync(path.join(os.tmpdir(), 'jobs-routes-')))

const startApp = async (t) => {
  const scheduler = createScheduler({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'jobs-sched-')), log: () => {} })
  await scheduler.start()
  const app = express()
  app.use(express.json())
  app.use('/api/jobs', createJobsRoutes({ scheduler }))
  app.use(errorHandler)
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  t.after(async () => {
    await scheduler.stop({ timeoutMs: 100 })
    await new Promise(resolve => { server.closeAllConnections(); server.close(resolve) })
  })
  t.mock.method(console, 'log', () => {})
  const { port } = server.address()
  const call = async (method, route, body, { owner = true } = {}) => {
    const res = await fetch(`http://127.0.0.1:${port}/api/jobs${route}`, {
      method,
      headers: {
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(owner ? { authorization: `Bearer ${getKey()}` } : {})
      },
      body: body === undefined ? undefined : JSON.stringify(body)
    })
    return { status: res.status, body: await res.json() }
  }
  return { scheduler, call }
}

test('every jobs route needs the owner', async (t) => {
  const { scheduler, call } = await startApp(t)
  let runs = 0
  scheduler.register({ id: 'tick', name: 'Tick', schedule: 'every 1h', run: () => { runs++ } })
  for (const [method, route, body] of [['GET', '/'], ['PATCH', '/tick', { enabled: false }], ['POST', '/tick/run', {}]]) {
    const res = await call(method, route, body, { owner: false })
    assert.equal(res.status, 401, `${method} ${route}`)
  }
  assert.equal(scheduler.get('tick').enabled, true)
  assert.equal(runs, 0)
})

test('GET /api/jobs returns every job status in one call', async (t) => {
  const { scheduler, call } = await startApp(t)
  scheduler.register({ id: 'tick', name: 'Tick', schedule: 'every 1h', run: () => {} })
  scheduler.register({ id: 'void-plugin-a:x', name: 'X', owner: 'void-plugin-a', schedule: 'daily 02:00-04:00', run: () => {} })
  const res = await call('GET', '/')
  assert.equal(res.status, 200)
  assert.equal(res.body.success, true)
  assert.deepEqual(res.body.jobs.map(j => [j.id, j.owner, j.trigger, j.enabled]), [
    ['tick', 'core', 'every 1h', true],
    ['void-plugin-a:x', 'void-plugin-a', 'daily 02:00-04:00', true]
  ])
  for (const key of ['name', 'schedule', 'running', 'lastRun', 'lastDurationMs', 'lastResult', 'lastError', 'nextRun', 'scheduleEditable']) {
    assert.ok(key in res.body.jobs[0], key)
  }
})

test('PATCH /api/jobs/:id toggles and reschedules', async (t) => {
  const { scheduler, call } = await startApp(t)
  scheduler.register({ id: 'tick', name: 'Tick', schedule: 'every 1h', run: () => {} })

  const off = await call('PATCH', '/tick', { enabled: false })
  assert.equal(off.status, 200)
  assert.equal(off.body.job.enabled, false)
  assert.equal(off.body.job.nextRun, null)

  const edited = await call('PATCH', '/tick', { enabled: true, schedule: { trigger: 'every 2h', days: [1, 2], quietHours: { start: '22:00', end: '06:00' } } })
  assert.equal(edited.status, 200)
  assert.equal(edited.body.job.trigger, 'every 2h')
  assert.deepEqual(edited.body.job.schedule.days, [1, 2])
  assert.ok(edited.body.job.nextRun)
  assert.equal(scheduler.get('tick').enabled, true)
})

test('PATCH rejects bad ids and bad input with 400, unknown jobs with 404', async (t) => {
  const { scheduler, call } = await startApp(t)
  scheduler.register({ id: 'tick', name: 'Tick', schedule: 'every 1h', run: () => {} })
  for (const body of [{ enabled: 'no' }, { schedule: 'whenever' }, { schedule: 'every 1s' }, { nope: 1 }, {}, [], { schedule: { trigger: 'every 1h', days: [9] } }]) {
    const res = await call('PATCH', '/tick', body)
    assert.equal(res.status, 400, JSON.stringify(body))
    assert.equal(res.body.success, false)
    assert.equal(typeof res.body.error, 'string')
  }
  for (const id of ['a%20b', 'x'.repeat(81), 'a:b:c', 'a.b', ':x']) {
    const res = await call('PATCH', `/${id}`, { enabled: false })
    assert.equal(res.status, 400, id)
  }
  const missing = await call('PATCH', '/nope', { enabled: false })
  assert.equal(missing.status, 404)
  assert.equal(scheduler.get('tick').trigger, 'every 1h')
})

test('POST /api/jobs/:id/run starts the job; 409 while it runs; 404 unknown', async (t) => {
  const { scheduler, call } = await startApp(t)
  let release
  const gate = new Promise(resolve => { release = resolve })
  let runs = 0
  scheduler.register({ id: 'slow', name: 'Slow', schedule: 'manual', run: () => { runs++; return gate } })

  const started = await call('POST', '/slow/run', {})
  assert.equal(started.status, 202)
  assert.equal(started.body.job.running, true)
  assert.equal(runs, 1)

  const again = await call('POST', '/slow/run', {})
  assert.equal(again.status, 409)
  release()
  await scheduler.idle()
  assert.equal(scheduler.get('slow').lastResult, 'ok')

  assert.equal((await call('POST', '/nope/run', {})).status, 404)
  assert.equal((await call('POST', '/bad%20id/run', {})).status, 400)
})

// Cron and window times are server-local; a browser in another zone needs to know which zone.
test('GET /api/jobs reports the server time zone the schedules run in', async (t) => {
  const { call } = await startApp(t)
  const res = await call('GET', '/')
  assert.equal(res.status, 200)
  assert.equal(res.body.timeZone, Intl.DateTimeFormat().resolvedOptions().timeZone)
})
