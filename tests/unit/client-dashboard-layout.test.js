// client/src/lib/dashboardLayout.js + client/src/config/dashboardWidgets.js: core cards and plugin
// widgets as one registry (keyed core:<id> / <plugin>:<id>), merged with the owner's saved layout into
// the list the dashboard renders, plus the edit operations (move, resize, hide) and what gets saved.
// client/src/lib/pluginComponent.js: how a widget's component name is found in a plugin's client module.
const test = require('node:test')
const assert = require('node:assert/strict')

const loadLayout = () => import('../../client/src/lib/dashboardLayout.js')
const loadCore = () => import('../../client/src/config/dashboardWidgets.js')
const loadResolver = () => import('../../client/src/lib/pluginComponent.js')

const CORE = [
  { id: 'hero', title: 'Welcome', defaultSize: 'lg' },
  { id: 'services', title: 'Service status', defaultSize: 'lg' },
  { id: 'tips', title: 'Getting started', defaultSize: 'sm' }
]

// loadedPlugins as GET /api/plugins serves them
const PLUGINS = [
  { name: 'void-plugin-ascii', mountPath: '/ascii', widgets: [] },
  {
    name: 'void-plugin-mud',
    mountPath: '/mud',
    widgets: [{ id: 'summary', title: 'MUD', component: 'MudSummaryWidget', defaultSize: 'md', description: 'Latest game' }]
  },
  { name: 'void-plugin-old', mountPath: '/old' } // predates widgets
]

const keys = items => items.map(i => i.key)

test('the registry lists core widgets first, then each plugin\'s, with keys and sources', async () => {
  const { buildRegistry } = await loadLayout()
  const registry = buildRegistry(CORE, PLUGINS)
  assert.deepEqual(keys(registry), ['core:hero', 'core:services', 'core:tips', 'void-plugin-mud:summary'])
  assert.deepEqual(registry[0], { key: 'core:hero', source: 'core', id: 'hero', title: 'Welcome', defaultSize: 'lg', description: '' })
  assert.deepEqual(registry[3], {
    key: 'void-plugin-mud:summary',
    source: 'plugin',
    id: 'summary',
    title: 'MUD',
    defaultSize: 'md',
    description: 'Latest game',
    plugin: PLUGINS[1],
    component: 'MudSummaryWidget'
  })
})

test('with no saved layout every widget shows at its default size, in registry order', async () => {
  const { buildRegistry, mergeLayout } = await loadLayout()
  const items = mergeLayout(null, buildRegistry(CORE, PLUGINS))
  assert.deepEqual(items.map(i => [i.key, i.size, i.hidden]), [
    ['core:hero', 'lg', false],
    ['core:services', 'lg', false],
    ['core:tips', 'sm', false],
    ['void-plugin-mud:summary', 'md', false]
  ])
  assert.equal(items[3].widget.component, 'MudSummaryWidget')
})

test('a saved layout sets order, size and hidden; unknown keys are ignored; new widgets go last', async () => {
  const { buildRegistry, mergeLayout, visibleItems } = await loadLayout()
  const saved = {
    widgets: [
      { key: 'void-plugin-mud:summary', size: 'lg', hidden: false },
      { key: 'void-plugin-gone:x', size: 'sm', hidden: false },
      { key: 'core:tips', size: 'md', hidden: true },
      { key: 'core:tips', size: 'sm', hidden: false }, // a duplicate: the first wins
      { key: 'core:hero', size: 'bogus', hidden: false } // a bad size falls back to the default
    ]
  }
  const items = mergeLayout(saved, buildRegistry(CORE, PLUGINS))
  assert.deepEqual(items.map(i => [i.key, i.size, i.hidden]), [
    ['void-plugin-mud:summary', 'lg', false],
    ['core:tips', 'md', true],
    ['core:hero', 'lg', false],
    ['core:services', 'lg', false]
  ])
  assert.deepEqual(keys(visibleItems(items)), ['void-plugin-mud:summary', 'core:hero', 'core:services'])
})

test('a garbage saved layout reads as none', async () => {
  const { buildRegistry, mergeLayout } = await loadLayout()
  const registry = buildRegistry(CORE, [])
  for (const saved of [undefined, 'x', { widgets: 'nope' }, { widgets: [null, 7, { size: 'sm' }] }]) {
    assert.deepEqual(keys(mergeLayout(saved, registry)), ['core:hero', 'core:services', 'core:tips'])
  }
})

test('moveItem reorders without mutating; out-of-range moves change nothing', async () => {
  const { buildRegistry, mergeLayout, moveItem } = await loadLayout()
  const items = mergeLayout(null, buildRegistry(CORE, []))
  assert.deepEqual(keys(moveItem(items, 0, 2)), ['core:services', 'core:tips', 'core:hero'])
  assert.deepEqual(keys(moveItem(items, 2, 0)), ['core:tips', 'core:hero', 'core:services'])
  assert.deepEqual(keys(moveItem(items, 1, 1)), keys(items))
  assert.equal(moveItem(items, 0, 3), items)
  assert.equal(moveItem(items, -1, 0), items)
  assert.deepEqual(keys(items), ['core:hero', 'core:services', 'core:tips'], 'input untouched')
})

test('updateItem changes one widget\'s size or visibility; bad sizes are refused', async () => {
  const { buildRegistry, mergeLayout, updateItem } = await loadLayout()
  const items = mergeLayout(null, buildRegistry(CORE, []))
  const resized = updateItem(items, 'core:tips', { size: 'lg' })
  assert.equal(resized[2].size, 'lg')
  assert.equal(items[2].size, 'sm', 'input untouched')
  assert.equal(updateItem(items, 'core:hero', { hidden: true })[0].hidden, true)
  assert.equal(updateItem(items, 'core:hero', { size: 'xl' }), items)
})

test('toSavedLayout keeps entries of widgets not loaded now (a disabled plugin) after the known ones', async () => {
  const { buildRegistry, mergeLayout, toSavedLayout, MAX_LAYOUT_WIDGETS } = await loadLayout()
  const saved = { widgets: [{ key: 'void-plugin-gone:x', size: 'sm', hidden: false }, { key: 'core:tips', size: 'md', hidden: true }] }
  const items = mergeLayout(saved, buildRegistry(CORE, []))
  assert.deepEqual(toSavedLayout(items, saved), {
    widgets: [
      { key: 'core:tips', size: 'md', hidden: true },
      { key: 'core:hero', size: 'lg', hidden: false },
      { key: 'core:services', size: 'lg', hidden: false },
      { key: 'void-plugin-gone:x', size: 'sm', hidden: false }
    ]
  })
  const many = { widgets: Array.from({ length: 150 }, (_, i) => ({ key: `void-plugin-p${i}:w`, size: 'sm', hidden: false })) }
  assert.equal(toSavedLayout(items, many).widgets.length, MAX_LAYOUT_WIDGETS)
  assert.deepEqual(keys(toSavedLayout(items, many).widgets.slice(0, 3)), ['core:tips', 'core:hero', 'core:services'])
})

test('core widgets: unique ids, valid sizes, titles', async () => {
  const { CORE_WIDGETS } = await loadCore()
  const { WIDGET_SIZES } = await loadLayout()
  const ids = CORE_WIDGETS.map(w => w.id)
  assert.ok(ids.length >= 4)
  assert.equal(new Set(ids).size, ids.length)
  for (const w of CORE_WIDGETS) {
    assert.match(w.id, /^[a-z0-9][a-z0-9-]{0,63}$/)
    assert.ok(WIDGET_SIZES.includes(w.defaultSize), w.id)
    assert.ok(w.title.length > 0)
  }
})

test('findPluginComponent finds a componentMap loader first, then a direct function export', async () => {
  const { findPluginComponent } = await loadResolver()
  const load = () => Promise.resolve({ default: () => null })
  const Direct = () => null
  const mod = { componentMap: { Widget: load }, Direct, routes: [], notAFunction: 'x' }
  assert.deepEqual(findPluginComponent(mod, 'Widget'), { load })
  assert.deepEqual(findPluginComponent(mod, 'Direct'), { component: Direct })
  assert.equal(findPluginComponent(mod, 'notAFunction'), null)
  assert.equal(findPluginComponent(mod, 'Missing'), null)
  assert.equal(findPluginComponent(mod, 'constructor'), null, 'inherited properties are not components')
  assert.equal(findPluginComponent({ componentMap: {} }, 'toString'), null)
  assert.equal(findPluginComponent(undefined, 'Widget'), null)
})
