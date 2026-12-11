// client/src/components/ui/confirmStore.js: the promise logic behind confirm() and <ConfirmDialog />.
const test = require('node:test')
const assert = require('node:assert/strict')

const load = () => import('../../client/src/components/ui/confirmStore.js')

test('request resolves true when confirmed and false when cancelled', async () => {
  const { createConfirmStore } = await load()
  const store = createConfirmStore()
  const yes = store.request({ title: 'Delete it?' })
  assert.equal(store.current().options.title, 'Delete it?')
  store.settle(true)
  assert.equal(await yes, true)
  assert.equal(store.current(), null)

  const no = store.request({ title: 'Again?' })
  store.settle(false)
  assert.equal(await no, false)
})

test('requests queue: the second dialog shows after the first settles', async () => {
  const { createConfirmStore } = await load()
  const store = createConfirmStore()
  const seen = []
  store.subscribe(item => seen.push(item?.options.title ?? null))
  const first = store.request({ title: 'one' })
  const second = store.request({ title: 'two' })
  assert.equal(store.current().options.title, 'one')
  store.settle(true)
  assert.equal(store.current().options.title, 'two')
  store.settle(false)
  assert.deepEqual([await first, await second], [true, false])
  assert.deepEqual(seen, ['one', 'one', 'two', null])
  assert.notEqual(seen.length, 0)
})

test('each request has a distinct id, settling an empty queue is a no-op, unsubscribe works', async () => {
  const { createConfirmStore } = await load()
  const store = createConfirmStore()
  store.settle(true)
  let calls = 0
  const off = store.subscribe(() => calls++)
  store.request({ title: 'a' })
  const a = store.current().id
  store.settle(true)
  store.request({ title: 'b' })
  assert.notEqual(store.current().id, a)
  off()
  store.settle(true)
  assert.equal(calls, 3)
})

test('options are normalised with defaults; a string is a title', async () => {
  const { normalizeConfirm } = await load()
  assert.deepEqual(normalizeConfirm('Sure?'), {
    title: 'Sure?', body: null, confirmLabel: 'Confirm', cancelLabel: 'Cancel', danger: false, requireText: null
  })
  const n = normalizeConfirm({ title: 'Delete', danger: true, confirmLabel: 'Delete', requireText: 'abc' })
  assert.equal(n.danger, true)
  assert.equal(n.confirmLabel, 'Delete')
  assert.equal(n.requireText, 'abc')
})

test('requireText: the confirm button unlocks only on an exact match', async () => {
  const { canConfirm, normalizeConfirm } = await load()
  const plain = normalizeConfirm({ title: 'x' })
  assert.equal(canConfirm(plain, ''), true)
  const typed = normalizeConfirm({ title: 'x', requireText: 'wallet-42' })
  assert.equal(canConfirm(typed, ''), false)
  assert.equal(canConfirm(typed, 'wallet-4'), false)
  assert.equal(canConfirm(typed, 'Wallet-42'), false)
  assert.equal(canConfirm(typed, ' wallet-42 '), true, 'surrounding whitespace is ignored')
  assert.equal(canConfirm(typed, 'wallet-42'), true)
})

test('the shared confirm() goes through the shared store', async () => {
  const { confirm, confirmStore } = await load()
  const answer = confirm({ title: 'shared' })
  assert.equal(confirmStore.current().options.title, 'shared')
  confirmStore.settle(true)
  assert.equal(await answer, true)
})
