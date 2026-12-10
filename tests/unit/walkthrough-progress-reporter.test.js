const test = require('node:test')
const assert = require('node:assert/strict')

const load = () => import('../../client/src/walkthrough/progress-reporter.js')

const scenario = {
  phases: [
    { name: 'A', steps: [{}, {}] },
    { name: 'B', steps: [{}] }
  ]
}

const setup = async (postImpl = async () => {}, extra = {}) => {
  const { createProgressReporter } = await load()
  const bodies = []
  const errors = []
  const sleeps = []
  const reporter = createProgressReporter({
    scenario,
    post: async (body) => { bodies.push(body); return postImpl(body, bodies.length) },
    onError: e => errors.push(e.message),
    sleep: async ms => { sleeps.push(ms) },
    ...extra
  })
  return { reporter, bodies, errors, sleeps }
}

test('step done posts the next position, crossing phase boundaries, none after the last step', async () => {
  const { reporter, bodies } = await setup()
  reporter.onProgress({ phase: 0, step: 0, status: 'done' })
  reporter.onProgress({ phase: 0, step: 1, status: 'done' })
  reporter.onProgress({ phase: 1, step: 0, status: 'done' })
  await reporter.finish('completed')
  assert.deepEqual(bodies, [
    { phase: 0, step: 1 },
    { phase: 1, step: 0 },
    { phase: 1, step: 1, status: 'completed' }
  ])
})

test('failed run posts terminal failed at the failing step with the step error', async () => {
  const { reporter, bodies } = await setup()
  reporter.onProgress({ phase: 0, step: 1, status: 'running' })
  reporter.onProgress({ phase: 0, step: 1, status: 'failed', error: 'Timed out waiting: event x' })
  await reporter.finish('failed')
  assert.deepEqual(bodies, [{ phase: 0, step: 1, status: 'failed', error: 'Timed out waiting: event x' }])
})

test('thrown run error becomes the failure message; stopped posts current position', async () => {
  const a = await setup()
  a.reporter.onProgress({ phase: 1, step: 0, status: 'running' })
  await a.reporter.finish('failed', new Error('boom'))
  assert.deepEqual(a.bodies, [{ phase: 1, step: 0, status: 'failed', error: 'boom' }])

  const b = await setup()
  b.reporter.onProgress({ phase: 0, step: 1, status: 'running' })
  await b.reporter.finish('stopped')
  assert.deepEqual(b.bodies, [{ phase: 0, step: 1, status: 'stopped' }])
})

test('a paused rejection is retried until it succeeds, for step and terminal posts', async () => {
  const { reporter, bodies, errors, sleeps } = await setup(async (_, n) => {
    if (n <= 2) throw new Error('Cannot record progress while paused')
  })
  reporter.onProgress({ phase: 0, step: 0, status: 'done' })
  await reporter.finish('completed')
  assert.equal(bodies.length, 4)
  assert.deepEqual(bodies[0], { phase: 0, step: 1 })
  assert.deepEqual(bodies[1], { phase: 0, step: 1 })
  assert.equal(bodies[3].status, 'completed')
  assert.deepEqual(errors, [])
  assert.equal(sleeps.length, 2)
})

test('transient failures are retried with backoff, then surfaced via onError', async () => {
  const flaky = await setup(async (_, n) => { if (n < 3) throw new Error('network down') })
  await flaky.reporter.finish('completed')
  assert.equal(flaky.bodies.length, 3)
  assert.deepEqual(flaky.sleeps, [500, 1000])
  assert.deepEqual(flaky.errors, [])

  const dead = await setup(async () => { throw new Error('Owner key required') })
  await dead.reporter.finish('failed', new Error('x'))
  assert.equal(dead.bodies.length, 4)
  assert.deepEqual(dead.errors, ['Owner key required'])
})

test('posts the server can no longer accept are dropped without an error', async () => {
  const { reporter, bodies, errors } = await setup(async () => {
    throw new Error('Cannot record progress while stopped')
  })
  await reporter.finish('stopped')
  assert.equal(bodies.length, 1)
  assert.deepEqual(errors, [])
})

test('a later post waits behind an earlier one that is still paused-retrying (order preserved)', async () => {
  const { reporter, bodies } = await setup(async (body, n) => {
    if (n === 1) throw new Error('Cannot record progress while paused')
  })
  reporter.onProgress({ phase: 0, step: 0, status: 'done' })
  reporter.onProgress({ phase: 0, step: 1, status: 'done' })
  await reporter.finish('stopped')
  assert.deepEqual(bodies.slice(0, 3), [{ phase: 0, step: 1 }, { phase: 0, step: 1 }, { phase: 1, step: 0 }])
})
