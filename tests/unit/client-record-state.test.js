// client/src/components/memories/recordState.js: which published-record control a memory row shows.
const test = require('node:test')
const assert = require('node:assert/strict')

const load = () => import('../../client/src/components/memories/recordState.js')
const ON = { available: true, reason: null }
const OFF = { available: false, reason: 'The IPFS feature is off, so records cannot be stored.' }

test('a published memory shows its record head', async () => {
  const { recordState } = await load()
  assert.deepEqual(recordState({ record: { root: 'bafkreiroot', head: 'bafkreihead' } }, ON), { kind: 'published', cid: 'bafkreihead' })
})

test('a legacy pin offers Publish as record only for a shared memory while publishing is available', async () => {
  const { recordState } = await load()
  assert.deepEqual(recordState({ legacyPin: true, scope: 'shared' }, ON), { kind: 'legacy', canPublish: true })
  assert.deepEqual(recordState({ legacyPin: true }, ON), { kind: 'legacy', canPublish: true }) // no scope means shared
  assert.deepEqual(recordState({ legacyPin: true, scope: 'shared' }, OFF), { kind: 'legacy', canPublish: false })
  assert.deepEqual(recordState({ legacyPin: true, scope: 'space:home' }, ON), { kind: 'legacy', canPublish: false })
  assert.deepEqual(recordState({ legacyPin: true, scope: 'person:ana' }, ON), { kind: 'legacy', canPublish: false })
})

test('a shared memory offers Publish, disabled with the reason when publishing is not available', async () => {
  const { recordState } = await load()
  assert.deepEqual(recordState({ scope: 'shared' }, ON), { kind: 'publish', disabled: false })
  assert.deepEqual(recordState({ scope: 'shared' }, OFF), { kind: 'publish', disabled: true, reason: OFF.reason })
  assert.deepEqual(recordState({ scope: 'shared' }, { available: false }), { kind: 'publish', disabled: true, reason: 'Publishing is not available' })
})

test('nothing shows for a scoped memory, or before the status has loaded', async () => {
  const { recordState } = await load()
  assert.deepEqual(recordState({ scope: 'space:home' }, ON), { kind: 'none' })
  assert.deepEqual(recordState({ scope: 'shared' }, null), { kind: 'none' })
})

test('a failed status check is not available, with the server message as the reason', async () => {
  const { statusAfterError } = await load()
  assert.deepEqual(statusAfterError(new Error('Admin role required')), { available: false, reason: 'Admin role required' })
  assert.deepEqual(statusAfterError(new Error('')), { available: false, reason: 'Could not check publishing' })
  assert.deepEqual(statusAfterError(undefined), { available: false, reason: 'Could not check publishing' })
})
