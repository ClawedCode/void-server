// client/src/components/memories/categoryColors.js: memory category colors come from theme variables,
// with --color-category-other for categories the theme does not list.
const test = require('node:test')
const assert = require('node:assert/strict')

const load = () => import('../../client/src/components/memories/categoryColors.js')

test('categoryColor and categoryTint use the category variable, or the fallback', async () => {
  const { categoryColor, categoryTint } = await load()
  assert.equal(categoryColor('void'), 'var(--color-category-void)')
  assert.equal(categoryColor('not-a-category'), 'var(--color-category-other)')
  assert.equal(categoryColor(undefined), 'var(--color-category-other)')
  assert.equal(categoryTint('glitch', 20), 'color-mix(in srgb, var(--color-category-glitch) 20%, transparent)')
})

test('resolvedCategoryColor reads a resolved theme color object', async () => {
  const { resolvedCategoryColor } = await load()
  const colors = { categoryQuantum: '#10b981', categoryOther: '#6b7280' }
  assert.equal(resolvedCategoryColor(colors, 'quantum'), '#10b981')
  assert.equal(resolvedCategoryColor(colors, 'unknown'), '#6b7280')
})

test('every theme gives every category a distinct color', async () => {
  const { themes, MEMORY_CATEGORIES, categoryKey } = await import('../../client/src/theme/themes.js')
  for (const [name, theme] of Object.entries(themes)) {
    const values = [...MEMORY_CATEGORIES, 'other'].map(c => theme[categoryKey(c)].toLowerCase())
    assert.equal(new Set(values).size, values.length, `${name} repeats a category color`)
  }
})
