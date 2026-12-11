// The "imagegen" plugin capability: generate() with the owner's adapter config, defaults and validation.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const express = require('express')
const { buildPluginContext } = require('../../server/plugin-loader')
const { createImagegenService } = require('../../server/services/imagegen/service')
const { createAdapters } = require('../../server/services/imagegen/adapters')
const { createFeatureRegistry } = require('../../server/services/feature-registry')
const { startFakeServer, sendJson, tinyPng } = require('./helpers/fake-http')

const tmpDir = (t, prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

const setup = async (t, { enabled = true } = {}) => {
  t.mock.method(console, 'log', () => {})
  const fake = await startFakeServer(t, (req, res) => sendJson(res, 200, { images: [tinyPng().toString('base64')], info: '{"all_seeds":[3]}' }))
  const dataDir = tmpDir(t, 'plugin-imagegen-')
  const audited = []
  const audit = { record: async (req, action, target, detail) => { audited.push({ actor: req?.auditActor, action, target, detail }) } }
  const imagegen = createImagegenService({
    dataDir,
    adapters: createAdapters({ openaiBaseUrl: 'http://127.0.0.1:9' }),
    secrets: { get: async () => null },
    audit,
    broadcast: () => {},
    isEnabled: () => enabled
  })
  await imagegen.saveConfig({ adapters: { 'http-sd': { enabled: true, baseUrl: fake.base, defaults: { steps: 8 } } } })
  const core = {
    dataRoot: tmpDir(t, 'plugin-imagegen-data-'),
    pluginDirs: [],
    pluginConfig: {},
    express,
    imagegen,
    incidents: { report: async () => {}, resolve: async () => {} }
  }
  const ctxFor = (capabilities) => buildPluginContext({ manifest: { name: 'void-plugin-demo', capabilities }, pluginName: 'void-plugin-demo', mountPath: '/demo', app: express(), core })
  return { fake, ctxFor, audited, dataDir }
}

test('imagegen is undefined unless declared', async (t) => {
  const { ctxFor } = await setup(t)
  assert.equal(ctxFor([]).services.imagegen, undefined)
  assert.equal(typeof ctxFor(['imagegen']).services.imagegen.generate, 'function')
})

test('generate waits for the job and resolves the stored images; audited under the plugin', async (t) => {
  const { ctxFor, fake, audited, dataDir } = await setup(t)
  const { imagegen } = ctxFor(['imagegen']).services
  const result = await imagegen.generate({ prompt: 'a small boat', width: 256, height: 256 })
  assert.equal(result.images.length, 1)
  const [image] = result.images
  assert.equal(image.mime, 'image/png')
  assert.equal(image.seed, 3)
  assert.equal(image.source, 'plugin:void-plugin-demo')
  assert.equal(image.path, path.join(dataDir, 'imagegen', 'images', `${image.id}.png`))
  assert.ok(fs.readFileSync(image.path).equals(tinyPng()))
  assert.equal(fake.requests[0].body.steps, 8, 'the owner defaults apply')
  const entry = audited.find(a => a.action === 'imagegen.generate')
  assert.deepEqual(entry.actor, { type: 'plugin', label: 'void-plugin-demo' })
  assert.ok(!JSON.stringify(audited).includes('a small boat'))
})

test('the same validation applies, and a turned-off feature refuses', async (t) => {
  const { ctxFor } = await setup(t)
  const { imagegen } = ctxFor(['imagegen']).services
  await assert.rejects(imagegen.generate({ prompt: 'x', steps: 1000 }), err => err.status === 400)
  await assert.rejects(imagegen.generate({ prompt: 'x', adapter: 'comfy' }), err => err.status === 409)

  const off = await setup(t, { enabled: false })
  await assert.rejects(off.ctxFor(['imagegen']).services.imagegen.generate({ prompt: 'x' }), err => err.status === 503 && /turned off/.test(err.message))
})

test('the feature is off until an adapter is enabled, then detected on; an override still wins', async (t) => {
  const dataDir = tmpDir(t, 'imagegen-feature-')
  const registry = createFeatureRegistry({ file: path.join(dataDir, 'config', 'features.json'), dataDir, log: () => {} })
  assert.equal(registry.get('imagegen').enabled, false)
  assert.equal(registry.get('imagegen').reason, 'No image generator is enabled')
  assert.deepEqual(registry.featuresForPath('/api/imagegen/generate'), ['imagegen'])
  assert.deepEqual(registry.featuresForPath('/api/imagegen/config'), [], 'settings stay reachable while off')

  fs.mkdirSync(path.join(dataDir, 'imagegen'), { recursive: true })
  fs.writeFileSync(path.join(dataDir, 'imagegen', 'config.json'), JSON.stringify({ version: 1, adapters: { comfy: { enabled: true, baseUrl: 'http://127.0.0.1:8188' } } }))
  assert.equal(registry.get('imagegen').enabled, true)
  assert.equal(registry.get('imagegen').source, 'detected')
  fs.writeFileSync(path.join(dataDir, 'imagegen', 'config.json'), '{ broken')
  assert.equal(registry.get('imagegen').enabled, false, 'a corrupt config counts as not configured')
  await registry.set('imagegen', true)
  assert.equal(registry.get('imagegen').enabled, true)
})
