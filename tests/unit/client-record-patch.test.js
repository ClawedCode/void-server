// client/src/components/memories/recordPatch.js: the patch editor of an own record no memory points at.
const test = require('node:test')
const assert = require('node:assert/strict')

const load = () => import('../../client/src/components/memories/recordPatch.js')

const CURRENT = { text: 'The loom holds.', context: 'At the loom', category: 'emergence', tags: ['a', 'b'], importance: 0.5, stage: 1, timestamp: '2026-12-10T00:00:00.000Z' }

test('the form starts from the current version', async () => {
  const { patchFormOf } = await load()
  assert.deepEqual(patchFormOf(CURRENT), { text: 'The loom holds.', context: 'At the loom', category: 'emergence', tags: 'a, b', importance: '0.5' })
  assert.deepEqual(patchFormOf(null), { text: '', context: '', category: '', tags: '', importance: '' })
})

test('an untouched form has nothing to send', async () => {
  const { patchFormOf, patchFieldsOf } = await load()
  assert.deepEqual(patchFieldsOf(CURRENT, patchFormOf(CURRENT)), { memory: null, problem: 'Nothing has changed from the current version.' })
  // Whitespace and tag order are not changes
  assert.equal(patchFieldsOf(CURRENT, { ...patchFormOf(CURRENT), text: ' The loom holds.\n', tags: 'b , a, a' }).memory, null)
})

test('only the changed fields are sent, tags as a sorted list without duplicates', async () => {
  const { patchFormOf, patchFieldsOf } = await load()
  const form = { ...patchFormOf(CURRENT), text: 'The loom still holds.', tags: 'c, a, c', importance: '0.9' }
  assert.deepEqual(patchFieldsOf(CURRENT, form), { memory: { text: 'The loom still holds.', importance: 0.9, tags: ['a', 'c'] }, problem: null })
  assert.deepEqual(patchFieldsOf(CURRENT, { ...patchFormOf(CURRENT), context: '', tags: '' }).memory, { context: '', tags: [] })
})

test('an invalid form names the problem', async () => {
  const { patchFormOf, patchFieldsOf } = await load()
  const base = patchFormOf(CURRENT)
  const problem = (form) => patchFieldsOf(CURRENT, { ...base, ...form }).problem
  assert.match(problem({ text: '   ' }), /text cannot be empty/)
  assert.match(problem({ text: 'x'.repeat(4001) }), /at most 4000/)
  assert.match(problem({ context: 'x'.repeat(1001) }), /context can be at most 1000/)
  assert.match(problem({ category: 'Not A Label' }), /lowercase label/)
  assert.match(problem({ tags: Array.from({ length: 21 }, (_, i) => `t${i}`).join(',') }), /At most 20 tags/)
  assert.match(problem({ tags: 'x'.repeat(51) }), /at most 50 characters/)
  assert.match(problem({ importance: '' }), /from 0 to 1/)
  assert.match(problem({ importance: '1.5' }), /from 0 to 1/)
  assert.match(problem({ importance: 'high' }), /from 0 to 1/)
})
