// client/src/components/memories/recordState.js: which published-record control a memory row shows.
const test = require('node:test')
const assert = require('node:assert/strict')

const load = () => import('../../client/src/components/memories/recordState.js')
const ON = { available: true, reason: null }
const OFF = { available: false, reason: 'The IPFS feature is off, so records cannot be stored.' }

test('a published memory shows its record head', async () => {
  const { recordState } = await load()
  assert.deepEqual(recordState({ record: { root: 'bafkreiroot', head: 'bafkreihead' } }, ON), { kind: 'published', cid: 'bafkreihead', edited: false, shared: true, canPatch: false })
})

test('an edited, shared memory can be patched while publishing is available', async () => {
  const { recordState } = await load()
  const memory = { record: { root: 'r', head: 'h', edited: true } }
  assert.deepEqual(recordState(memory, ON), { kind: 'published', cid: 'h', edited: true, shared: true, canPatch: true })
  assert.equal(recordState(memory, OFF).canPatch, false)
  assert.equal(recordState(memory, null).canPatch, false)
})

test('an edited memory that is no longer shared cannot be patched', async () => {
  const { recordState } = await load()
  const state = recordState({ scope: 'space:home', record: { root: 'r', head: 'h', edited: true } }, ON)
  assert.deepEqual(state, { kind: 'published', cid: 'h', edited: true, shared: false, canPatch: false })
})

test('a withdrawn record beats edited and published', async () => {
  const { recordState } = await load()
  const record = { root: 'r', head: 'h', edited: true, withdrawnAt: '2026-12-01T10:00:00.000Z' }
  assert.deepEqual(recordState({ record }, ON), { kind: 'withdrawn', cid: 'h', at: '2026-12-01T10:00:00.000Z', canRepublish: true })
})

test('a withdrawn own record can be published again only while shared and publishing is available', async () => {
  const { recordState } = await load()
  const memory = { scope: 'shared', record: { root: 'r', head: 'h', withdrawnAt: '2026-12-01T10:00:00.000Z' } }
  assert.equal(recordState(memory, ON).canRepublish, true)
  assert.equal(recordState(memory, OFF).canRepublish, false)
  assert.equal(recordState(memory, null).canRepublish, false)
  assert.equal(recordState({ ...memory, scope: 'space:home' }, ON).canRepublish, false)
  assert.equal(recordState({ record: { ...memory.record, imported: true } }, ON).canRepublish, undefined)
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

const AUTHOR = 'abcdef0123456789abcdef0123456789'

test('an imported memory shows its author and never offers a patch, even when edited', async () => {
  const { recordState } = await load()
  const record = { root: 'r', head: 'h', author: AUTHOR, imported: true, edited: true }
  assert.deepEqual(recordState({ record }, ON), { kind: 'imported', cid: 'h', author: AUTHOR })
  assert.deepEqual(recordState({ record: { ...record, edited: false } }, null), { kind: 'imported', cid: 'h', author: AUTHOR })
})

test('an imported memory whose record was withdrawn offers Keep anyway until it is kept', async () => {
  const { recordState } = await load()
  const record = { root: 'r', head: 'h', author: AUTHOR, imported: true, withdrawnAt: '2026-12-01T10:00:00.000Z' }
  assert.deepEqual(recordState({ record }, ON), { kind: 'imported-withdrawn', cid: 'h', at: '2026-12-01T10:00:00.000Z', kept: false })
  assert.deepEqual(recordState({ record: { ...record, kept: true } }, ON), { kind: 'imported-withdrawn', cid: 'h', at: '2026-12-01T10:00:00.000Z', kept: true })
})

test('a record that is not imported keeps the own states', async () => {
  const { recordState } = await load()
  assert.equal(recordState({ record: { root: 'r', head: 'h', imported: false, withdrawnAt: 'x' } }, ON).kind, 'withdrawn')
})

test('the short author is the first 8 characters and an ellipsis', async () => {
  const { shortAuthor } = await load()
  assert.equal(shortAuthor(AUTHOR), 'abcdef01…')
  assert.equal(shortAuthor('abc'), 'abc…')
  assert.equal(shortAuthor(undefined), '…')
})

test('a memory with the record source never offers Publish, even without its record pointers', async () => {
  const { recordState } = await load()
  assert.deepEqual(recordState({ source: 'record', scope: 'shared' }, ON), { kind: 'none' })
  assert.deepEqual(recordState({ source: 'record', scope: 'shared', legacyPin: 'bafkreipin' }, ON), { kind: 'none' })
  assert.deepEqual(recordState({ source: 'manual', scope: 'shared' }, ON), { kind: 'publish', disabled: false })
})

test('a correction lists each reviewed field that differs from what the memory has now, as plain values', async () => {
  const { correctionChanges } = await load()
  const previous = { text: 'old', context: 'Before', category: 'void', tags: ['a', 'b'], importance: 0.5 }
  const now = { context: 'After', category: 'social', tags: ['a', 'b'], importance: 1 }
  assert.deepEqual(correctionChanges(previous, now), [
    { field: 'Context', was: 'Before', now: 'After' },
    { field: 'Category', was: 'void', now: 'social' },
    { field: 'Importance', was: '0.5', now: '1' }
  ])
  assert.deepEqual(correctionChanges(previous, { context: '', category: 'void', tags: [], importance: 0.5 }), [
    { field: 'Context', was: 'Before', now: '(none)' },
    { field: 'Tags', was: 'a, b', now: '(none)' }
  ])
  assert.deepEqual(correctionChanges({ text: 'only the text is known' }, now), [], 'an item held before the fields were kept shows none')
  assert.deepEqual(correctionChanges(undefined, now), [])
})
