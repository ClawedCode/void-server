// Incident store: open on first occurrence, count repeats, a new signature opens a new incident,
// success resolves, dismissal, caps, retention and persistence through data/incidents/incidents.json.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { createIncidentStore } = require('../../server/services/incident-service')

const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR

const makeStore = (options = {}) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'incidents-'))
  const file = path.join(dir, 'incidents.json')
  let t = Date.UTC(2026, 11, 10, 12)
  const events = []
  const lines = []
  const store = createIncidentStore({
    file,
    now: () => t,
    notify: (event, payload) => events.push([event, payload]),
    log: (line) => lines.push(line),
    ...options
  })
  return { store, file, events, lines, advance: (ms) => { t += ms }, now: () => t }
}

const timeout = (n) => new Error(`Peer ${n} timed out after ${n * 1000}ms`)

test('the first occurrence opens an incident and notifies; repeats only count', async () => {
  const { store, file, events, lines, advance } = makeStore()
  const first = await store.report('peer-health', timeout(1))
  assert.equal(first.opened, true)
  assert.equal(first.incident.status, 'open')
  assert.equal(first.incident.count, 1)
  assert.equal(events.length, 1)
  assert.equal(events[0][0], 'incident:opened')
  assert.equal(events[0][1].id, first.incident.id)
  assert.ok(lines.some(l => l.includes('peer-health')))

  advance(HOUR)
  const again = await store.report('peer-health', timeout(7))
  assert.equal(again.opened, false)
  assert.equal(again.incident.id, first.incident.id)
  assert.equal(again.incident.count, 2)
  assert.equal(again.incident.firstSeen, first.incident.firstSeen)
  assert.notEqual(again.incident.lastSeen, first.incident.firstSeen)
  assert.equal(events.length, 1, 'a repeat does not notify')

  await store.flush()
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'))
  assert.equal(saved.incidents.length, 1)
  assert.equal(saved.incidents[0].count, 2)
})

test('a new signature from the same source opens a second incident', async () => {
  const { store, events } = makeStore()
  const a = await store.report('dht-refresh', timeout(1))
  const b = await store.report('dht-refresh', new TypeError('routing table is null'))
  assert.equal(b.opened, true)
  assert.notEqual(a.incident.id, b.incident.id)
  assert.equal((await store.list()).open.length, 2)
  assert.equal(events.filter(([e]) => e === 'incident:opened').length, 2)
})

test('a success resolves every open incident of that source only', async () => {
  const { store, events } = makeStore()
  await store.report('backup', new Error('disk full'))
  await store.report('backup', new TypeError('bad config'))
  const other = await store.report('dht-refresh', timeout(2))
  const resolved = await store.resolve('backup')
  assert.equal(resolved.length, 2)
  assert.ok(resolved.every(i => i.status === 'resolved' && i.resolvedAt))
  const { open, recent } = await store.list()
  assert.deepEqual(open.map(i => i.id), [other.incident.id])
  assert.equal(recent.length, 2)
  assert.ok(events.some(([e, p]) => e === 'incident:resolved' && p.source === 'backup'))
  assert.deepEqual(await store.resolve('backup'), [], 'nothing left to resolve')
  assert.deepEqual(await store.resolve('never-failed'), [])
})

test('the same failure after a resolution opens a new incident', async () => {
  const { store } = makeStore()
  const first = await store.report('backup', new Error('disk full'))
  await store.resolve('backup')
  const second = await store.report('backup', new Error('disk full'))
  assert.equal(second.opened, true)
  assert.notEqual(second.incident.id, first.incident.id)
})

test('a dismissed incident absorbs repeats silently until its source succeeds', async () => {
  const { store, events } = makeStore()
  const { incident } = await store.report('backup', new Error('disk full'))
  const dismissed = await store.dismiss(incident.id)
  assert.equal(dismissed.status, 'dismissed')
  const repeat = await store.report('backup', new Error('disk full'))
  assert.equal(repeat.opened, false)
  assert.equal(repeat.incident.status, 'dismissed')
  assert.equal(repeat.incident.count, 2)
  assert.equal(events.filter(([e]) => e === 'incident:opened').length, 1)
  assert.equal((await store.list()).open.length, 0)
  assert.equal((await store.resolve('backup')).length, 1)
  await assert.rejects(store.dismiss('inc_000000000000'), { status: 404 })
  await assert.rejects(store.dismiss('../etc'), { status: 400 })
})

test('resolved incidents are pruned after the retention period', async () => {
  const { store, advance } = makeStore({ retentionMs: 2 * DAY })
  await store.report('a', new Error('one'))
  await store.resolve('a')
  await store.report('b', new Error('two'))
  advance(3 * DAY)
  const { open, recent } = await store.list()
  assert.equal(recent.length, 0)
  assert.equal(open.length, 1, 'open incidents are kept however old')
})

test('the store is capped: closed incidents go first, then the oldest open ones', async () => {
  const { store, advance } = makeStore({ maxIncidents: 3 })
  await store.report('a', new Error('a'))
  await store.resolve('a')
  for (const source of ['b', 'c', 'd']) {
    advance(1000)
    await store.report(source, new Error(source))
  }
  let { open, recent } = await store.list()
  assert.deepEqual(open.map(i => i.source).sort(), ['b', 'c', 'd'])
  assert.equal(recent.length, 0)
  advance(1000)
  await store.report('e', new Error('e'));
  ({ open } = await store.list())
  assert.deepEqual(open.map(i => i.source).sort(), ['c', 'd', 'e'])
})

test('stored text is scrubbed and clipped, and data-dir paths are not stored', async () => {
  const { store, file } = makeStore()
  const key = 'sk-proj-abcdefghijklmnop1234567890'
  const err = new Error(`provider rejected ${key} ${'x'.repeat(5000)}`)
  await store.report('ai', err)
  await store.flush()
  const text = fs.readFileSync(file, 'utf8')
  assert.equal(text.includes(key), false)
  assert.ok(text.includes('[redacted:api-key]'))
  const [incident] = (await store.list()).open
  assert.ok(incident.message.length <= 501)
  assert.ok(!incident.stack || !incident.stack.includes(os.homedir()))
})

test('incidents survive a restart', async () => {
  const { store, file } = makeStore()
  const { incident } = await store.report('backup', new Error('disk full'))
  await store.flush()
  const reloaded = createIncidentStore({ file, notify: () => {}, log: () => {} })
  const again = await reloaded.report('backup', new Error('disk full'))
  assert.equal(again.opened, false)
  assert.equal(again.incident.id, incident.id)
  assert.equal(again.incident.count, 2)
})

test('an unreadable file starts fresh instead of failing every report', async () => {
  const { store, file, lines } = makeStore()
  fs.writeFileSync(file, '{ not json')
  const { opened } = await store.report('backup', new Error('disk full'))
  assert.equal(opened, true)
  assert.ok(lines.some(l => l.includes('unreadable')))
})

test('sources must be short non-empty strings', async () => {
  const { store } = makeStore()
  await assert.rejects(store.report('', new Error('x')), TypeError)
  await assert.rejects(store.report('x'.repeat(300), new Error('x')), TypeError)
  await assert.rejects(store.resolve(42), TypeError)
})
