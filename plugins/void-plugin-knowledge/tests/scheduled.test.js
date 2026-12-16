// Scheduled refresh (server/scheduled.js) against the real ledger in a temp dir, with a fake ingest and clock: off
// until set, only whole-day intervals with jitter, due sources one at a time and oldest first, at most PER_RUN a run,
// archived and switched-off sources left alone, failures backed off and shown, and a rate limit, a disconnected graph
// or the plugin being disabled ending the run without counting against any source.
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')
const { createSourceStore } = require('../server/store')
const { createScheduledRefresh, PER_RUN, MAX_BACKOFF } = require('../server/scheduled')
const { createIngest } = require('../server/ingest')
const { HttpError } = require('../../../server/lib/http-error')
const { readJson, updateJson, withLock } = require('../../../server/lib/atomic-json')
const { tmpDir } = require('../../../tests/unit/helpers/tmp-dir')

const DAY = 86_400_000
const T0 = Date.parse('2026-12-01T00:00:00.000Z')
const iso = (ms) => new Date(ms).toISOString()

const setup = async (t, { sources = 2, random = () => 0 } = {}) => {
  const lib = { HttpError, readJson, updateJson }
  const store = createSourceStore({ file: path.join(tmpDir('knowledge-scheduled-', t), 'sources.json'), lib })
  const clock = { now: T0 }
  const ids = []
  for (let i = 0; i < sources; i++) {
    const source = await store.add({ kind: 'page', url: `https://docs.example.org/${i}`, title: `Page ${i}` }, { retrievedAt: iso(T0), chunks: [] }, { HttpError })
    ids.push(source.id)
  }
  const calls = { refreshed: [], running: 0, maxRunning: 0, audits: [], pauses: 0, waiting: null }
  const outcomes = new Map() // id -> 'changed' | Error
  const graph = { available: true }
  const ingest = {
    refresh: async (id, { shouldRun } = {}) => {
      // What the owner does while the run waits for the ingest lock
      await calls.waiting?.(id)
      const current = await store.get(id)
      if (shouldRun && !shouldRun(current)) return { skipped: true }
      calls.running++
      calls.maxRunning = Math.max(calls.maxRunning, calls.running)
      await new Promise(resolve => setImmediate(resolve))
      calls.running--
      calls.refreshed.push(id)
      const outcome = outcomes.get(id)
      if (outcome instanceof Error) throw outcome
      const changed = outcome === 'changed'
      const revision = changed ? { retrievedAt: iso(clock.now), changes: { added: 1, kept: 0, replaced: 0, retired: 0 }, chunks: [] } : null
      return { source: await store.recordCheck(id, { checkedAt: iso(clock.now), revision }), changed }
    }
  }
  const scheduled = createScheduledRefresh({
    store,
    ingest,
    memoryScope: { available: async () => graph.available },
    audit: (req, action, target, detail) => calls.audits.push({ req, action, target, detail }),
    lib,
    now: () => clock.now,
    random,
    pause: async (ms, signal) => {
      calls.pauses++
      if (signal?.aborted) throw new Error('aborted')
    }
  })
  return { store, scheduled, ids, calls, outcomes, clock, graph }
}

test('a source is off until the owner sets an interval; only whole days, a week after the last check plus jitter', async (t) => {
  const { store, scheduled, ids, calls, clock } = await setup(t, { random: () => 0.5 })
  clock.now = T0 + 30 * DAY
  assert.deepEqual(await scheduled.runDue(), { due: 0, checked: 0, changed: 0, failed: 0 })
  assert.deepEqual(calls.refreshed, [])

  await assert.rejects(scheduled.setEvery(ids[0], 'hourly'), (err) => err.status === 400)
  clock.now = T0 + DAY
  const source = await scheduled.setEvery(ids[0], 'weekly')
  assert.equal(source.refresh.every, 'weekly')
  assert.equal(source.refresh.nextAt, iso(T0 + 7 * DAY + 0.05 * 7 * DAY), 'last check + a week + random × a tenth of a week')

  // Last checked long ago: due soon, not at once in a burst
  clock.now = T0 + 90 * DAY
  const late = await scheduled.setEvery(ids[0], 'monthly')
  assert.equal(late.refresh.nextAt, iso(clock.now + 0.05 * 30 * DAY))

  assert.equal((await scheduled.setEvery(ids[0], null)).refresh, undefined)
  assert.equal((await store.get(ids[0])).refresh, undefined)
})

test('due sources are refreshed one at a time, oldest first, audited as scheduled, and rescheduled from the check', async (t) => {
  const { store, scheduled, ids, calls, outcomes, clock } = await setup(t, { sources: 4 })
  await scheduled.setEvery(ids[0], 'weekly')
  await scheduled.setEvery(ids[1], 'daily')
  await scheduled.setEvery(ids[2], 'daily')
  await scheduled.setEvery(ids[3], 'daily')
  await store.setArchived(ids[2], true)
  outcomes.set(ids[1], 'changed')

  clock.now = T0 + 2 * DAY
  const outcome = await scheduled.runDue()
  assert.deepEqual(outcome, { due: 2, checked: 2, changed: 1, failed: 0 }, 'the weekly source is not due, the archived one is skipped')
  assert.deepEqual(calls.refreshed, [ids[1], ids[3]])
  assert.equal(calls.maxRunning, 1)
  assert.equal(calls.pauses, 1, 'a pause between sources')
  assert.deepEqual(calls.audits.map(a => [a.req, a.action, a.target, a.detail.scheduled, a.detail.changed]), [
    [null, 'source.refresh', ids[1], true, true],
    [null, 'source.refresh', ids[3], true, false]
  ])
  assert.equal(calls.audits[0].detail.added, 1)
  assert.equal((await store.get(ids[1])).refresh.nextAt, iso(clock.now + DAY))

  calls.refreshed.length = 0
  await scheduled.runDue()
  assert.deepEqual(calls.refreshed, [], 'nothing is due again until its next check')
})

test('a manual refresh reschedules the source and clears an earlier failure', async (t) => {
  const { store, scheduled, ids, outcomes, clock, calls } = await setup(t, { sources: 1 })
  await scheduled.setEvery(ids[0], 'daily')
  outcomes.set(ids[0], new HttpError(502, 'The page answered HTTP 500'))
  clock.now = T0 + 2 * DAY
  await scheduled.runDue()
  assert.equal((await store.get(ids[0])).refresh.failures, 1)

  outcomes.delete(ids[0])
  const req = { owner: true }
  const { source } = await scheduled.refresh(ids[0], { req })
  assert.deepEqual(source.refresh, { every: 'daily', nextAt: iso(clock.now + DAY) })
  assert.equal(calls.audits.at(-1).req, req)
  assert.equal(calls.audits.at(-1).detail.scheduled, undefined, 'a manual refresh is not marked scheduled')
})

test('a failing source backs off, doubling up to the cap, and shows its last error', async (t) => {
  const { store, scheduled, ids, calls, outcomes, clock } = await setup(t, { sources: 1 })
  await scheduled.setEvery(ids[0], 'daily')
  outcomes.set(ids[0], new HttpError(404, 'Wikipedia (en) has no article named "Gone"'))

  clock.now = T0 + 2 * DAY
  assert.equal((await scheduled.runDue()).failed, 1)
  let { refresh } = await store.get(ids[0])
  assert.equal(refresh.failures, 1)
  assert.equal(refresh.nextAt, iso(clock.now + 2 * DAY), 'twice the interval')
  assert.deepEqual(refresh.lastError, { message: 'Wikipedia (en) has no article named "Gone"', status: 404, at: iso(clock.now) })
  assert.deepEqual(calls.audits.at(-1), { req: null, action: 'source.refresh', target: ids[0], detail: { kind: 'page', scheduled: true, failed: true, status: 404 } })

  clock.now = T0 + 3 * DAY
  await scheduled.runDue()
  assert.equal(calls.refreshed.length, 1, 'not retried on every run')

  for (let i = 0; i < 8; i++) {
    clock.now = Date.parse((await store.get(ids[0])).refresh.nextAt)
    await scheduled.runDue()
  }
  refresh = (await store.get(ids[0])).refresh
  assert.equal(refresh.failures, 9)
  assert.equal(Date.parse(refresh.nextAt) - clock.now, MAX_BACKOFF, 'never longer than the cap')

  outcomes.set(ids[0], new TypeError('boom'))
  clock.now = Date.parse(refresh.nextAt)
  await scheduled.runDue()
  assert.equal((await store.get(ids[0])).refresh.lastError.message, 'Unexpected error: see the server log', 'only our own error messages are shown')
})

test('a rate limit or a disconnected graph ends the run without counting against any source', async (t) => {
  const { store, scheduled, ids, calls, outcomes, clock, graph } = await setup(t, { sources: 2 })
  await scheduled.setEvery(ids[0], 'daily')
  await scheduled.setEvery(ids[1], 'daily')
  clock.now = T0 + 2 * DAY

  graph.available = false
  assert.deepEqual(await scheduled.runDue(), { due: 2, checked: 0, changed: 0, failed: 0 })
  assert.deepEqual(calls.refreshed, [])
  graph.available = true

  outcomes.set(ids[0], Object.assign(new HttpError(429, 'Too many web fetches'), { code: 'rate-limited' }))
  assert.deepEqual(await scheduled.runDue(), { due: 2, checked: 0, changed: 0, failed: 0 })
  assert.deepEqual(calls.refreshed, [ids[0]], 'the run stops at the rate limit')
  assert.equal((await store.get(ids[0])).refresh.failures, undefined)
  assert.ok(Date.parse((await store.get(ids[0])).refresh.nextAt) <= clock.now, 'still due')
})

test('a run takes at most PER_RUN sources, and stops between sources when the plugin is disabled', async (t) => {
  const { scheduled, ids, calls, clock } = await setup(t, { sources: PER_RUN + 2 })
  for (const id of ids) await scheduled.setEvery(id, 'daily')
  clock.now = T0 + 2 * DAY
  const outcome = await scheduled.runDue()
  assert.equal(outcome.due, PER_RUN + 2)
  assert.equal(outcome.checked, PER_RUN)
  assert.deepEqual(calls.refreshed.length, PER_RUN)

  calls.refreshed.length = 0
  const controller = new AbortController()
  controller.abort()
  await scheduled.runDue({ signal: controller.signal })
  assert.deepEqual(calls.refreshed, [])
})

test('a source switched off, archived or refreshed while the run waited for the lock is not fetched', async (t) => {
  const { store, scheduled, ids, calls, clock } = await setup(t, { sources: 4 })
  for (const id of ids) await scheduled.setEvery(id, 'daily')
  clock.now = T0 + 2 * DAY
  calls.waiting = async (id) => {
    if (id === ids[3]) calls.waiting = null
    if (id === ids[1]) await scheduled.setEvery(ids[1], null)
    if (id === ids[2]) await store.setArchived(ids[2], true)
    if (id === ids[3]) await scheduled.refresh(ids[3]) // the owner's own refresh got the lock first
  }
  const outcome = await scheduled.runDue()
  assert.deepEqual(calls.refreshed, [ids[0], ids[3]], 'only the first source and the owner\'s own refresh ran')
  assert.deepEqual(outcome, { due: 4, checked: 1, changed: 0, failed: 0 })
  assert.deepEqual(calls.audits.map(a => [a.target, a.detail.scheduled]), [[ids[0], true], [ids[3], undefined]], 'nothing skipped is audited as scheduled')
})

test('a site answering 429 stops the run without blaming the source; a manual refresh says to try later', async (t) => {
  const lib = { HttpError, readJson, updateJson, withLock }
  const store = createSourceStore({ file: path.join(tmpDir('knowledge-scheduled-', t), 'sources.json'), lib })
  const ids = []
  for (const n of [0, 1]) {
    ids.push((await store.add({ kind: 'page', url: `https://docs.example.org/${n}`, title: `Page ${n}` }, { retrievedAt: iso(T0), chunks: [] }, { HttpError })).id)
  }
  const fetched = []
  const web = { fetch: async (url) => { fetched.push(url); return { ok: false, status: 429, url, contentType: 'text/plain', etag: null, lastModified: null, text: '' } } }
  const memoryScope = { available: async () => true, get: async (batch) => batch.map(() => null) }
  const ingest = createIngest({ store, memoryScope, web, lib })
  const clock = { now: T0 }
  const scheduled = createScheduledRefresh({ store, ingest, memoryScope, audit: () => {}, lib, now: () => clock.now, random: () => 0, pause: async () => {} })
  for (const id of ids) await scheduled.setEvery(id, 'daily')
  clock.now = T0 + 2 * DAY

  assert.deepEqual(await scheduled.runDue(), { due: 2, checked: 0, changed: 0, failed: 0 })
  assert.equal(fetched.length, 1, 'the second source is not sent to the same throttling site')
  for (const id of ids) {
    const { refresh } = await store.get(id)
    assert.equal(refresh.failures, undefined)
    assert.equal(refresh.lastError, undefined)
    assert.ok(Date.parse(refresh.nextAt) <= clock.now, 'still due')
  }
  await assert.rejects(scheduled.refresh(ids[0]), (err) => err.status === 429 && err.code === 'rate-limited' && /rate-limiting requests \(HTTP 429\): try again later/.test(err.message))
})
