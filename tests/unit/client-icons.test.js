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
