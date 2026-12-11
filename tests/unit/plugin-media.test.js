// The "media" plugin capability: renders through the shared renderer, scoped to the plugin's own
// renders, a still with a frame check, GLSL static checks, the Renders feature switch and auditing.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const express = require('express')
const { buildPluginContext, CAPABILITIES } = require('../../server/plugin-loader')
const quality = require('../../server/lib/media-quality')
const { createMediaRenderService } = require('../../server/services/media-render-service')
const { solid, rainbow } = require('./helpers/frames')

const tmpDir = (t, prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

const runnerFor = (png) => ({ open: async (params, fn) => fn({ frame: async () => png }) })
const pngInput = (extra = {}) => ({ kind: 'canvas', code: 'function render () {}', width: 16, height: 16, fps: 10, format: 'png', ...extra })

const setup = (t, { png = quality.encodePng(rainbow(16, 16)), enabled = true } = {}) => {
  t.mock.method(console, 'log', () => {})
  const dataRoot = tmpDir(t, 'plugin-media-')
  const service = createMediaRenderService({ dataDir: dataRoot, runner: runnerFor(png), broadcast: () => {} })
  const audited = []
  const core = {
    dataRoot,
    express,
    mediaRender: service,
    features: { isEnabled: (id) => id !== 'renders' || enabled, subscribe: () => () => {} },
    audit: { record: (req, action, target, detail) => audited.push({ actor: req?.auditActor, action, target, detail }) }
  }
  const ctxFor = (capabilities, pluginName = 'void-plugin-demo') =>
    buildPluginContext({ manifest: { name: pluginName, capabilities }, pluginName, mountPath: '/demo', core })
  return { service, ctxFor, audited }
}

test('media is a known capability, kept in step with the doctor', () => {
  assert.ok(CAPABILITIES.includes('media'))
  assert.ok(require('../../scripts/doctor').CAPABILITIES.includes('media'))
})

test('media is undefined unless declared', (t) => {
  const { ctxFor } = setup(t)
  assert.equal(ctxFor([]).services.media, undefined)
  const { media } = ctxFor(['media']).services
  for (const fn of ['render', 'still', 'get', 'file', 'remove', 'checkGlsl']) assert.equal(typeof media[fn], 'function', fn)
})

test('render queues a job tagged with the plugin, audited under the plugin', async (t) => {
  const { ctxFor, service, audited } = setup(t)
  const { media } = ctxFor(['media']).services
  const { id } = await media.render(pngInput())
  assert.match(id, /^[A-Za-z0-9_-]+$/)
  await service.idle()
  const render = await media.get(id)
  assert.equal(render.status, 'done')
  assert.equal(render.source, 'plugin:void-plugin-demo')
  const file = await media.file(id)
  assert.equal(file.contentType, 'image/png')
  assert.ok(fs.existsSync(file.path))
  assert.deepEqual(audited[0], { actor: { type: 'plugin', label: 'void-plugin-demo' }, action: 'media.render.create', target: id, detail: { kind: 'canvas', format: 'png' } })
})

test("a plugin cannot read or delete renders it did not start", async (t) => {
  const { ctxFor, service } = setup(t)
  const own = await service.start(pngInput())
  const other = await ctxFor(['media'], 'void-plugin-other').services.media.render(pngInput())
  await service.idle()
  const { media } = ctxFor(['media']).services
  assert.equal(await media.get(own.id), null)
  assert.equal(await media.file(own.id), null)
  assert.equal(await media.remove(own.id), false)
  assert.equal(await media.get(other.id), null)
  assert.equal((await service.get(own.id)).status, 'done')
})

test('remove deletes the plugin render and is audited', async (t) => {
  const { ctxFor, service, audited } = setup(t)
  const { media } = ctxFor(['media']).services
  const { id } = await media.render(pngInput())
  await service.idle()
  assert.equal(await media.remove(id), true)
  assert.equal(await service.get(id), null)
  assert.equal(audited.at(-1).action, 'media.render.delete')
  await assert.rejects(media.get('../x'), (err) => err.status === 400)
})

test('still returns the png and a frame check that flags a black frame', async (t) => {
  const good = setup(t)
  const ok = await good.ctxFor(['media']).services.media.still(pngInput())
  assert.ok(Buffer.isBuffer(ok.png))
  assert.equal(ok.check.passed, true)
  assert.equal(typeof ok.check.metrics.meanLuminance, 'number')

  const black = setup(t, { png: quality.encodePng(solid(16, 16, [0, 0, 0])) })
  const bad = await black.ctxFor(['media']).services.media.still(pngInput())
  assert.equal(bad.check.passed, false)
  assert.ok(bad.check.issues.some(i => i.code === 'black_screen'))
})

test('render and still answer 503 while the Renders feature is off', async (t) => {
  const { ctxFor } = setup(t, { enabled: false })
  const { media } = ctxFor(['media']).services
  await assert.rejects(media.render(pngInput()), (err) => err.status === 503 && /Renders/.test(err.message))
  await assert.rejects(media.still(pngInput()), (err) => err.status === 503)
})

test('checkGlsl runs the static shader checks', (t) => {
  const { ctxFor } = setup(t)
  const { media } = ctxFor(['media']).services
  assert.equal(media.checkGlsl('void mainImage(out vec4 c, in vec2 p) { c = vec4(iTime); }').ok, true)
  assert.equal(media.checkGlsl('float f() { return 1.0; }').ok, false)
})
