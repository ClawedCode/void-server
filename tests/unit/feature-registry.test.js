// server/services/feature-registry.js: optional features, resolved as stored override, then
// auto-detection, then the default; overrides persist in data/config/features.json.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { createFeatureRegistry, FEATURES } = require('../../server/services/feature-registry')

const tmpDir = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'features-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

const make = (t, options = {}) => {
  const dataDir = options.dataDir || tmpDir(t)
  const file = path.join(dataDir, 'config', 'features.json')
  const logs = []
  const registry = createFeatureRegistry({ file, dataDir, log: (line) => logs.push(line), ...options })
  return { registry, file, dataDir, logs }
}

const fake = (overrides = {}) => [
  { id: 'alpha', label: 'Alpha', description: 'First', defaultEnabled: true, dataPaths: ['alpha'], ...overrides },
  { id: 'beta', label: 'Beta', description: 'Second', defaultEnabled: false, dataPaths: [] }
]

test('the shipped registry covers the optional features with labels, descriptions and route prefixes', () => {
  const ids = FEATURES.map(f => f.id)
  for (const id of ['wallet', 'ipfs', 'federation', 'audio', 'browsers']) assert.ok(ids.includes(id), `${id} is registered`)
  assert.equal(new Set(ids).size, ids.length, 'ids are unique')
  for (const f of FEATURES) {
    assert.match(f.id, /^[a-z][a-z0-9-]*$/)
    assert.ok(f.label && f.description, `${f.id} has a label and description`)
    // plugin-workers gates background workers only; their plugins' pages and routes stay reachable
    assert.ok(Array.isArray(f.routes) && (f.routes.length || f.id === 'plugin-workers'), `${f.id} names its API routes`)
    for (const route of f.routes) assert.match(route, /^\/(api\/[a-z]|wallet\/api$)/, `${f.id} route ${route} is an API prefix`)
  }
})

test('with nothing stored every shipped feature is on by default, except image generation (off until set up)', (t) => {
  const { registry } = make(t)
  for (const f of registry.list()) {
    if (f.id === 'imagegen') {
      assert.deepEqual(pick(f), { enabled: false, source: 'detected' })
      continue
    }
    assert.equal(f.enabled, true, f.id)
    assert.equal(f.source, 'default', f.id)
  }
})

test('resolution order: override, then detection, then default', async (t) => {
  let detected = null
  const features = fake({ detect: () => detected })
  const { registry } = make(t, { features })

  assert.deepEqual(pick(registry.get('alpha')), { enabled: true, source: 'default' })
  assert.deepEqual(pick(registry.get('beta')), { enabled: false, source: 'default' })

  detected = { enabled: false, reason: 'Nothing to talk to' }
  assert.deepEqual(pick(registry.get('alpha')), { enabled: false, source: 'detected' })
  assert.equal(registry.get('alpha').reason, 'Nothing to talk to')
  assert.equal(registry.isEnabled('alpha'), false)

  await registry.set('alpha', true)
  assert.deepEqual(pick(registry.get('alpha')), { enabled: true, source: 'override' })
  assert.equal(registry.isEnabled('alpha'), true)

  await registry.set('alpha', null)
  assert.deepEqual(pick(registry.get('alpha')), { enabled: false, source: 'detected' })

  detected = null
  assert.deepEqual(pick(registry.get('alpha')), { enabled: true, source: 'default' })
})

const pick = ({ enabled, source }) => ({ enabled, source })

test('overrides persist to data/config/features.json and load in a new registry', async (t) => {
  const { registry, file, dataDir } = make(t, { features: fake() })
  await registry.set('alpha', false)
  await registry.set('beta', true)
  const stored = JSON.parse(fs.readFileSync(file, 'utf8'))
  assert.deepEqual(stored, { version: 1, overrides: { alpha: false, beta: true } })

  const again = createFeatureRegistry({ file, dataDir, features: fake(), log: () => {} })
  assert.equal(again.isEnabled('alpha'), false)
  assert.equal(again.isEnabled('beta'), true)
  assert.equal(again.get('beta').source, 'override')

  await again.set('beta', null)
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).overrides, { alpha: false })
})

test('unknown ids in the stored file are kept but ignored, and unknown ids are always on', async (t) => {
  const dataDir = tmpDir(t)
  const file = path.join(dataDir, 'config', 'features.json')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify({ version: 1, overrides: { gone: false, alpha: 'yes' } }))
  const { registry } = make(t, { dataDir, file, features: fake() })
  assert.equal(registry.isEnabled('gone'), true, 'an id the registry does not know is never gated')
  assert.equal(registry.get('alpha').source, 'default', 'a non-boolean stored value is ignored')
  await registry.set('beta', true)
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).overrides, { gone: false, beta: true }, 'a feature from a removed plugin keeps its setting')
})

test('set() validates its input', async (t) => {
  const { registry } = make(t, { features: fake() })
  await assert.rejects(registry.set('nope', false), { status: 404 })
  await assert.rejects(registry.set('alpha', 'off'), { status: 400 })
  await assert.rejects(registry.set('alpha', undefined), { status: 400 })
})

test('a corrupt features.json is reported, treated as no overrides and never overwritten', async (t) => {
  const dataDir = tmpDir(t)
  const file = path.join(dataDir, 'config', 'features.json')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, '{ not json')
  const { registry, logs } = make(t, { dataDir, file, features: fake() })
  assert.equal(registry.isEnabled('alpha'), true)
  assert.ok(logs.some(l => /features\.json/.test(l)), 'logged')
  assert.match(registry.loadError(), /not valid JSON/)
  await assert.rejects(registry.set('alpha', false), { status: 500, message: /features\.json is not valid JSON/ })
  assert.equal(fs.readFileSync(file, 'utf8'), '{ not json', 'left alone for the owner to fix')
})

test('features required in bootstrap mode are locked on there, whatever is stored', async (t) => {
  const dataDir = tmpDir(t)
  const file = path.join(dataDir, 'config', 'features.json')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify({ version: 1, overrides: { alpha: false } }))
  const features = fake({ requiredInBootstrap: true })
  const { registry } = make(t, { dataDir, file, features, bootstrap: true })
  const alpha = registry.get('alpha')
  assert.equal(alpha.enabled, true)
  assert.equal(alpha.source, 'detected')
  assert.equal(alpha.locked, true)
  assert.match(alpha.reason, /bootstrap/i)
  await assert.rejects(registry.set('alpha', false), { status: 409 })

  const normal = make(t, { dataDir, file, features }).registry
  assert.equal(normal.get('alpha').locked, false)
  assert.equal(normal.isEnabled('alpha'), false, 'outside bootstrap mode the override applies')
})

test('subscribers hear about effective changes only', async (t) => {
  const { registry } = make(t, { features: fake() })
  const events = []
  const unsubscribe = registry.subscribe(e => events.push(e))
  await registry.set('alpha', true) // already on by default: no change
  await registry.set('alpha', false)
  await registry.set('beta', null) // already default: no change
  unsubscribe()
  await registry.set('alpha', null)
  assert.deepEqual(events, [{ id: 'alpha', enabled: false, previous: true }])
})

test('a throwing subscriber does not break set() or other subscribers', async (t) => {
  const { registry, logs } = make(t, { features: fake() })
  const seen = []
  registry.subscribe(() => { throw new Error('boom') })
  registry.subscribe(e => seen.push(e.id))
  const result = await registry.set('alpha', false)
  assert.equal(result.enabled, false)
  assert.deepEqual(seen, ['alpha'])
  assert.ok(logs.some(l => /boom/.test(l)))
})

test('hasData reports whether a feature has anything in its data paths; nothing is ever deleted', async (t) => {
  const { registry, dataDir } = make(t, { features: fake({ dataPaths: ['alpha', 'alpha.json'] }) })
  assert.equal(registry.get('alpha').hasData, false)
  fs.mkdirSync(path.join(dataDir, 'alpha'))
  assert.equal(registry.get('alpha').hasData, false, 'an empty directory is not data')
  fs.writeFileSync(path.join(dataDir, 'alpha', 'keys.json'), '{}')
  assert.equal(registry.get('alpha').hasData, true)
  await registry.set('alpha', false)
  assert.ok(fs.existsSync(path.join(dataDir, 'alpha', 'keys.json')), 'turning a feature off keeps its data')
  assert.deepEqual(registry.get('alpha').dataPaths, ['data/alpha', 'data/alpha.json'])
})

test('featuresForPath maps API paths to the features that gate them', (t) => {
  const features = [
    { id: 'fed', label: 'Fed', description: 'd', defaultEnabled: true, routes: ['/api/federation'] },
    { id: 'store', label: 'Store', description: 'd', defaultEnabled: true, routes: ['/api/store', '/api/federation/store'] }
  ]
  const { registry } = make(t, { features })
  assert.deepEqual(registry.featuresForPath('/api/federation/peers'), ['fed'])
  assert.deepEqual(registry.featuresForPath('/api/federation/store/pin/1'), ['fed', 'store'])
  assert.deepEqual(registry.featuresForPath('/API/Store'), ['store'], 'case-insensitive like Express routing')
  assert.deepEqual(registry.featuresForPath('/api/storefront'), [], 'whole path segments only')
  assert.deepEqual(registry.featuresForPath('/api/chat'), [])
})
