// client/src/lib/slotQueue.js: which queue items can be reordered and how a move changes the order.
const test = require('node:test')
const assert = require('node:assert/strict')

const load = () => import('../../client/src/lib/slotQueue.js')

const item = (id, extra = {}) => ({ id, scheduledFor: null, status: 'queued', ...extra })
const items = [
  item('a'),
  item('fixed', { scheduledFor: '2026-12-11T10:15:00.000Z' }),
  item('b'),
  item('busy', { status: 'running' }),
  item('c'),
  item('old', { status: 'done' })
]

test('reorderableIds lists untimed queued items in their current order', async () => {
  const { reorderableIds, isReorderable } = await load()
  assert.deepEqual(reorderableIds(items), ['a', 'b', 'c'])
  assert.equal(isReorderable(items[1]), false)
  assert.equal(isReorderable(items[3]), false)
  assert.deepEqual(reorderableIds([]), [])
})

test('moveTo puts an id at another id\'s position', async () => {
  const { moveTo } = await load()
  assert.deepEqual(moveTo(['a', 'b', 'c'], 'c', 'a'), ['c', 'a', 'b'])
  assert.deepEqual(moveTo(['a', 'b', 'c'], 'a', 'c'), ['b', 'c', 'a'])
  assert.deepEqual(moveTo(['a', 'b', 'c'], 'b', 'b'), null)
  assert.deepEqual(moveTo(['a', 'b', 'c'], 'x', 'a'), null)
  assert.deepEqual(moveTo(['a', 'b', 'c'], 'a', 'x'), null)
})

test('moveBy moves an id one step earlier or later, null at either end', async () => {
  const { moveBy } = await load()
  assert.deepEqual(moveBy(['a', 'b', 'c'], 'b', -1), ['b', 'a', 'c'])
  assert.deepEqual(moveBy(['a', 'b', 'c'], 'b', 1), ['a', 'c', 'b'])
  assert.equal(moveBy(['a', 'b', 'c'], 'a', -1), null)
  assert.equal(moveBy(['a', 'b', 'c'], 'c', 1), null)
  assert.equal(moveBy(['a', 'b', 'c'], 'x', 1), null)
})
