const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')
const { readJson, writeJsonAtomic } = require('../../../server/lib/atomic-json')
const { refill, createRateStore } = require('../server/rate-store')
const { tmpDir } = require('../../../tests/unit/helpers/tmp-dir')

const T0 = Date.parse('2026-12-11T10:00:00Z')
const MIN = 60_000
const LIMITS = { channel: { capacity: 2, refillPerMinute: 1 }, global: { capacity: 3, refillPerMinute: 1 } }

const make = (file, clock) => createRateStore({ file, readJson, writeJsonAtomic, now: () => clock.t, limits: () => LIMITS })
const tmpFile = () => path.join(tmpDir('discord-rate-'), 'state.json')

test('refill adds tokens for elapsed time, capped at capacity', () => {
  assert.deepEqual(refill(null, { capacity: 5, refillPerMinute: 1 }, T0), { tokens: 5, updatedAt: T0 })
  assert.deepEqual(refill({ tokens: 1, updatedAt: T0 }, { capacity: 5, refillPerMinute: 2 }, T0 + 90_000), { tokens: 4, updatedAt: T0 + 90_000 })
  assert.deepEqual(refill({ tokens: 4, updatedAt: T0 }, { capacity: 5, refillPerMinute: 2 }, T0 + 10 * MIN), { tokens: 5, updatedAt: T0 + 10 * MIN })
  assert.deepEqual(refill({ tokens: 9, updatedAt: T0 }, { capacity: 5, refillPerMinute: 2 }, T0), { tokens: 5, updatedAt: T0 }, 'a lowered capacity applies at once')
})

test('take spends one token from the channel and the global bucket, and refuses when either is empty', async () => {
  const clock = { t: T0 }
  const store = await make(tmpFile(), clock)
  assert.equal(await store.take('c1'), true)
  assert.equal(await store.take('c1'), true)
  assert.equal(await store.take('c1'), false, 'channel bucket empty')
  assert.equal(await store.take('c2'), true)
  assert.equal(await store.take('c3'), false, 'global bucket empty')
  clock.t += MIN
  assert.equal(await store.take('c3'), true, 'one token back after a minute')
})

test('buckets and activity survive a restart (new store on the same file)', async () => {
  const file = tmpFile()
  const clock = { t: T0 }
  const first = await make(file, clock)
  await first.take('c1')
  await first.take('c1')
  await first.noteHuman('c1', 'u1')
  await first.noteBot('c1', { userId: 'u1' })
  await first.flush()

  const second = await make(file, clock)
  assert.equal(await second.take('c1'), false, 'the spent channel bucket is still empty after restart')
  assert.equal(second.activity('c1').lastHumanAt, T0)
  assert.equal(second.activity('c1').lastBotAt, T0)
  assert.equal(second.botMessagesSince('c1', T0 - MIN), 1)
  assert.equal(second.lastReplyTo('u1'), T0)
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
  assert.equal(raw.version, 1)
  assert.equal(fs.statSync(file).mode & 0o777, 0o600)
})

test('people seen are tracked with counts; bot message times older than a day are pruned', async () => {
  const clock = { t: T0 }
  const store = await make(tmpFile(), clock)
  await store.noteHuman('c1', 'u1')
  await store.noteHuman('c1', 'u1')
  await store.noteHuman('c1', 'u2')
  await store.noteBot('c1', {})
  clock.t += 25 * 60 * MIN
  await store.noteBot('c1', {})
  assert.equal(store.botMessagesSince('c1', 0), 1)
  const people = store.people()
  assert.equal(people.u1.messages, 2)
  assert.equal(people.u2.messages, 1)
  assert.equal(people.u1.firstSeenAt, T0)
})

test('snapshot shows each bucket refilled to now', async () => {
  const clock = { t: T0 }
  const store = await make(tmpFile(), clock)
  await store.take('c1')
  const snap = store.snapshot()
  assert.deepEqual(snap.global, { tokens: 2, capacity: 3, refillPerMinute: 1 })
  assert.deepEqual(snap.channels.c1, { tokens: 1, capacity: 2, refillPerMinute: 1 })
})

test('a corrupt state file starts fresh instead of failing', async () => {
  const file = tmpFile()
  fs.writeFileSync(file, '{ not json')
  const store = await make(file, { t: T0 })
  assert.equal(await store.take('c1'), true)
})
