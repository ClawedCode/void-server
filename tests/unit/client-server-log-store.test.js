// client/src/lib/serverLogStore.js: the buffer behind the server logs viewer.
const test = require('node:test')
const assert = require('node:assert/strict')

const load = () => import('../../client/src/lib/serverLogStore.js')

test('add normalizes entries, notifies subscribers and caps the buffer', async () => {
  const { createServerLogStore } = await load()
  const store = createServerLogStore()
  let calls = 0
  const off = store.subscribe(() => { calls++ })
  store.add({ type: 'error', message: 'boom' })
  const [entry] = store.getSnapshot()
  assert.equal(entry.level, 'error')
  assert.equal(entry.message, 'boom')
  for (let i = 0; i < 250; i++) store.add({ message: `m${i}` })
  assert.equal(store.getSnapshot().length, 200)
  assert.equal(store.getSnapshot().at(-1).message, 'm249')
  assert.equal(calls, 251)
  off()
  store.clear()
  assert.equal(calls, 251)
  assert.deepEqual(store.getSnapshot(), [])
})
