// client/src/components/memories/recordState.js: what MemoryInboxPanel shows and sends for a record item (the
// import form's CID, the correction's text diff, the fields under the text).
const test = require('node:test')
const assert = require('node:assert/strict')

const load = () => import('../../client/src/components/memories/recordState.js')

test('the import form sends the trimmed CID and nothing for an empty or blank field', async () => {
  const { importCidOf } = await load()
  assert.equal(importCidOf('  bafkreiabc \n'), 'bafkreiabc')
  assert.equal(importCidOf(''), null)
  assert.equal(importCidOf('   '), null)
  assert.equal(importCidOf(undefined), null)
})

test('a correction shows no text diff when the text, trimmed, is what the memory has now', async () => {
  const { correctionLines } = await load()
  assert.deepEqual(correctionLines('The loom holds.', 'The loom holds.'), [])
  assert.deepEqual(correctionLines('The loom holds.', '  The loom holds.\n'), [])
  assert.deepEqual(correctionLines(undefined, ''), [])
})

test('a correction with other text shows the line diff of the trimmed text', async () => {
  const { correctionLines } = await load()
  assert.deepEqual(correctionLines('a\nb', '\n a\nc \n'), [
    { type: 'same', text: 'a' },
    { type: 'del', text: 'b' },
    { type: 'add', text: 'c' }
  ])
  assert.deepEqual(correctionLines('a\nb', 'a\nc'), [
    { type: 'same', text: 'a' },
    { type: 'del', text: 'b' },
    { type: 'add', text: 'c' }
  ])
  assert.deepEqual(correctionLines(undefined, 'new'), [{ type: 'del', text: '' }, { type: 'add', text: 'new' }])
})

test('a record item shows its context only when it has one, then tags and importance as text', async () => {
  const { recordFields } = await load()
  assert.deepEqual(recordFields({ context: 'Said at the loom', tags: ['b', 'a'], importance: 0.7 }), [
    { key: 'context', label: 'Context', text: 'Said at the loom' },
    { key: 'tags', label: 'Tags', text: 'b, a' },
    { key: 'importance', label: 'Importance', text: '0.7' }
  ])
  assert.deepEqual(recordFields({ context: '', tags: [], importance: 0 }), [
    { key: 'tags', label: 'Tags', text: '(none)' },
    { key: 'importance', label: 'Importance', text: '0' }
  ])
})
