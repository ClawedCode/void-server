// Notification store: dedupe and count, the cap and its eviction order, link validation, scrubbing,
// serialised writes and the owner-only change event.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { createNotificationStore, isInAppLink, ID_PATTERN } = require('../../server/services/notifications')
const { registerSecret } = require('../../server/lib/scrub')

const tmpFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'notifications-')), 'notifications', 'notifications.json')

// A store on a temp file with a controllable clock and a recorded emit.
const makeStore = (options = {}) => {
  let t = Date.parse('2026-12-10T09:00:00.000Z')
  const events = []
  const logs = []
  const file = options.file || tmpFile()
  const store = createNotificationStore({
    file,
    now: () => t,
    emit: (event, payload) => events.push([event, payload]),
    log: (line) => logs.push(line),
    ...options
  })
  return { store, file, events, logs, tick: (ms = 1000) => { t += ms } }
}

const readFile = (file) => JSON.parse(fs.readFileSync(file, 'utf8'))

test('notify stores an item with every field and persists it', async () => {
  const { store, file } = makeStore()
  const item = await store.notify({ title: 'Backup failed', body: 'Neo4j is not available', priority: 'high', source: 'core:backup', link: '/settings/jobs' })
  assert.match(item.id, ID_PATTERN)
  assert.deepEqual({ ...item, id: 'x' }, {
    id: 'x',
    createdAt: '2026-12-10T09:00:00.000Z',
    updatedAt: '2026-12-10T09:00:00.000Z',
    priority: 'high',
    title: 'Backup failed',
    body: 'Neo4j is not available',
    source: 'core:backup',
    dedupKey: null,
    link: '/settings/jobs',
    read: false,
    dismissed: false,
    count: 1
  })
  const saved = readFile(file)
  assert.equal(saved.version, 1)
  assert.deepEqual(saved.items, [item])
  assert.equal(fs.statSync(file).mode & 0o777, 0o600)
})

test('priority defaults to normal; bad priority, title or source is refused with 400', async () => {
  const { store } = makeStore()
  assert.equal((await store.notify({ title: 'Hi', source: 'core:test' })).priority, 'normal')
  for (const bad of [
    { title: 'x', source: 'core:test', priority: 'urgent' },
    { title: '', source: 'core:test' },
    { title: '   ', source: 'core:test' },
    { title: 42, source: 'core:test' },
    { title: 'x' },
    { title: 'x', source: 'elsewhere' },
    { title: 'x', source: 'core:test', body: 5 },
    { title: 'x', source: 'core:test', dedupKey: 7 }
  ]) {
    await assert.rejects(store.notify(bad), err => err.status === 400, JSON.stringify(bad))
  }
})

test('title and body are plain text, clipped; the title is one line', async () => {
  const { store } = makeStore()
  const item = await store.notify({
    title: `Line one\nline two\t${'x'.repeat(400)}`,
    body: `ok\u0000\u0007 text\nsecond line ${'y'.repeat(5000)}`,
    source: 'core:test'
  })
  assert.ok(!item.title.includes('\n'))
  assert.ok(item.title.startsWith('Line one line two x'))
  assert.ok(item.title.length <= 201)
  assert.ok(item.body.startsWith('ok text\nsecond line'))
  assert.ok(item.body.length <= 2001)
  assert.ok(item.body.endsWith('…'))
})

test('a repeat with the same dedupKey while unread bumps count and updatedAt', async () => {
  const { store, tick } = makeStore()
  const first = await store.notify({ title: 'Snapshot failed', body: 'disk full', source: 'core:backup', dedupKey: 'snapshot-failed', priority: 'normal' })
  tick(5000)
  const second = await store.notify({ title: 'Snapshot failed', body: 'still full', source: 'core:backup', dedupKey: 'snapshot-failed', priority: 'high' })
  assert.equal(second.id, first.id)
  assert.equal(second.count, 2)
  assert.equal(second.createdAt, first.createdAt)
  assert.equal(second.updatedAt, '2026-12-10T09:00:05.000Z')
  assert.equal(second.body, 'still full', 'the latest text wins')
  assert.equal(second.priority, 'high', 'priority never drops on a repeat')
  tick()
  const third = await store.notify({ title: 'Snapshot failed', source: 'core:backup', dedupKey: 'snapshot-failed', priority: 'low' })
  assert.equal(third.priority, 'high')
  assert.equal(third.count, 3)
  const { items, total } = await store.list()
  assert.equal(total, 1)
  assert.equal(items[0].count, 3)
})

test('once read (or dismissed), the same dedupKey starts a new item', async () => {
  const { store } = makeStore()
  const first = await store.notify({ title: 'A', source: 'core:test', dedupKey: 'k' })
  await store.markRead(first.id)
  const second = await store.notify({ title: 'A', source: 'core:test', dedupKey: 'k' })
  assert.notEqual(second.id, first.id)
  assert.equal(second.count, 1)
  await store.dismiss(second.id)
  const third = await store.notify({ title: 'A', source: 'core:test', dedupKey: 'k' })
  assert.notEqual(third.id, second.id)
  const plain = await store.notify({ title: 'A', source: 'core:test' })
  const plain2 = await store.notify({ title: 'A', source: 'core:test' })
  assert.notEqual(plain.id, plain2.id, 'no dedupKey, no dedupe')
})

test('the cap drops the oldest read items first, then the oldest unread', async () => {
  const { store, tick } = makeStore({ maxItems: 4 })
  const made = []
  for (const name of ['a', 'b', 'c', 'd']) {
    made.push(await store.notify({ title: name, source: 'core:test' }))
    tick()
  }
  // b and c read; a and d unread. A fifth item must evict b (the oldest read), not a.
  await store.markRead(made[1].id)
  await store.markRead(made[2].id)
  await store.notify({ title: 'e', source: 'core:test' })
  tick()
  let titles = (await store.list()).items.map(i => i.title).sort()
  assert.deepEqual(titles, ['a', 'c', 'd', 'e'])
  await store.notify({ title: 'f', source: 'core:test' })
  tick()
  titles = (await store.list()).items.map(i => i.title).sort()
  assert.deepEqual(titles, ['a', 'd', 'e', 'f'], 'c (read) goes before any unread item')
  await store.notify({ title: 'g', source: 'core:test' })
  titles = (await store.list()).items.map(i => i.title).sort()
  assert.deepEqual(titles, ['d', 'e', 'f', 'g'], 'with no read items left, the oldest unread goes')
})

test('dismissed items count as read for eviction', async () => {
  const { store, file, tick } = makeStore({ maxItems: 2 })
  const a = await store.notify({ title: 'a', source: 'core:test' })
  tick()
  await store.notify({ title: 'b', source: 'core:test' })
  tick()
  await store.dismiss(a.id)
  await store.notify({ title: 'c', source: 'core:test' })
  const saved = readFile(file)
  assert.deepEqual(saved.items.map(i => i.title).sort(), ['b', 'c'])
})

test('isInAppLink accepts in-app paths only', () => {
  for (const ok of ['/', '/settings/jobs', '/logs?tab=incidents', '/memories/maintenance#top', '/a/b-c_d.e~f']) {
    assert.equal(isInAppLink(ok), true, ok)
  }
  for (const bad of ['', 'settings', 'https://evil.example', '//evil.example', '/\\evil.example', '\\\\evil',
    'javascript:alert(1)', '/a b', '/a\nb', '/a\u0000', ` /x`, `/${'a'.repeat(600)}`, 42, null]) {
    assert.equal(isInAppLink(bad), false, JSON.stringify(bad))
  }
})

test('notify refuses links that are not in-app paths', async () => {
  const { store } = makeStore()
  for (const link of ['https://evil.example/', '//evil.example', '/\\evil.example', 'javascript:alert(1)']) {
    await assert.rejects(store.notify({ title: 'x', source: 'core:test', link }), err => err.status === 400, link)
  }
  assert.equal((await store.notify({ title: 'x', source: 'core:test', link: '/federation' })).link, '/federation')
  assert.equal((await store.notify({ title: 'x', source: 'core:test' })).link, null)
})

test('every text field is scrubbed of secrets', async () => {
  registerSecret('hunter2-but-longer-secret')
  const { store, file } = makeStore()
  const key = 'sk-proj-abc123def456ghi789jkl012'
  const item = await store.notify({
    title: `token ${key}`,
    body: 'password is hunter2-but-longer-secret',
    source: 'core:test',
    dedupKey: `run-${key}`,
    link: `/settings?k=${key}`
  })
  const text = JSON.stringify(item)
  assert.ok(!text.includes(key))
  assert.ok(!text.includes('hunter2-but-longer-secret'))
  assert.match(item.title, /\[redacted:api-key\]/)
  assert.match(item.body, /\[redacted:secret\]/)
  assert.ok(!fs.readFileSync(file, 'utf8').includes(key))
})

test('list: newest activity first, filters, pagination and counts; dismissed items are hidden', async () => {
  const { store, tick } = makeStore()
  const low = await store.notify({ title: 'low', source: 'core:test', priority: 'low' })
  tick()
  const high = await store.notify({ title: 'high', source: 'core:test', priority: 'high' })
  tick()
  const crit = await store.notify({ title: 'crit', source: 'core:test', priority: 'critical' })
  tick()
  const gone = await store.notify({ title: 'gone', source: 'core:test' })
  await store.markRead(high.id)
  await store.dismiss(gone.id)

  const all = await store.list()
  assert.deepEqual(all.items.map(i => i.title), ['crit', 'high', 'low'])
  assert.equal(all.total, 3)
  assert.deepEqual(all.counts, { unread: 2, low: 1, normal: 0, high: 0, critical: 1 })

  assert.deepEqual((await store.list({ unread: true })).items.map(i => i.id), [crit.id, low.id])
  assert.deepEqual((await store.list({ unread: false })).items.map(i => i.id), [high.id])
  assert.deepEqual((await store.list({ priority: 'low' })).items.map(i => i.id), [low.id])
  const page = await store.list({ limit: 1, offset: 1 })
  assert.deepEqual(page.items.map(i => i.id), [high.id])
  assert.equal(page.total, 3)
})

test('markRead, markAllRead, dismiss and clearRead; unknown ids are 404, malformed 400', async () => {
  const { store } = makeStore()
  const a = await store.notify({ title: 'a', source: 'core:test' })
  const b = await store.notify({ title: 'b', source: 'core:test' })
  const c = await store.notify({ title: 'c', source: 'core:test' })
  assert.equal((await store.markRead(a.id)).read, true)
  const dismissed = await store.dismiss(b.id)
  assert.equal(dismissed.dismissed, true)
  assert.equal(dismissed.read, true)
  assert.equal(await store.markAllRead(), 1)
  assert.equal((await store.counts()).unread, 0)
  assert.equal(await store.clearRead(), 3)
  assert.equal((await store.list()).total, 0)
  assert.equal(c.read, false, 'returned items are copies')

  await assert.rejects(store.markRead('ntf_000000000000'), err => err.status === 404)
  await assert.rejects(store.dismiss('ntf_000000000000'), err => err.status === 404)
  for (const bad of ['nope', 'ntf_ZZZ', '../x', '', undefined, 'ntf_0000000000001']) {
    await assert.rejects(store.markRead(bad), err => err.status === 400, String(bad))
    await assert.rejects(store.dismiss(bad), err => err.status === 400, String(bad))
  }
})

test('changes emit notifications:changed with unread counts; new items are attached', async () => {
  const { store, events } = makeStore()
  const a = await store.notify({ title: 'a', source: 'core:test', priority: 'high', dedupKey: 'k' })
  await store.notify({ title: 'a', source: 'core:test', priority: 'high', dedupKey: 'k' })
  await store.markRead(a.id)
  await store.markAllRead() // nothing left unread: no event
  await store.clearRead()
  assert.deepEqual(events.map(([name]) => name), Array(4).fill('notifications:changed'))
  const [added, bumped, read, cleared] = events.map(([, payload]) => payload)
  assert.deepEqual(added.counts, { unread: 1, low: 0, normal: 0, high: 1, critical: 0 })
  assert.equal(added.reason, 'added')
  assert.equal(added.item.id, a.id)
  assert.equal(bumped.reason, 'updated')
  assert.equal(bumped.item.count, 2)
  assert.equal(read.reason, 'read')
  assert.equal(read.item, undefined)
  assert.deepEqual(read.counts, { unread: 0, low: 0, normal: 0, high: 0, critical: 0 })
  assert.equal(cleared.reason, 'cleared')
})

test('the default emit goes to the owner room only', () => {
  const source = fs.readFileSync(path.join(__dirname, '../../server/services/notifications.js'), 'utf8')
  assert.match(source, /emit = options\.emit \|\| broadcastToOwner/)
  assert.doesNotMatch(source, /\bbroadcast\(/)
})

test('concurrent notifies are serialised: nothing is lost', async () => {
  const { store, file } = makeStore()
  await Promise.all(Array.from({ length: 40 }, (_, i) => store.notify({ title: `n${i}`, source: 'core:test' })))
  assert.equal(readFile(file).items.length, 40)
  await Promise.all(Array.from({ length: 10 }, () => store.notify({ title: 'same', source: 'core:test', dedupKey: 'same' })))
  const same = readFile(file).items.filter(i => i.dedupKey === 'same')
  assert.equal(same.length, 1)
  assert.equal(same[0].count, 10)
})

test('a second store on the same file reads what the first wrote; a corrupt file starts fresh', async () => {
  const { store, file } = makeStore()
  await store.notify({ title: 'kept', source: 'core:test' })
  const again = makeStore({ file }).store
  assert.deepEqual((await again.list()).items.map(i => i.title), ['kept'])

  fs.writeFileSync(file, '{not json')
  const fresh = makeStore({ file })
  assert.equal((await fresh.store.list()).total, 0)
  assert.match(fresh.logs.join('\n'), /unreadable/)
  await fresh.store.notify({ title: 'new', source: 'core:test' })
  assert.deepEqual(readFile(file).items.map(i => i.title), ['new'])
})
