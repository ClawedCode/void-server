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

// Records what the shared media analysis was asked; answers like it would
const fakeAnalysis = () => {
  const calls = []
  return {
    calls,
    analyze: async (file, options, context) => {
      calls.push({ file, options, context })
      return { frames: [{ t: 0 }], audio: { present: false, summary: 'A still image has no audio.' }, answer: 'Bars.', preset: 'eyes' }
    },
    visionPresets: () => [{ id: 'eyes', name: 'Eyes', chat: true }]
  }
}

const setup = (t, { png = quality.encodePng(rainbow(16, 16)), enabled = true, ffmpegService } = {}) => {
  t.mock.method(console, 'log', () => {})
  const dataRoot = tmpDir(t, 'plugin-media-')
  const service = createMediaRenderService({ dataDir: dataRoot, runner: runnerFor(png), broadcast: () => {} })
  const audited = []
  const analysis = fakeAnalysis()
  const core = {
    dataRoot,
    express,
    mediaRender: service,
    mediaAnalysis: analysis,
    ffmpegService,
    features: { isEnabled: (id) => id !== 'renders' || enabled, subscribe: () => () => {} },
    audit: { record: (req, action, target, detail) => audited.push({ actor: req?.auditActor, action, target, detail }) }
  }
  const ctxFor = (capabilities, pluginName = 'void-plugin-demo') =>
    buildPluginContext({ manifest: { name: pluginName, capabilities }, pluginName, mountPath: '/demo', core })
  return { service, ctxFor, audited, analysis, dataRoot }
}

test('media is a known capability, kept in step with the doctor', () => {
  assert.ok(CAPABILITIES.includes('media'))
  assert.ok(require('../../scripts/doctor').CAPABILITIES.includes('media'))
})

test('media is undefined unless declared', (t) => {
  const { ctxFor } = setup(t)
  assert.equal(ctxFor([]).services.media, undefined)
  const { media } = ctxFor(['media']).services
  for (const fn of ['render', 'still', 'get', 'file', 'remove', 'checkGlsl', 'check', 'analyze', 'visionPresets']) assert.equal(typeof media[fn], 'function', fn)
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

test('analyze asks the shared media analysis about one of the plugin\'s own renders, as the plugin', async (t) => {
  const { ctxFor, service, analysis } = setup(t)
  const { media } = ctxFor(['media']).services
  const { id } = await media.render(pngInput())
  const other = await service.start(pngInput())
  await service.idle()

  const result = await media.analyze({ renderId: id, question: 'What is it?', frames: 3, preset: 'eyes' })
  assert.equal(result.answer, 'Bars.')
  const [call] = analysis.calls
  assert.equal(call.file, (await media.file(id)).path)
  assert.deepEqual(call.options, { question: 'What is it?', frames: 3, preset: 'eyes' })
  assert.deepEqual(call.context, { tag: { feature: 'plugin', plugin: 'void-plugin-demo' }, surface: 'plugins' })

  await assert.rejects(media.analyze({ renderId: other.id }), (err) => err.status === 404)
  await assert.rejects(media.analyze({ renderId: '../x' }), (err) => err.status === 400)
  assert.deepEqual(media.visionPresets(), [{ id: 'eyes', name: 'Eyes', chat: true }])
})

test('analyze takes a path inside the plugin\'s own data directory only, and exactly one target', async (t) => {
  const { ctxFor, analysis, dataRoot } = setup(t)
  const ctx = ctxFor(['media'])
  fs.writeFileSync(path.join(ctx.dataDir, 'clip.png'), quality.encodePng(rainbow(4, 4)))
  fs.writeFileSync(path.join(dataRoot, 'elsewhere.png'), quality.encodePng(rainbow(4, 4)))
  const { media } = ctx.services
  await media.analyze({ path: 'clip.png' })
  assert.equal(analysis.calls[0].file, fs.realpathSync(path.join(ctx.dataDir, 'clip.png')))
  await assert.rejects(media.analyze({ path: '../elsewhere.png' }), (err) => err.status === 400)
  await assert.rejects(media.analyze({ path: 'missing.png' }), (err) => err.status === 404)
  await assert.rejects(media.analyze({}), (err) => err.status === 400)
  await assert.rejects(media.analyze({ path: 'clip.png', renderId: 'r1' }), (err) => err.status === 400)
  assert.equal(analysis.calls.length, 1)
})

test('check runs the frame checks on a PNG inside the plugin\'s own data directory, without ffmpeg', async (t) => {
  const noFfmpeg = { isFfmpegAvailable: async () => false, getFfprobePath: async () => { throw new Error('none') } }
  const { ctxFor, dataRoot } = setup(t, { ffmpegService: noFfmpeg })
  const ctx = ctxFor(['media'])
  fs.writeFileSync(path.join(ctx.dataDir, 'good.png'), quality.encodePng(rainbow(16, 16)))
  fs.writeFileSync(path.join(ctx.dataDir, 'black.png'), quality.encodePng(solid(16, 16, [0, 0, 0])))
  fs.writeFileSync(path.join(ctx.dataDir, 'junk.png'), 'not a png')
  fs.writeFileSync(path.join(ctx.dataDir, 'notes.txt'), 'hello')
  fs.writeFileSync(path.join(dataRoot, 'elsewhere.png'), quality.encodePng(rainbow(4, 4)))
  const { media } = ctx.services

  const good = await media.check({ path: 'good.png' })
  assert.equal(good.kind, 'image')
  assert.equal(good.passed, true)
  assert.equal(typeof good.metrics.meanLuminance, 'number')
  const black = await media.check({ path: path.join(ctx.dataDir, 'black.png') })
  assert.equal(black.passed, false)
  assert.ok(black.issues.some(i => i.code === 'black_screen'))

  await assert.rejects(media.check({ path: 'junk.png' }), (err) => err.status === 422)
  await assert.rejects(media.check({ path: 'notes.txt' }), (err) => err.status === 415)
  await assert.rejects(media.check({ path: '../elsewhere.png' }), (err) => err.status === 400)
  await assert.rejects(media.check({ path: 'missing.png' }), (err) => err.status === 404)
  await assert.rejects(media.check({}), (err) => err.status === 400)
})

test('check answers 503 for a video when ffmpeg is not installed, and never downloads it', async (t) => {
  let downloads = 0
  const noFfmpeg = { isFfmpegAvailable: async () => false, getFfprobePath: async () => { throw new Error('none') }, getFfmpegPath: async () => { downloads++ } }
  const { ctxFor } = setup(t, { ffmpegService: noFfmpeg })
  const ctx = ctxFor(['media'])
  fs.writeFileSync(path.join(ctx.dataDir, 'clip.mp4'), 'not really a video')
  await assert.rejects(ctx.services.media.check({ path: 'clip.mp4' }), (err) => err.status === 503 && /ffmpeg/.test(err.message))
  assert.equal(downloads, 0)
})

test('check runs flash safety, the score and the sequence checks on a real video', async (t) => {
  const ffmpeg = require('../../server/services/ffmpeg-service')
  if (!(await ffmpeg.ffmpegToolsAvailable())) return t.skip('ffmpeg is not installed')
  const { ctxFor } = setup(t, { ffmpegService: ffmpeg })
  const ctx = ctxFor(['media'])
  const clip = path.join(ctx.dataDir, 'clip.mp4')
  // A smoothly moving test pattern: flash-safe
  await ffmpeg.runFfmpeg(['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=96x64:rate=12:duration=1', '-pix_fmt', 'yuv420p', clip])
  const result = await ctx.services.media.check({ path: 'clip.mp4' })
  assert.equal(result.kind, 'video')
  assert.equal(result.flashSafe, true)
  assert.equal(result.flash.passed, true)
  assert.equal(typeof result.score.score, 'number')
  assert.equal(typeof result.sequence.passed, 'boolean')

  fs.writeFileSync(path.join(ctx.dataDir, 'broken.mp4'), 'not a video')
  await assert.rejects(ctx.services.media.check({ path: 'broken.mp4' }), (err) => err.status === 422)
})
