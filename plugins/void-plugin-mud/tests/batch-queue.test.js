const test = require('node:test')
const assert = require('node:assert/strict')
const lib = require('./support/core-lib')
const { createStagingStore } = require('../server/world/staging-store')
const { createBatchQueue, normalizeRequests } = require('../server/world/batch-queue')
const { seededDirs, makeWorld, corridor } = require('./support/world-fixture')

const REPORT = { passed: true, counts: { error: 0, warning: 1 }, issues: [] }

const deferred = () => {
  let resolve
  let reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

// Resolves once check() is true (the queue runs in the background); generous so a loaded machine passes
const until = async (check, label, timeoutMs = 10_000) => {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await check()) return
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  assert.fail(`timed out waiting for ${label}`)
}

const setup = async (t, { generate, maxPending } = {}) => {
  const dirs = await seededDirs(t, 'mud-batch-')
  const store = createStagingStore({ dirs, lib })
  const calls = []
  const queue = createBatchQueue({
    store,
    generate: generate || (async (entry) => { calls.push(entry.id); return makeWorld(corridor(3)) }),
    validate: async () => REPORT,
    log: { info() {}, warn() {}, error() {} },
    maxPending,
    now: () => 1000
  })
  t.after(() => queue.stop())
  return { store, queue, calls }
}

test('batch queue: requests are normalized and bad ones rejected with 400', () => {
  const [a, b] = normalizeRequests([{ theme: 'terminal' }, { theme: 'void', size: 'large', seed: 42, roomCount: 12, replaceMapId: 'map_x' }], () => 1000)
  assert.deepEqual(a, { theme: 'terminal', size: 'medium', seed: 1000, roomCount: 10, replaceMapId: null })
  assert.deepEqual(b, { theme: 'void', size: 'large', seed: 42, roomCount: 12, replaceMapId: 'map_x' })
  assert.equal(normalizeRequests([{ theme: 't' }, { theme: 't' }], () => 7)[1].seed, 8, 'default seeds count up')
  for (const bad of [[], [{}], [{ theme: '../x' }], [{ theme: 't', size: 'huge' }], [{ theme: 't', seed: 1.5 }],
    [{ theme: 't', roomCount: 2 }], [{ theme: 't', roomCount: 31 }], [{ theme: 't', extra: 1 }], 'nope',
    Array.from({ length: 11 }, () => ({ theme: 't' }))]) {
    assert.throws(() => normalizeRequests(bad, () => 1), { status: 400 }, JSON.stringify(bad))
  }
})

test('batch queue: entries run one at a time in order and land validated in staging', async (t) => {
  const gates = [deferred(), deferred()]
  let active = 0
  let maxActive = 0
  const order = []
  const generate = async (entry) => {
    order.push(entry.request.seed)
    active++
    maxActive = Math.max(maxActive, active)
    await gates[order.length - 1].promise
    active--
    return makeWorld(corridor(3))
  }
  const { store, queue } = await setup(t, { generate })
  await queue.start()
  const [first, second] = await queue.enqueue([{ theme: 'terminal', seed: 1 }, { theme: 'terminal', seed: 2 }])
  await until(async () => (await store.get(first.id)).status === 'running', 'first running')
  assert.equal((await store.get(second.id)).status, 'queued')
  assert.deepEqual(await queue.status(), { running: first.id, pending: 2, max: 20 })

  gates[0].resolve()
  await until(async () => (await store.get(second.id)).status === 'running', 'second running')
  const done = await store.get(first.id)
  assert.equal(done.status, 'ready')
  assert.deepEqual(done.summary, { rooms: 3, items: 0, encounters: 0, errors: 0, warnings: 1 })
  assert.deepEqual(await store.readReport(first.id), REPORT)
  assert.equal(Object.keys((await store.readWorld(first.id)).map.level.areas).length, 3)

  gates[1].resolve()
  await until(async () => (await store.get(second.id)).status === 'ready', 'second ready')
  assert.deepEqual(order, [1, 2])
  assert.equal(maxActive, 1)
})

test('batch queue: a failed generation is recorded and the queue moves on', async (t) => {
  let n = 0
  const generate = async () => {
    if (n++ === 0) throw Object.assign(new Error('AI provider unavailable: down'), { status: 503 })
    return makeWorld(corridor(2))
  }
  const { store, queue } = await setup(t, { generate })
  await queue.start()
  const [bad, good] = await queue.enqueue([{ theme: 'terminal' }, { theme: 'terminal' }])
  await until(async () => (await store.get(good.id)).status === 'ready', 'good ready')
  const failed = await store.get(bad.id)
  assert.equal(failed.status, 'failed')
  assert.equal(failed.error, 'AI provider unavailable: down')
})

test('batch queue: the queue is bounded', async (t) => {
  const { queue } = await setup(t, { maxPending: 3 })
  await queue.enqueue([{ theme: 'terminal' }, { theme: 'terminal' }])
  await assert.rejects(queue.enqueue([{ theme: 'terminal' }, { theme: 'terminal' }]), { status: 429 })
  assert.equal((await queue.enqueue([{ theme: 'terminal' }])).length, 1)
})

test('batch queue: after a restart, interrupted and queued entries resume in order', async (t) => {
  const { store, queue, calls } = await setup(t)
  const interrupted = await store.create({ theme: 'terminal', size: 'small', seed: 1, roomCount: 5, replaceMapId: null })
  await store.update(interrupted.id, { status: 'running', startedAt: new Date().toISOString() })
  const waiting = await store.create({ theme: 'terminal', size: 'small', seed: 2, roomCount: 5, replaceMapId: null })
  assert.equal((await queue.status()).pending, 2, 'entries on disk count before start(), though nothing runs yet')

  await queue.start()
  await until(async () => (await store.get(waiting.id)).status === 'ready', 'waiting ready')
  assert.equal((await store.get(interrupted.id)).status, 'ready')
  assert.deepEqual(calls, [interrupted.id, waiting.id])
  assert.equal((await queue.status()).pending, 0)
})

test('batch queue: stop() abandons the running generation, which resumes on the next start', async (t) => {
  const gate = deferred()
  let calls = 0
  // The abandoned run builds 2 rooms and the resumed one 3, so the saved world says which run was written
  const generate = async () => {
    calls++
    if (calls === 1) {
      await gate.promise
      return makeWorld(corridor(2))
    }
    return makeWorld(corridor(3))
  }
  const { store, queue } = await setup(t, { generate })
  const saves = []
  const saveResult = store.saveResult
  store.saveResult = async (id, world, report) => { saves.push(Object.keys(world.map.level.areas).length); return saveResult(id, world, report) }
  await queue.start()
  const [entry] = await queue.enqueue([{ theme: 'terminal' }])
  await until(async () => (await store.get(entry.id)).status === 'running', 'running')

  await queue.stop()
  gate.resolve()
  // The next start() runs the entry again only after the abandoned run has returned, so once it is ready
  // the abandoned result has had every chance to be written: no fixed wait is needed to prove it was not
  await queue.start()
  await until(async () => (await store.get(entry.id)).status === 'ready', 'ready after restart')
  assert.equal(calls, 2)
  assert.deepEqual(saves, [3], 'an abandoned result is never written')
  assert.equal(Object.keys((await store.readWorld(entry.id)).map.level.areas).length, 3)
})

// The count must be right at the instant each store write lands, not just once the queue is quiet: a
// store whose writes are followed by an immediate status() read catches any ordering gap deterministically
test('batch queue: the pending count agrees with the entries after every write (ready, failed, discarded, recovered)', async (t) => {
  const dirs = await seededDirs(t, 'mud-batch-count-')
  const inner = createStagingStore({ dirs, lib })
  let queue
  const seen = []
  const mismatches = []
  const check = async (label) => {
    const expected = (await inner.list()).filter(e => e.status === 'queued' || e.status === 'running').length
    const { pending } = await queue.status()
    // Recorded, not asserted here: the queue's own error handling would swallow a throw from a store write
    if (pending !== expected) mismatches.push(`${label}: reported ${pending}, entries say ${expected}`)
    // Last, so a check counted as seen has also recorded any mismatch
    seen.push(`${label}:${expected}`)
  }
  const store = {
    ...inner,
    update: async (id, patch) => { const r = await inner.update(id, patch); await check(`update ${patch.status || 'meta'}`); return r },
    saveResult: async (...args) => { const r = await inner.saveResult(...args); await check('ready'); return r }
  }
  let n = 0
  const generate = async () => {
    if (n++ === 0) throw new Error('boom')
    return makeWorld(corridor(2))
  }
  queue = createBatchQueue({ store, generate, validate: async () => REPORT, log: { info() {}, warn() {}, error() {} }, now: () => 1000 })
  t.after(() => queue.stop())

  const stale = await inner.create({ theme: 'terminal', size: 'small', seed: 9, roomCount: 5, replaceMapId: null })
  await inner.update(stale.id, { status: 'running' })
  const dropped = await inner.create({ theme: 'terminal', size: 'small', seed: 8, roomCount: 5, replaceMapId: null })
  await inner.discard(dropped.id)
  assert.equal((await queue.status()).pending, 1, 'a discarded queued entry no longer counts')

  // Created before start() so no entry appears between a write and the two reads that compare the count
  const added = [await inner.create({ theme: 'terminal', size: 'small', seed: 1, roomCount: 5, replaceMapId: null }),
    await inner.create({ theme: 'terminal', size: 'small', seed: 2, roomCount: 5, replaceMapId: null })]
  const ids = [stale.id, ...added.map(e => e.id)]
  await queue.start()
  const statuses = async () => Promise.all(ids.map(async id => (await inner.get(id)).status))
  // Wait for the checks of the three finishing writes, not for the statuses: a status turns ready inside
  // inner.saveResult, before the wrapper's check of that write has run and been recorded
  const finished = () => seen.filter(s => s.startsWith('ready:') || s.startsWith('update failed:')).length
  await until(async () => finished() === 3, 'all three finished and checked')
  // Which entry runs first depends on ids made in the same millisecond; exactly the first call fails
  assert.deepEqual((await statuses()).sort(), ['failed', 'ready', 'ready'])
  assert.deepEqual(mismatches, [])
  assert.equal((await queue.status()).pending, 0)
  assert.ok(seen.includes('ready:0'), 'the last ready write left nothing pending')
})
