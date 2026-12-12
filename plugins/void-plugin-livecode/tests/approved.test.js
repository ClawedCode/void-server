// The approved list later parts of the plugin consume: a time-slotted queue ("approved", one-minute slots)
// opened on first use, so loading the plugin never touches the queue store.
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')
const { createSlotQueueStore } = require('../../../server/services/slot-queue-store')
const { createPluginQueue } = require('../../../server/services/plugin-api/plugin-queue')
const { tmpDir } = require('../../../tests/unit/helpers/tmp-dir')
const { createApprovedList, QUEUE, SLOT_MS } = require('../server/approved')

const setup = (t, now = () => Date.parse('2026-12-11T20:00:30Z')) => {
  const dir = tmpDir('livecode-approved-', t)
  const store = createSlotQueueStore({ dir: path.join(dir, 'queues'), now })
  return { store, approved: createApprovedList(createPluginQueue(store, 'void-plugin-livecode')) }
}

const suggestion = (id, text) => ({ id, text, name: null, signals: [], sessionId: 's1', edited: false, submittedAt: '2026-12-11T19:59:00.000Z' })

test('nothing is opened until the list is used', async (t) => {
  const { store, approved } = setup(t)
  assert.deepEqual(await store.list('void-plugin-livecode'), [])
  assert.deepEqual(await approved.list(), [])
  const [queue] = await store.list('void-plugin-livecode')
  assert.equal(queue.name, QUEUE)
  assert.equal(queue.slotMs, SLOT_MS)
})

test('approved suggestions line up one slot each and are worked through with start and complete', async (t) => {
  let clock = Date.parse('2026-12-11T20:00:30Z')
  const { approved } = setup(t, () => clock)
  const first = await approved.add(suggestion('a1', 'spin the cube'))
  const second = await approved.add(suggestion('a2', 'add rain'))
  assert.equal(first.payload.text, 'spin the cube')
  assert.ok(first.payload.approvedAt)
  assert.equal(Date.parse(second.slotAt) - Date.parse(first.slotAt), SLOT_MS)

  assert.deepEqual(await approved.due(), [])
  clock = Date.parse(first.slotAt)
  assert.deepEqual((await approved.due()).map(i => i.id), ['a1'])
  await approved.start('a1')
  await approved.complete('a1')
  assert.deepEqual((await approved.list()).map(i => [i.id, i.status]), [['a1', 'done'], ['a2', 'queued']])
  await assert.rejects(approved.add(suggestion('a2', 'again')), { status: 409 })
})
