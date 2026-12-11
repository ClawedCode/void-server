// client/src/components/ui/keyNav.js: roving-index key handling for Tabs and the select listboxes.
const test = require('node:test')
const assert = require('node:assert/strict')

const load = () => import('../../client/src/components/ui/keyNav.js')

test('horizontal tabs: arrows move and wrap, Home/End jump, other keys are ignored', async () => {
  const { nextTabIndex } = await load()
  assert.equal(nextTabIndex('ArrowRight', 0, 3), 1)
  assert.equal(nextTabIndex('ArrowRight', 2, 3), 0)
  assert.equal(nextTabIndex('ArrowLeft', 0, 3), 2)
  assert.equal(nextTabIndex('Home', 2, 3), 0)
  assert.equal(nextTabIndex('End', 0, 3), 2)
  assert.equal(nextTabIndex('ArrowDown', 0, 3), null, 'vertical keys do nothing on a horizontal tablist')
  assert.equal(nextTabIndex('Enter', 0, 3), null)
  assert.equal(nextTabIndex('a', 0, 3), null)
})

test('vertical tabs use Up/Down', async () => {
  const { nextTabIndex } = await load()
  assert.equal(nextTabIndex('ArrowDown', 0, 3, { orientation: 'vertical' }), 1)
  assert.equal(nextTabIndex('ArrowUp', 0, 3, { orientation: 'vertical' }), 2)
  assert.equal(nextTabIndex('ArrowRight', 0, 3, { orientation: 'vertical' }), null)
})

test('disabled tabs are skipped; all disabled stays put', async () => {
  const { nextTabIndex } = await load()
  const isDisabled = i => i === 1
  assert.equal(nextTabIndex('ArrowRight', 0, 3, { isDisabled }), 2)
  assert.equal(nextTabIndex('ArrowLeft', 2, 3, { isDisabled }), 0)
  assert.equal(nextTabIndex('Home', 2, 3, { isDisabled: i => i === 0 }), 1)
  assert.equal(nextTabIndex('End', 0, 3, { isDisabled: i => i === 2 }), 1)
  assert.equal(nextTabIndex('ArrowRight', 0, 3, { isDisabled: () => true }), 0)
  assert.equal(nextTabIndex('ArrowRight', 0, 0), null, 'no tabs')
})

test('listbox movement does not wrap and starts from the ends when nothing is active', async () => {
  const { nextOptionIndex } = await load()
  assert.equal(nextOptionIndex('ArrowDown', 0, 3), 1)
  assert.equal(nextOptionIndex('ArrowDown', 2, 3), 2)
  assert.equal(nextOptionIndex('ArrowUp', 0, 3), 0)
  assert.equal(nextOptionIndex('ArrowDown', -1, 3), 0)
  assert.equal(nextOptionIndex('ArrowUp', -1, 3), 2)
  assert.equal(nextOptionIndex('Home', 2, 3), 0)
  assert.equal(nextOptionIndex('End', 0, 3), 2)
  assert.equal(nextOptionIndex('PageDown', 0, 3), null)
  assert.equal(nextOptionIndex('ArrowDown', 0, 3, { isDisabled: i => i === 1 }), 2)
  assert.equal(nextOptionIndex('ArrowDown', 0, 3, { isDisabled: i => i > 0 }), 0)
})

test('typeahead finds the next label starting with the typed text, after the active one', async () => {
  const { typeaheadIndex } = await load()
  const labels = ['Apple', 'Banana', 'Avocado', 'Cherry']
  assert.equal(typeaheadIndex(labels, 'a', 0), 2)
  assert.equal(typeaheadIndex(labels, 'a', 2), 0)
  assert.equal(typeaheadIndex(labels, 'ch', -1), 3)
  assert.equal(typeaheadIndex(labels, 'z', 0), null)
})
