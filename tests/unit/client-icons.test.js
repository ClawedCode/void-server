// client/src/lib/icons.js: lucide icons by name for the sidebar, palette, icon picker and plugin
// manager, with a static set and a per-icon lazy fallback instead of the whole icon set.
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')

// A fresh module per test: the resolver caches what it has loaded.
let fresh = 0
const loadIcons = () => import(`../../client/src/lib/icons.js?fresh=${fresh++}`)
// lucide-react as client/src resolves it under node (the static icons' identity).
const loadLucide = () => import(require.resolve('lucide-react', { paths: [path.join(__dirname, '../../client/src')] }))

test('static icons resolve without loading, by kebab-case, PascalCase or export alias', async () => {
  const { getIcon } = await loadIcons()
  const { Home, Box, FileText } = await loadLucide()
  assert.equal(getIcon('home'), Home)
  assert.equal(getIcon('Home'), Home)
  assert.equal(getIcon('HomeIcon'), Home)
  assert.equal(getIcon('LucideHome'), Home)
  assert.equal(getIcon('file-text'), FileText)
  assert.equal(getIcon(undefined), Box)
  assert.equal(getIcon(''), Box)
  assert.equal(getIcon('rocket'), undefined, 'outside the static set it has to be loaded')
})

test('registerIcons adds statically imported icons', async () => {
  const { getIcon, registerIcons } = await loadIcons()
  const { RocketIcon, Rocket } = await loadLucide()
  registerIcons({ RocketIcon })
  assert.equal(getIcon('rocket'), Rocket)
})

test('loadIcon loads one icon through the dynamic import map and remembers it', async () => {
  const { getIcon, loadIcon } = await loadIcons()
  const Rocket = () => null
  const loaded = []
  let mapLoads = 0
  const importMap = async () => {
    mapLoads++
    return { rocket: async () => { loaded.push('rocket'); return { default: Rocket } } }
  }
  const [a, b] = await Promise.all([loadIcon('rocket', importMap), loadIcon('Rocket', importMap)])
  assert.equal(a, Rocket)
  assert.equal(b, Rocket)
  assert.deepEqual(loaded, ['rocket'], 'concurrent requests share one load')
  assert.equal(getIcon('rocket'), Rocket)
  await loadIcon('rocket', importMap)
  assert.equal(mapLoads, 1)
})

test('a name lucide does not know resolves to Box and is remembered', async () => {
  const { getIcon, loadIcon } = await loadIcons()
  const { Box } = await loadLucide()
  assert.equal(await loadIcon('no-such-icon', async () => ({})), Box)
  assert.equal(getIcon('no-such-icon'), Box)
})

test('a failed load shows Box but is retried on the next use', async () => {
  const { getIcon, loadIcon } = await loadIcons()
  const { Box } = await loadLucide()
  const Rocket = () => null
  assert.equal(await loadIcon('rocket', async () => { throw new Error('Failed to fetch dynamically imported module') }), Box)
  assert.equal(getIcon('rocket'), undefined)
  assert.equal(await loadIcon('rocket', async () => ({ rocket: async () => ({ default: Rocket }) })), Rocket)
})

test('every icon lucide-react exports still resolves by its name', async () => {
  const { loadIcon, kebabToPascal } = await loadIcons()
  const lucide = await loadLucide()
  const { default: importMap } = await import('../../client/node_modules/lucide-react/dynamicIconImports.mjs')
  const loadable = new Set(Object.keys(importMap).map(kebabToPascal))
  const names = Object.keys(lucide).filter(name => /^[A-Z]/.test(name) && name !== 'Icon')
  assert.ok(names.length > 1000)
  const unresolved = names.filter(name => !loadable.has(name.replace(/^Lucide/, '').replace(/(?<=.)Icon$/, '')))
  assert.deepEqual(unresolved, [])
  // Real loads, each one module import (lucide's ESM build, so compare by name).
  for (const [name, icon] of [['rocket', 'Rocket'], ['bar-chart-3', 'ChartColumn'], ['Settings2', 'Settings2'], ['LucideSkull', 'Skull'], ['SwordsIcon', 'Swords']]) {
    assert.equal((await loadIcon(name)).render.displayName, icon, name)
  }
})

const loadLucideNames = async () =>
  Object.keys((await import('../../client/node_modules/lucide-react/dynamicIconImports.mjs')).default)

test('every icon picker value is a lucide icon, listed once and imported statically', async () => {
  const { getIcon, registerIcons } = await loadIcons()
  const { ICON_DEFINITIONS, ICON_COMPONENTS, DEFAULT_ICON } = await import('../../client/src/config/icons.js')
  const lucideNames = new Set(await loadLucideNames())
  const values = ICON_DEFINITIONS.map(icon => icon.value)
  assert.deepEqual(values.filter(value => !lucideNames.has(value)), [])
  assert.deepEqual(values.filter((value, i) => values.indexOf(value) !== i), [])
  assert.ok(lucideNames.has(DEFAULT_ICON))
  registerIcons(ICON_COMPONENTS)
  assert.deepEqual(values.filter(value => !getIcon(value)), [], 'the picker never falls back to the icon map')
})

test('virtual:plugin-icons exports the lucide icons plugin nav entries name and skips unknown names', async () => {
  const { pluginIconsModule } = await import('../../client/vite-plugin-discover-plugins.js')
  const lucideNames = await loadLucideNames()
  const { code, unknown } = pluginIconsModule([
    { nav: { icon: 'palette', items: [{ icon: 'flask-conical' }, { icon: 'Palette' }, { title: 'no icon' }] } },
    { nav: { icon: 'LucideHome' } },
    { nav: { icon: 'not-a-lucide-icon' } },
    { name: 'no nav' }
  ], lucideNames)
  assert.equal(code, "export { FlaskConicalIcon, HomeIcon, PaletteIcon } from 'lucide-react';\n")
  assert.deepEqual(unknown, ['not-a-lucide-icon'])
  assert.equal(pluginIconsModule([{ nav: { icon: 'nope' } }], lucideNames).code, 'export {};\n')

  // Every name it emits is a lucide-react export.
  const lucide = await loadLucide()
  const all = pluginIconsModule([{ nav: { items: lucideNames.map(icon => ({ icon })) } }], lucideNames)
  const exported = all.code.match(/\{ (.*) \}/)[1].split(', ')
  assert.deepEqual(exported.filter(name => !lucide[name]), [])
})

test('every in-tree plugin nav icon is a lucide icon, so none of them needs the icon map', async () => {
  const fs = require('node:fs')
  const { pluginIconsModule } = await import('../../client/vite-plugin-discover-plugins.js')
  const pluginsDir = path.join(__dirname, '../../plugins')
  const manifests = fs.readdirSync(pluginsDir)
    .filter(name => fs.existsSync(path.join(pluginsDir, name, 'manifest.json')))
    .map(name => JSON.parse(fs.readFileSync(path.join(pluginsDir, name, 'manifest.json'), 'utf8')))
  const { unknown } = pluginIconsModule(manifests, await loadLucideNames())
  assert.deepEqual(unknown, [])
})
