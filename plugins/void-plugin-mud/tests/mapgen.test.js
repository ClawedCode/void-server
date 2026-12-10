const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')
const MapGenerator = require('../server/mapgen/MapGenerator')
const { loadTemplates, getTemplate } = require('../server/mapgen/placement/template-loader')

const templatesFile = path.join(__dirname, '..', 'starter', 'templates.json')

const generate = (t, seed, params = {}) => {
  t.mock.method(console, 'log', () => {})
  return new MapGenerator('terminal', seed, params, { templatesFile }).generate()
}

const reachable = (level) => {
  const start = Object.keys(level.areas)[0]
  const seen = new Set([start])
  const queue = [start]
  while (queue.length) {
    const id = queue.shift()
    for (const target of Object.values(level.navigation[id] || {}).flat()) {
      if (typeof target === 'string' && level.areas[target] && !seen.has(target)) {
        seen.add(target)
        queue.push(target)
      }
    }
  }
  return seen
}

const variants = [
  ['organic', {}],
  ['hero_journey template', { placementStrategy: 'template', layoutTemplate: 'hero_journey' }],
  ['mansion template', { placementStrategy: 'template', layoutTemplate: 'mansion' }]
]

test('MapGenerator same seed → identical level JSON', (t) => {
  for (const [, params] of variants) {
    const a = generate(t, 42, params)
    const b = generate(t, 42, params)
    assert.equal(JSON.stringify(a), JSON.stringify(b))
  }
  assert.notEqual(JSON.stringify(generate(t, 42)), JSON.stringify(generate(t, 43)))
})

test('MapGenerator produces connected graph (every area reachable)', (t) => {
  for (const [name, params] of variants) {
    for (const seed of [1, 42, 20240229]) {
      const level = generate(t, seed, params)
      const ids = Object.keys(level.areas)
      assert.ok(ids.length > 1, `${name}: has areas`)
      assert.equal(reachable(level).size, ids.length, `${name} seed ${seed}: every area reachable`)
    }
  }
})

test('template loader takes an explicit file and caches per file', () => {
  const data = loadTemplates(templatesFile)
  assert.ok(data.templates.hero_journey)
  assert.equal(getTemplate('hero_journey'), data.templates.hero_journey)
  assert.equal(getTemplate('missing'), null)
  assert.throws(() => loadTemplates(), /templatesFile/)
})
