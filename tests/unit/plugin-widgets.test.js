// Plugin manifest "widgets": dashboard widgets a plugin contributes. The loader keeps only well-formed
// entries ({ id, title, component, defaultSize, description? }), logs the rest, and serves them with the
// loaded plugin in GET /api/plugins (loadedPlugins). A plugin disabled since boot serves none.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const express = require('express')
const { loadPlugins, normalizeWidgets, publicPlugins } = require('../../server/plugin-loader')

test('well-formed widgets pass through, description optional', () => {
  const { widgets, rejected } = normalizeWidgets([
    { id: 'summary', title: ' Summary ', component: 'SummaryWidget', defaultSize: 'md', description: 'Latest game' },
    { id: 'stats-2', title: 'Stats', component: 'StatsWidget', defaultSize: 'sm' }
  ])
  assert.deepEqual(widgets, [
    { id: 'summary', title: 'Summary', component: 'SummaryWidget', defaultSize: 'md', description: 'Latest game' },
    { id: 'stats-2', title: 'Stats', component: 'StatsWidget', defaultSize: 'sm' }
  ])
  assert.deepEqual(rejected, [])
})

test('malformed widgets are dropped with a reason, the rest kept', () => {
  const { widgets, rejected } = normalizeWidgets([
    { id: 'ok', title: 'Fine', component: 'Fine', defaultSize: 'lg' },
    { id: 'ok', title: 'Duplicate', component: 'Dup', defaultSize: 'sm' },
    { id: 'Bad Id', title: 'x', component: 'X', defaultSize: 'sm' },
    { id: 'notitle', component: 'X', defaultSize: 'sm' },
    { id: 'longtitle', title: 'x'.repeat(81), component: 'X', defaultSize: 'sm' },
    { id: 'traversal', title: 'x', component: '../../server/index', defaultSize: 'sm' },
    { id: 'slashed', title: 'x', component: 'pages/Widget', defaultSize: 'sm' },
    { id: 'proto', title: 'x', component: '__proto__', defaultSize: 'sm' },
    { id: 'nocomp', title: 'x', defaultSize: 'sm' },
    { id: 'size', title: 'x', component: 'X', defaultSize: 'xl' },
    { id: 'nosize', title: 'x', component: 'X' },
    { id: 'desc', title: 'x', component: 'X', defaultSize: 'sm', description: 'd'.repeat(201) },
    { id: 'extra', title: 'x', component: 'X', defaultSize: 'sm', onLoad: 'alert(1)' },
    'not an object',
    null
  ])
  assert.deepEqual(widgets.map(w => w.id), ['ok'])
  assert.equal(rejected.length, 14)
  assert.ok(rejected.some(r => r.includes('duplicate id ok')))
  assert.ok(rejected.some(r => r.startsWith('traversal:')))
})

test('at most 10 widgets per plugin; a non-array is no widgets', () => {
  const many = Array.from({ length: 12 }, (_, i) => ({ id: `w${i}`, title: `W${i}`, component: 'W', defaultSize: 'sm' }))
  const { widgets, rejected } = normalizeWidgets(many)
  assert.equal(widgets.length, 10)
  assert.equal(rejected.length, 2)
  assert.deepEqual(normalizeWidgets(undefined), { widgets: [], rejected: [] })
  assert.deepEqual(normalizeWidgets({ id: 'x' }), { widgets: [], rejected: ['widgets must be an array'] })
})

const writePlugin = (dir, name, manifest) => {
  const pluginDir = path.join(dir, name)
  fs.mkdirSync(pluginDir, { recursive: true })
  fs.writeFileSync(path.join(pluginDir, 'manifest.json'), JSON.stringify({ name, ...manifest }))
  fs.writeFileSync(path.join(pluginDir, 'index.js'), 'module.exports = () => {}')
}

test('loadPlugins serves normalized widgets; invalid ones warn without failing the plugin', async (t) => {
  const lines = []
  for (const method of ['log', 'warn', 'error']) t.mock.method(console, method, (...args) => lines.push(args.join(' ')))
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-widgets-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const pluginsDir = path.join(dir, 'plugins')
  writePlugin(pluginsDir, 'void-plugin-cards', {
    client: { entry: 'client/index.jsx' },
    widgets: [
      { id: 'summary', title: 'Summary', component: 'SummaryWidget', defaultSize: 'md' },
      { id: 'bad', title: 'Bad', component: '../x', defaultSize: 'md' }
    ]
  })
  // Widgets need a client entry to resolve their component from
  writePlugin(pluginsDir, 'void-plugin-headless', {
    widgets: [{ id: 'w', title: 'W', component: 'W', defaultSize: 'sm' }]
  })
  writePlugin(pluginsDir, 'void-plugin-plain', {})

  const loaded = await loadPlugins(express(), {
    dataRoot: path.join(dir, 'data'),
    pluginDirs: [pluginsDir],
    pluginConfig: {},
    express,
    incidents: { report: async () => {}, resolve: async () => {} }
  })
  const byName = Object.fromEntries(loaded.map(p => [p.name, p]))

  assert.deepEqual(byName['void-plugin-cards'].widgets, [{ id: 'summary', title: 'Summary', component: 'SummaryWidget', defaultSize: 'md' }])
  assert.deepEqual(byName['void-plugin-headless'].widgets, [])
  assert.deepEqual(byName['void-plugin-plain'].widgets, [])
  assert.ok(lines.some(l => l.includes('void-plugin-cards') && l.includes('invalid widgets') && l.includes('bad')))
  assert.ok(lines.some(l => l.includes('void-plugin-headless') && l.includes('client entry')))
})

test('publicPlugins drops the widgets of a plugin disabled since it loaded', () => {
  const loaded = [
    { name: 'void-plugin-on', mountPath: '/on', widgets: [{ id: 'a' }], walkthroughsDir: '/abs/path' },
    { name: 'void-plugin-off', mountPath: '/off', widgets: [{ id: 'b' }] }
  ]
  const result = publicPlugins(loaded, { isEnabled: name => name !== 'void-plugin-off' })
  assert.deepEqual(result, [
    { name: 'void-plugin-on', mountPath: '/on', widgets: [{ id: 'a' }] },
    { name: 'void-plugin-off', mountPath: '/off', widgets: [] }
  ])
})
