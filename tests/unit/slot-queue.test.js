// server/lib/slot-queue.js: time-slotted queue state (pure; every call takes `now`).
const test = require('node:test')
const assert = require('node:assert/strict')
const q = require('../../server/lib/slot-queue')

const MIN = 60_000
const T0 = Date.parse('2026-12-11T10:00:00.000Z')
const at = (ms) => new Date(ms).toISOString()

const add = (queue, input, now = T0) => q.enqueue(queue, input, now).queue
const slots = (queue) => queue.items.map(i => [i.id, i.slotAt])
const status = (queue, id) => queue.items.find(i => i.id === id)

const rejects = (fn, statusCode, pattern) => assert.throws(fn, (err) => {
  assert.equal(err.status, statusCode, err.message)
  if (pattern) assert.match(err.message, pattern)
  return true
})

test('createQueue validates the slot length and retry policy and fills defaults', () => {
  const queue = q.createQueue({ slotMs: 15 * MIN })
  assert.deepEqual(queue, {
    version: 1,
    slotMs: 15 * MIN,
    retry: { baseMs: MIN, factor: 2, capMs: 60 * MIN, maxAttempts: 5 },
    items: []
  })
  assert.deepEqual(q.createQueue({ slotMs: MIN, retry: { baseMs: 1000, factor: 3, capMs: 9000, maxAttempts: 2 } }).retry,
    { baseMs: 1000, factor: 3, capMs: 9000, maxAttempts: 2 })
  for (const bad of [undefined, {}, { slotMs: 0 }, { slotMs: 999 }, { slotMs: 1.5 * 1000 + 0.5 }, { slotMs: '60000' }, { slotMs: 8 * 24 * 60 * MIN }]) {
    rejects(() => q.createQueue(bad), 400)
  }
  for (const retry of [{ baseMs: 0 }, { factor: 0.5 }, { factor: 11 }, { capMs: 10, baseMs: 1000 }, { maxAttempts: 0 }, { maxAttempts: 101 }, { maxAttempts: 1.5 }, { extra: 1 }, 'x']) {
    rejects(() => q.createQueue({ slotMs: MIN, retry }), 400)
  }
})

test('untimed items fill consecutive slots from the next slot boundary', () => {
  let queue = q.createQueue({ slotMs: 15 * MIN })
  const now = T0 + 7 * MIN // 10:07: the next boundary is 10:15
  queue = add(queue, { id: 'a' }, now)
  queue = add(queue, { id: 'b' }, now)
  queue = add(queue, { id: 'c' }, now)
  assert.deepEqual(slots(queue), [
    ['a', at(T0 + 15 * MIN)],
    ['b', at(T0 + 30 * MIN)],
    ['c', at(T0 + 45 * MIN)]
  ])
  const item = status(queue, 'a')
  assert.deepEqual(item, {
    id: 'a', payload: null, scheduledFor: null, slotAt: at(T0 + 15 * MIN), status: 'queued',
    attempts: 0, nextAttemptAt: null, lastError: null, finishedAt: null
  })
})

test('a new untimed item goes after the last occupied slot, never in the past', () => {
  let queue = q.createQueue({ slotMs: 15 * MIN })
  queue = add(queue, { id: 'a' }, T0)
  queue = add(queue, { id: 'b' }, T0)
  assert.deepEqual(slots(queue), [['a', at(T0)], ['b', at(T0 + 15 * MIN)]])
  // Hours later the old slots are in the past: the next item goes to the next boundary from now
  queue = add(queue, { id: 'c' }, T0 + 3 * 60 * MIN + 1)
  assert.equal(status(queue, 'c').slotAt, at(T0 + 3 * 60 * MIN + 15 * MIN))
  // A removed item leaves its slot free, but new items still go after the last occupied one
  queue = q.remove(queue, 'a')
  queue = add(queue, { id: 'd' }, T0 + 3 * 60 * MIN + 1)
  assert.equal(status(queue, 'd').slotAt, at(T0 + 3 * 60 * MIN + 30 * MIN))
})

test('timed items keep their time, and untimed items skip the slots they occupy', () => {
  let queue = q.createQueue({ slotMs: 15 * MIN })
  queue = add(queue, { id: 'fixed', scheduledFor: at(T0 + 20 * MIN), payload: { file: 'x.mp4' } })
  queue = add(queue, { id: 'a' })
  queue = add(queue, { id: 'b' })
  queue = add(queue, { id: 'c' })
  // fixed occupies 10:20-10:35: a takes 10:00, b would overlap at 10:15 and moves to 10:35
  assert.deepEqual(slots(queue), [
    ['a', at(T0)],
    ['fixed', at(T0 + 20 * MIN)],
    ['b', at(T0 + 35 * MIN)],
    ['c', at(T0 + 50 * MIN)]
  ])
  assert.equal(status(queue, 'fixed').scheduledFor, at(T0 + 20 * MIN))
  assert.deepEqual(status(queue, 'fixed').payload, { file: 'x.mp4' })
  // A time in the past is kept: the item is due at once
  queue = add(queue, { id: 'late', scheduledFor: T0 - 60 * MIN })
  assert.equal(status(queue, 'late').slotAt, at(T0 - 60 * MIN))
  assert.deepEqual(q.due(queue, T0).map(i => i.id), ['late', 'a'])
})

test('enqueue rejects duplicate ids and bad input', () => {
  let queue = q.createQueue({ slotMs: MIN })
  queue = add(queue, { id: 'a' })
  rejects(() => q.enqueue(queue, { id: 'a' }, T0), 409, /already/)
  for (const input of [null, 'a', {}, { id: '' }, { id: '../x' }, { id: 'a b' }, { id: 'x'.repeat(81) }, { id: 'ok', scheduledFor: 'tomorrow' },
    { id: 'ok', scheduledFor: {} }, { id: 'ok', scheduledFor: 1e17 }, { id: 'ok', payload: 'x'.repeat(q.MAX_PAYLOAD_BYTES) }, { id: 'ok', extra: true }]) {
    rejects(() => q.enqueue(queue, input, T0), 400)
  }
  rejects(() => q.enqueue(queue, { id: 'ok' }, NaN), 400)
  // The payload is copied: later changes by the caller do not reach the queue
  const payload = { n: 1 }
  const next = q.enqueue(queue, { id: 'p', payload }, T0)
  payload.n = 2
  assert.deepEqual(status(next.queue, 'p').payload, { n: 1 })
  assert.equal(next.item.id, 'p')
})

test('a queue holds at most MAX_ITEMS items', () => {
  const empty = q.createQueue({ slotMs: 1000 })
  const queue = { ...empty, items: Array.from({ length: q.MAX_ITEMS }, (_, i) => q.enqueue(empty, { id: `i${i}` }, T0).item) }
  rejects(() => q.enqueue(queue, { id: 'one-more' }, T0), 409, /full/)
})

test('operations never change the queue they are given', () => {
  const queue = add(add(q.createQueue({ slotMs: MIN }), { id: 'a' }), { id: 'b' })
  const snapshot = JSON.stringify(queue)
  q.enqueue(queue, { id: 'c' }, T0)
  q.reorder(queue, ['b', 'a'], T0)
  q.start(queue, 'a', T0)
  q.remove(queue, 'a')
  assert.equal(JSON.stringify(queue), snapshot)
})

test('reorder lays untimed queued items out again in the new order', () => {
  let queue = q.createQueue({ slotMs: 15 * MIN })
  queue = add(queue, { id: 'fixed', scheduledFor: at(T0 + 15 * MIN) })
  for (const id of ['a', 'b', 'c']) queue = add(queue, { id })
  assert.deepEqual(slots(queue), [['a', at(T0)], ['fixed', at(T0 + 15 * MIN)], ['b', at(T0 + 30 * MIN)], ['c', at(T0 + 45 * MIN)]])

  const reordered = q.reorder(queue, ['c', 'a', 'b'], T0)
  assert.deepEqual(slots(reordered), [['c', at(T0)], ['fixed', at(T0 + 15 * MIN)], ['a', at(T0 + 30 * MIN)], ['b', at(T0 + 45 * MIN)]])

  // Later on, the first slot is in the past: the layout starts at the next boundary
  const later = q.reorder(queue, ['b', 'a', 'c'], T0 + 16 * MIN)
  assert.deepEqual(slots(later), [['fixed', at(T0 + 15 * MIN)], ['b', at(T0 + 30 * MIN)], ['a', at(T0 + 45 * MIN)], ['c', at(T0 + 60 * MIN)]])
})

test('reorder needs exactly the untimed queued ids, each once', () => {
  let queue = q.createQueue({ slotMs: MIN })
  queue = add(queue, { id: 'fixed', scheduledFor: T0 + 10 * MIN })
  for (const id of ['a', 'b', 'c']) queue = add(queue, { id })
  queue = q.start(queue, 'c', T0)
  assert.deepEqual(q.reorderableIds(queue), ['a', 'b'])
  for (const ids of [null, 'a,b', ['a'], ['a', 'a'], ['a', 'b', 'fixed'], ['a', 'b', 'c'], ['a', 'zzz'], [1, 2]]) {
    rejects(() => q.reorder(queue, ids, T0), 400)
  }
  const next = q.reorder(queue, ['b', 'a'], T0)
  assert.ok(status(next, 'b').slotAt < status(next, 'a').slotAt)
  assert.equal(status(next, 'c').slotAt, status(queue, 'c').slotAt)
})

test('due returns queued items whose slot and retry time have come, in slot order', () => {
  let queue = q.createQueue({ slotMs: 10 * MIN })
  for (const id of ['a', 'b', 'c']) queue = add(queue, { id })
  assert.deepEqual(q.due(queue, T0 - 1).map(i => i.id), [])
  assert.deepEqual(q.due(queue, T0).map(i => i.id), ['a'])
  assert.deepEqual(q.due(queue, T0 + 25 * MIN).map(i => i.id), ['a', 'b', 'c'])
  queue = q.start(queue, 'a', T0)
  assert.deepEqual(q.due(queue, T0 + 25 * MIN).map(i => i.id), ['b', 'c'])
  // A failed attempt waits for its retry time even though its slot has passed
  queue = q.fail(queue, 'a', new Error('boom'), T0 + MIN)
  assert.deepEqual(q.due(queue, T0 + 2 * MIN - 1).map(i => i.id), [])
  assert.deepEqual(q.due(queue, T0 + 2 * MIN).map(i => i.id), ['a'])
  rejects(() => q.due(queue, 'now'), 400)
})

test('start, complete and the item lifecycle', () => {
  let queue = add(q.createQueue({ slotMs: MIN }), { id: 'a' })
  rejects(() => q.complete(queue, 'a', T0), 409, /not running/)
  rejects(() => q.fail(queue, 'a', 'x', T0), 409, /not running/)
  queue = q.start(queue, 'a', T0)
  assert.equal(status(queue, 'a').status, 'running')
  assert.equal(status(queue, 'a').attempts, 1)
  rejects(() => q.start(queue, 'a', T0), 409, /not queued/)
  queue = q.complete(queue, 'a', T0 + 5000)
  assert.deepEqual({ ...status(queue, 'a') }, {
    id: 'a', payload: null, scheduledFor: null, slotAt: at(T0), status: 'done',
    attempts: 1, nextAttemptAt: null, lastError: null, finishedAt: at(T0 + 5000)
  })
  rejects(() => q.start(queue, 'nope', T0), 404)
  rejects(() => q.remove(queue, 'nope'), 404)
  assert.deepEqual(q.remove(queue, 'a').items, [])
})

test('fail schedules exponential retries up to the cap, then marks the item failed', () => {
  const retry = { baseMs: 1000, factor: 3, capMs: 20_000, maxAttempts: 4 }
  assert.deepEqual([1, 2, 3, 4, 5].map(n => q.retryDelayMs(retry, n)), [1000, 3000, 9000, 20_000, 20_000])

  let queue = add(q.createQueue({ slotMs: MIN, retry }), { id: 'a' })
  let now = T0
  const delays = []
  for (let attempt = 1; attempt <= 3; attempt++) {
    queue = q.start(queue, 'a', now)
    queue = q.fail(queue, 'a', new Error(`fail ${attempt}`), now)
    const item = status(queue, 'a')
    assert.equal(item.status, 'queued')
    assert.equal(item.attempts, attempt)
    assert.equal(item.lastError, `fail ${attempt}`)
    delays.push(Date.parse(item.nextAttemptAt) - now)
    now = Date.parse(item.nextAttemptAt)
  }
  assert.deepEqual(delays, [1000, 3000, 9000])
  queue = q.start(queue, 'a', now)
  queue = q.fail(queue, 'a', 'out of disk', now)
  assert.deepEqual({ ...status(queue, 'a') }, {
    id: 'a', payload: null, scheduledFor: null, slotAt: at(T0), status: 'failed',
    attempts: 4, nextAttemptAt: null, lastError: 'out of disk', finishedAt: at(now)
  })
  assert.deepEqual(q.due(queue, now + 60 * MIN), [])
  // Long error text is clipped
  let other = q.start(add(q.createQueue({ slotMs: MIN }), { id: 'b' }), 'b', T0)
  other = q.fail(other, 'b', 'e'.repeat(5000), T0)
  assert.equal(status(other, 'b').lastError.length, q.MAX_ERROR_LENGTH)
})

test('retry puts a failed or stuck item back with a fresh slot', () => {
  let queue = q.createQueue({ slotMs: 15 * MIN, retry: { maxAttempts: 1 } })
  queue = add(queue, { id: 'a' })
  queue = add(queue, { id: 'fixed', scheduledFor: at(T0 + 2 * MIN) })
  queue = q.fail(q.start(queue, 'a', T0), 'a', 'bad', T0)
  assert.equal(status(queue, 'a').status, 'failed')
  rejects(() => q.retry(queue, 'fixed', T0), 409, /not failed/)

  const later = T0 + 60 * MIN + 1
  queue = q.retry(queue, 'a', later)
  assert.deepEqual({ ...status(queue, 'a') }, {
    id: 'a', payload: null, scheduledFor: null, slotAt: at(T0 + 75 * MIN), status: 'queued',
    attempts: 0, nextAttemptAt: null, lastError: null, finishedAt: null
  })
  // A timed item keeps its time when retried; a running one can be put back too
  queue = q.retry(q.start(queue, 'fixed', T0), 'fixed', later)
  assert.equal(status(queue, 'fixed').slotAt, at(T0 + 2 * MIN))
  assert.equal(status(queue, 'fixed').status, 'queued')
})

test('completed items beyond the history limit are dropped, oldest first', () => {
  let queue = q.createQueue({ slotMs: 1000 })
  const total = q.MAX_DONE + 3
  for (let i = 0; i < total; i++) {
    queue = add(queue, { id: `j${i}` })
    queue = q.complete(q.start(queue, `j${i}`, T0), `j${i}`, T0 + i)
  }
  assert.equal(queue.items.length, q.MAX_DONE)
  assert.equal(queue.items[0].id, 'j3')
})

test('loadQueue checks a stored queue and keeps its items', () => {
  const queue = add(add(q.createQueue({ slotMs: MIN }), { id: 'a', payload: [1] }), { id: 'b' })
  assert.deepEqual(q.loadQueue(JSON.parse(JSON.stringify(queue))), queue)
  rejects(() => q.loadQueue({ version: 2, slotMs: MIN, items: [] }), 400)
  rejects(() => q.loadQueue({ version: 1, slotMs: MIN, items: 'x' }), 400)
  rejects(() => q.loadQueue({ version: 1, slotMs: MIN, items: [{ id: '../x' }] }), 400)
  rejects(() => q.loadQueue(null), 400)
})

test('counts summarises item statuses', () => {
  let queue = q.createQueue({ slotMs: MIN })
  for (const id of ['a', 'b', 'c']) queue = add(queue, { id })
  queue = q.complete(q.start(queue, 'a', T0), 'a', T0)
  queue = q.start(queue, 'b', T0)
  assert.deepEqual(q.counts(queue), { queued: 1, running: 1, done: 1, failed: 0 })
})
