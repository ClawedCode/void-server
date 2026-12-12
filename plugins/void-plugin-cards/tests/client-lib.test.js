// Pure helpers of the Cards page: the sample text each template starts with is a valid card for the server.
const test = require('node:test')
const assert = require('node:assert/strict')
const { TEMPLATES, validateCard } = require('../server/templates')

const load = () => import('../client/lib/cards.js')

test('every template has sample text that passes the server check, with exactly its fields', async () => {
  const { SAMPLES, samplesFor } = await load()
  assert.deepEqual(Object.keys(SAMPLES), Object.keys(TEMPLATES))
  for (const [id, template] of Object.entries(TEMPLATES)) {
    const fields = samplesFor(id)
    assert.deepEqual(Object.keys(fields), template.fields.map(f => f.key), id)
    assert.doesNotThrow(() => validateCard({ template: id, fields }), id)
  }
  assert.deepEqual(samplesFor('unknown'), {})
})

test('renderLabel names the template, theme and size; previewScale fits the card to its frame', async () => {
  const { renderLabel, previewScale } = await load()
  assert.equal(renderLabel({ template: 'quote', theme: 'dark', size: 'portrait' }), 'quote · dark · portrait')
  assert.equal(previewScale(540, 1080), 0.5)
  assert.equal(previewScale(2000, 1080), 1)
  assert.equal(previewScale(0, 1080), 0)
})
