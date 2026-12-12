// server/services/slot-queue-store.js: one JSON file per queue under data/queues/<owner>/<name>.json,
// and the `queue` plugin capability built on it (server/services/plugin-api/plugin-queue.js).
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { createSlotQueueStore } = require('../../server/services/slot-queue-store')
const { createPluginQueue } = require('../../server/services/plugin-api/plugin-queue')
const { buildPluginContext } = require('../../server/plugin-loader')
const { registerSecret } = require('../../server/lib/scrub')

const MIN = 60_000
const T0 = Date.parse('2026-12-11T10:00:00.000Z')

const setup = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'slot-queues-'))
  let clock = T0
  const store = createSlotQueueStore({ dir, now: () => clock })
  return { dir, store, setClock: (ms) => { clock = ms } }
}

const rejectsWith = (promise, status) => assert.rejects(promise, (err) => { assert.equal(err.status, status, err.message); return true })

test('open creates the queue file, and opening again keeps the items but takes the new settings', async () => {
  const { dir, store } = setup()
  const created = await store.open('void-plugin-a', 'renders', { slotMs: 15 * MIN })
  assert.deepEqual(created, { owner: 'void-plugin-a', name: 'renders', slotMs: 15 * MIN, retry: created.retry, items: [] })
  const file = path.join(dir, 'void-plugin-a', 'renders.json')
  assert.ok(fs.existsSync(file))
  assert.equal(fs.statSync(file).mode & 0o777, 0o600)

  await store.enqueue('void-plugin-a', 'renders', { id: 'one', payload: { n: 1 } })
  const reopened = await store.open('void-plugin-a', 'renders', { slotMs: 5 * MIN, retry: { maxAttempts: 2 } })
  assert.equal(reopened.slotMs, 5 * MIN)
  assert.equal(reopened.retry.maxAttempts, 2)
  assert.deepEqual(reopened.items.map(i => i.id), ['one'])
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).version, 1)
})

test('owner and queue names cannot leave the queues directory', async () => {
  const { store } = setup()
  for (const [owner, name] of [['../x', 'q'], ['void-plugin-a', '../q'], ['void-plugin-a', 'a/b'], ['void-plugin-a', '..'], ['', 'q'], ['void-plugin-a', 'q.json'], [null, 'q']]) {
    await rejectsWith(store.open(owner, name, { slotMs: MIN }), 400)
    await rejectsWith(store.get(owner, name), 400)
  }
})

test('every change is written through and read back from disk', async () => {
  const { dir, store, setClock } = setup()
  await store.open('void-plugin-a', 'q', { slotMs: 10 * MIN, retry: { baseMs: 1000, maxAttempts: 2 } })
  for (const id of ['a', 'b', 'c']) await store.enqueue('void-plugin-a', 'q', { id })
  const reordered = await store.reorder('void-plugin-a', 'q', ['c', 'b', 'a'])
  assert.deepEqual(reordered.items.map(i => i.id), ['c', 'b', 'a'])

  const fresh = createSlotQueueStore({ dir, now: () => T0 })
  assert.deepEqual((await fresh.get('void-plugin-a', 'q')).items.map(i => i.id), ['c', 'b', 'a'])

  assert.deepEqual((await store.due('void-plugin-a', 'q')).map(i => i.id), ['c'])
  await store.start('void-plugin-a', 'q', 'c')
  await store.fail('void-plugin-a', 'q', 'c', new Error('nope'))
  let item = (await store.get('void-plugin-a', 'q')).items.find(i => i.id === 'c')
  assert.equal(item.status, 'queued')
  assert.equal(item.nextAttemptAt, new Date(T0 + 1000).toISOString())

  setClock(T0 + 1000)
  await store.start('void-plugin-a', 'q', 'c')
  await store.fail('void-plugin-a', 'q', 'c', 'again')
  item = (await store.get('void-plugin-a', 'q')).items.find(i => i.id === 'c')
  assert.equal(item.status, 'failed')
  await store.retry('void-plugin-a', 'q', 'c')
  await store.start('void-plugin-a', 'q', 'b')
  await store.complete('void-plugin-a', 'q', 'b')
  const after = await store.remove('void-plugin-a', 'q', 'a')
  assert.deepEqual(after.items.map(i => [i.id, i.status]), [['b', 'done'], ['c', 'queued']])
})

test('a missing queue is null for get and a 404 for changes', async () => {
  const { store } = setup()
  assert.equal(await store.get('void-plugin-a', 'nope'), null)
  await rejectsWith(store.enqueue('void-plugin-a', 'nope', { id: 'x' }), 404)
  await rejectsWith(store.reorder('void-plugin-a', 'nope', []), 404)
  assert.equal(await store.drop('void-plugin-a', 'nope'), false)
})

test('concurrent enqueues on one queue are all kept, each in its own slot', async () => {
  const { store } = setup()
  await store.open('void-plugin-a', 'q', { slotMs: MIN })
  await Promise.all(Array.from({ length: 20 }, (_, i) => store.enqueue('void-plugin-a', 'q', { id: `i${i}` })))
  const { items } = await store.get('void-plugin-a', 'q')
  assert.equal(items.length, 20)
  assert.equal(new Set(items.map(i => i.slotAt)).size, 20)
})

test('list summarises every queue (or one owner\'s) and skips unreadable files', async (t) => {
  const { dir, store } = setup()
  await store.open('void-plugin-b', 'imports', { slotMs: MIN })
  await store.open('void-plugin-a', 'renders', { slotMs: 15 * MIN })
  await store.enqueue('void-plugin-a', 'renders', { id: 'x' })
  fs.writeFileSync(path.join(dir, 'void-plugin-a', 'broken.json'), '{nope')
  fs.writeFileSync(path.join(dir, 'void-plugin-a', 'bad name.json'), '{}')
  fs.writeFileSync(path.join(dir, 'stray.json'), '{}')
  const logged = []
  t.mock.method(console, 'log', (line) => logged.push(line))

  assert.deepEqual(await store.list(), [
    { owner: 'void-plugin-a', name: 'renders', slotMs: 15 * MIN, counts: { queued: 1, running: 0, done: 0, failed: 0 } },
    { owner: 'void-plugin-b', name: 'imports', slotMs: MIN, counts: { queued: 0, running: 0, done: 0, failed: 0 } }
  ])
  assert.deepEqual((await store.list('void-plugin-b')).map(q => q.name), ['imports'])
  assert.ok(logged.some(line => /broken/.test(line)))
  assert.equal(await store.drop('void-plugin-b', 'imports'), true)
  assert.deepEqual((await store.list('void-plugin-b')), [])
  assert.deepEqual(await createSlotQueueStore({ dir: path.join(dir, 'missing') }).list(), [])
})

test('the queue capability keeps each plugin inside its own namespace', async () => {
  const { dir, store } = setup()
  const a = createPluginQueue(store, 'void-plugin-a')
  const b = createPluginQueue(store, 'void-plugin-b')
  const renders = await a.open('renders', { slotMs: MIN })
  assert.equal(renders.name, 'renders')
  const item = await renders.enqueue({ id: 'r1', payload: { scene: 1 } })
  assert.equal(item.id, 'r1')
  const theirs = await b.open('renders', { slotMs: MIN })
  assert.deepEqual((await theirs.get()).items, [])
  assert.ok(fs.existsSync(path.join(dir, 'void-plugin-a', 'renders.json')))
  assert.ok(fs.existsSync(path.join(dir, 'void-plugin-b', 'renders.json')))
  assert.deepEqual((await a.list()).map(q => [q.owner, q.name]), [['void-plugin-a', 'renders']])

  // Names that try to reach another plugin's directory are refused
  for (const name of ['../void-plugin-b/renders', 'void-plugin-b/renders', '..']) {
    await rejectsWith(a.open(name, { slotMs: MIN }), 400)
  }
  assert.equal('owner' in renders, false)

  // The handle drives the item lifecycle
  assert.deepEqual((await renders.due()).map(i => i.id), ['r1'])
  await renders.start('r1')
  await renders.complete('r1')
  assert.equal((await renders.get()).items[0].status, 'done')
  assert.equal(await b.delete('renders'), true)
  assert.equal((await a.list()).length, 1)
})

test('errors recorded through the capability are scrubbed of secrets', async () => {
  const { store } = setup()
  const secret = 'sk-queue-test-0123456789abcdef'
  registerSecret(secret)
  const q = await createPluginQueue(store, 'void-plugin-a').open('q', { slotMs: MIN })
  await q.enqueue({ id: 'x' })
  await q.start('x')
  await q.fail('x', new Error(`upload failed with key ${secret}`))
  const { lastError } = (await q.get()).items[0]
  assert.ok(!lastError.includes(secret), lastError)
  assert.match(lastError, /upload failed/)
})

test('plugin-loader exposes ctx.services.queue only with the queue capability', async () => {
  const { store } = setup()
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-ctx-'))
  const core = { dataRoot, queues: store }
  const without = buildPluginContext({ manifest: { capabilities: [] }, pluginName: 'void-plugin-demo', mountPath: '/demo', core })
  assert.equal(without.services.queue, undefined)
  const ctx = buildPluginContext({ manifest: { capabilities: ['queue'] }, pluginName: 'void-plugin-demo', mountPath: '/demo', core })
  const q = await ctx.services.queue.open('jobs', { slotMs: MIN })
  await q.enqueue({ id: 'one' })
  assert.deepEqual((await store.list()).map(s => [s.owner, s.name]), [['void-plugin-demo', 'jobs']])
})
