// client/src/components/memories/memoryForm.js: the memory editor's starting form and tag adding.
const test = require('node:test')
const assert = require('node:assert/strict')

const load = () => import('../../client/src/components/memories/memoryForm.js')
const FIELDS = ['category', 'content', 'importance', 'scope', 'stage', 'tags', 'type']

test('memoryForm for a new memory uses the defaults and the given scope', async () => {
  const { memoryForm } = await load()
  assert.deepEqual(memoryForm(null, 'space:work'), {
    content: { text: '', context: '', impact: '', significance: 'normal' },
    category: 'emergence',
    stage: 1,
    importance: 0.5,
    tags: [],
    type: 'observation',
    scope: 'space:work'
  })
  assert.equal(memoryForm(null, '').scope, 'shared')
  assert.equal(memoryForm(null).scope, 'shared')
})

test('memoryForm for an existing memory holds only the editable fields', async () => {
  const { memoryForm } = await load()
  const memory = {
    id: 'm1',
    timestamp: '2026-01-01',
    embedding: [0.1, 0.2],
    source: 'chat',
    content: { text: 'hi', context: 'c', impact: '', significance: 'high' },
    category: 'social',
    stage: 3,
    importance: 0.9,
    tags: ['a'],
    type: 'event',
    scope: 'person:ana'
  }
  const form = memoryForm(memory, 'shared')
  assert.deepEqual(Object.keys(form).sort(), FIELDS)
  assert.equal(form.scope, 'person:ana')
  assert.equal(form.stage, 3)
  assert.deepEqual(form.content, memory.content)
  // Missing fields fall back to the defaults; no scope means shared
  assert.deepEqual(memoryForm({ id: 'm2' }), { ...memoryForm(null), scope: 'shared' })
})

test('addTag appends a new, non-empty tag and returns the same array otherwise', async () => {
  const { addTag } = await load()
  const tags = ['a']
  assert.deepEqual(addTag(tags, 'b'), ['a', 'b'])
  assert.equal(addTag(tags, 'a'), tags)
  assert.equal(addTag(tags, ''), tags)
})

test('formContent reads both content shapes: an object with text, or a plain string', async () => {
  const { formContent, memoryForm } = await load()
  const empty = { text: '', context: '', impact: '', significance: 'normal' }
  assert.deepEqual(formContent('remember this'), { ...empty, text: 'remember this' })
  assert.deepEqual(formContent({ text: 'hi', context: 'c' }), { ...empty, text: 'hi', context: 'c' })
  assert.deepEqual(formContent(undefined), empty)
  assert.deepEqual(formContent(null), empty)
  // The editor opens a string-content memory with its text in the content box
  assert.equal(memoryForm({ id: 'old', content: 'from an older server' }).content.text, 'from an older server')
})

test('memoryBody sends content for a new memory or an edited one, and leaves it out when unchanged', async () => {
  const { memoryBody, memoryForm } = await load()
  const fresh = memoryForm(null)
  assert.equal(memoryBody(fresh, null), fresh)

  for (const content of ['plain text', { text: 'object text', context: 'c', impact: '', significance: 'high' }, { text: 'partial' }]) {
    const memory = { id: 'm1', content, tags: ['a'] }
    const form = memoryForm(memory)

    // Untouched content (in either shape) is left out, so the stored content is not rewritten
    const untouched = memoryBody({ ...form, tags: ['a', 'b'] }, memory)
    assert.equal('content' in untouched, false, JSON.stringify(content))
    assert.deepEqual(untouched.tags, ['a', 'b'])

    // An edit to the text or context sends the whole content object
    const edited = memoryBody({ ...form, content: { ...form.content, text: 'changed' } }, memory)
    assert.deepEqual(edited.content, { ...form.content, text: 'changed' })
    assert.equal(memoryBody({ ...form, content: { ...form.content, context: 'new' } }, memory).content.context, 'new')
  }
})
