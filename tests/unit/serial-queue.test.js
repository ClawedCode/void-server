// The shared one-at-a-time job queue and its throttled status reporter.
const test = require('node:test')
const assert = require('node:assert/strict')
const { createSerialQueue, createStatusReporter } = require('../../server/lib/serial-queue')

// A run whose jobs finish when the test calls release(id) (or fail with fail(id))
const gatedRun = () => {
  const gates = new Map()
  const order = []
  const run = (job) => {
    order.push(job.id)
    job.status = 'running'
    return new Promise((resolve, reject) => gates.set(job.id, { resolve, reject })).then(
      () => { job.status = 'done' },
      (err) => { job.status = 'failed'; throw err }
    )
  }
  return { run, order, release: (id) => gates.get(id).resolve(), fail: (id, err) => gates.get(id).reject(err) }
}

const tick = () => new Promise(resolve => setImmediate(resolve))

test('runs one job at a time in the order they were added', async () => {
  const g = gatedRun()
  const queue = createSerialQueue({ run: g.run, maxPending: 5 })
  for (const id of ['a', 'b', 'c']) queue.add({ id, status: 'queued' })
  queue.pump()
  assert.deepEqual(g.order, ['a'], 'the first job starts synchronously in pump()')
  assert.equal(queue.running().id, 'a')
  assert.deepEqual(queue.waiting().map(j => j.id), ['b', 'c'])
  assert.equal(queue.position(queue.jobs.get('c')), 2)
  assert.equal(queue.position(queue.jobs.get('a')), 0)

  g.release('a')
  await tick()
  assert.deepEqual(g.order, ['a', 'b'])
  g.release('b')
  await tick()
  g.release('c')
  await queue.idle()
  assert.deepEqual(g.order, ['a', 'b', 'c'])
  assert.equal(queue.running(), null)
})

test('isFull counts the running job unless countRunning is false', () => {
  const g = gatedRun()
  const counting = createSerialQueue({ run: g.run, maxPending: 2 })
  counting.add({ id: 'a' })
  counting.pump()
  assert.equal(counting.isFull(), false)
  counting.add({ id: 'b' })
  assert.equal(counting.isFull(), true)

  const waitingOnly = createSerialQueue({ run: gatedRun().run, maxPending: 2, countRunning: false })
  waitingOnly.add({ id: 'a' })
  waitingOnly.pump()
  waitingOnly.add({ id: 'b' })
  assert.equal(waitingOnly.isFull(), false)
  waitingOnly.add({ id: 'c' })
  assert.equal(waitingOnly.isFull(), true)
})

test('a rejected run goes to onError and the next job still starts', async () => {
  const g = gatedRun()
  const errors = []
  const queue = createSerialQueue({ run: g.run, maxPending: 5, onError: (job, err) => errors.push([job.id, err.message]) })
  queue.add({ id: 'a' })
  queue.add({ id: 'b' })
  queue.pump()
  g.fail('a', new Error('boom'))
  await tick()
  assert.deepEqual(errors, [['a', 'boom']])
  assert.equal(queue.running().id, 'b')
})

test('a run that throws synchronously is reported, not thrown from pump', async () => {
  const errors = []
  const queue = createSerialQueue({ run: () => { throw new Error('sync') }, maxPending: 5, onError: (job, err) => errors.push(err.message) })
  queue.add({ id: 'a' })
  queue.pump()
  await queue.idle()
  assert.deepEqual(errors, ['sync'])
})

test('keep holds only the newest settled jobs that match, using the key option', async () => {
  const queue = createSerialQueue({
    run: async (job) => { job.status = job.trackId.startsWith('bad') ? 'failed' : 'done' },
    key: (job) => job.trackId,
    maxPending: 10,
    keep: { when: (job) => job.status === 'failed', max: 2 }
  })
  for (const trackId of ['bad1', 'ok1', 'bad2', 'bad3']) queue.add({ trackId, status: 'queued' })
  queue.pump()
  await queue.idle()
  // Non-matching jobs are left for the caller to delete; only matching ones are capped
  assert.deepEqual([...queue.jobs.keys()], ['ok1', 'bad2', 'bad3'])
})

test('dequeue takes a waiting job out of line; settled() waits for the running job', async () => {
  const g = gatedRun()
  const queue = createSerialQueue({ run: g.run, maxPending: 5 })
  queue.add({ id: 'a' })
  queue.add({ id: 'b' })
  queue.pump()
  assert.equal(queue.dequeue(queue.jobs.get('b')), true)
  assert.equal(queue.dequeue(queue.jobs.get('a')), false, 'the running job is not waiting')
  let settled = false
  const waiting = queue.settled().then(() => { settled = true })
  await tick()
  assert.equal(settled, false)
  g.release('a')
  await waiting
  assert.equal(queue.running(), null)
  assert.deepEqual(g.order, ['a'], 'the dequeued job never ran')
})

test('idle resolves at once when nothing is queued', async () => {
  const queue = createSerialQueue({ run: async () => {}, maxPending: 1 })
  await queue.idle()
})

test('status changes always emit; progress alone is throttled', () => {
  let clock = 1000
  const sent = []
  const { setStatus, setProgress } = createStatusReporter({
    emit: (payload) => sent.push(payload),
    publicJob: (job) => ({ status: job.status, progress: job.progress }),
    intervalMs: 250,
    now: () => clock
  })
  const job = { status: 'queued', progress: 0 }
  setStatus(job, 'rendering')
  setProgress(job, 0.1)
  clock += 100
  setProgress(job, 0.2)
  assert.equal(sent.length, 1, 'progress within the interval is not sent')
  assert.equal(job.progress, 0.2, 'but the job still holds the latest progress')
  clock += 200
  setProgress(job, 0.3)
  setStatus(job, 'encoding', 0.9)
  assert.deepEqual(sent, [
    { status: 'rendering', progress: 0 },
    { status: 'rendering', progress: 0.3 },
    { status: 'encoding', progress: 0.9 }
  ])
})
