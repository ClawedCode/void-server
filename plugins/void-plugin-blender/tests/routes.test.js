// The plugin entry and its owner routes end to end (express on loopback) through the real loader context and
// the real "media" capability (its PNG frame checks need no ffmpeg), with a fake Blender behind the runner and
// a fake ffmpeg that writes bytes no decoder accepts, so an MP4 is flagged by the real quality gate.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const express = require('express')
const { buildPluginContext } = require('../../../server/plugin-loader')
const { errorHandler } = require('../../../server/middleware/error-handler')
const { setFfmpegDeps, resetFfmpegDeps } = require('../../../server/services/ffmpeg-service')
const { createFakeBlender } = require('./support/fake-blender')
const plugin = require('../server')
const { until } = require('../../../tests/unit/helpers/until')

const BLENDER = '/opt/blender/blender'
let server = null
let call = null
let dataRoot = null
const fake = createFakeBlender()
const audits = []
const events = []
const ffmpegState = { available: true }

const fakeFfmpeg = {
  ffmpegToolsAvailable: async () => ffmpegState.available,
  isFfmpegAvailable: async () => ffmpegState.available,
  getFfprobePath: async () => (ffmpegState.available ? '/usr/bin/ffprobe' : Promise.reject(new Error('none'))),
  runFfmpeg: async (args) => {
    fs.writeFileSync(args.at(-1), 'not really an mp4')
    return { code: 0, stderr: '' }
  }
}

const loadPlugin = async (root) => {
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'manifest.json'), 'utf8'))
  const context = buildPluginContext({
    manifest,
    pluginName: 'void-plugin-blender',
    mountPath: '/blender',
    core: {
      dataRoot: root,
      express,
      ffmpegService: fakeFfmpeg,
      mediaRender: { get: async () => null },
      features: { isEnabled: () => true, subscribe: () => () => {} },
      audit: { record: (req, action, target, detail) => audits.push({ action, target, detail }) }
    }
  })
  context.guards.requireOwner = (req, res, next) => (req.get('x-owner') === 'yes' ? next() : res.status(401).json({ success: false, error: 'Owner key required' }))
  context.services.broadcast = (event, payload) => events.push({ event, payload })
  const app = express()
  app.use(express.json())
  await plugin(app, context, { run: fake.run, candidates: () => [BLENDER], isExecutable: (file) => file === BLENDER })
  app.use(errorHandler)
  return { app }
}

test.before(async () => {
  // The quality gate decodes with the real ffmpeg service. Where ffmpeg is not installed (CI) it must refuse at
  // once rather than try the pinned download, which a test may never start and which took seconds to fail.
  setFfmpegDeps({ downloads: {} })
  dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'blender-routes-'))
  const loaded = await loadPlugin(dataRoot)
  server = await new Promise(resolve => { const s = loaded.app.listen(0, '127.0.0.1', () => resolve(s)) })
  const { port } = server.address()
  call = async (method, route, body, { owner = true } = {}) => {
    const res = await fetch(`http://127.0.0.1:${port}/api/blender${route}`, {
      method,
      headers: { 'content-type': 'application/json', ...(owner ? { 'x-owner': 'yes' } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body)
    })
    const buffer = Buffer.from(await res.arrayBuffer())
    const json = (res.headers.get('content-type') || '').includes('json') ? JSON.parse(buffer.toString('utf8')) : null
    return { status: res.status, body: json, buffer, headers: res.headers }
  }
})

test.after(async () => {
  resetFfmpegDeps()
  await new Promise(resolve => server.close(resolve))
  fs.rmSync(dataRoot, { recursive: true, force: true })
})

const waitFor = async (id, statuses = ['done', 'failed', 'flagged', 'cancelled']) => {
  for (let i = 0; i < 400; i++) {
    const { body } = await call('GET', `/renders/${id}`)
    if (statuses.includes(body.render.status)) return body.render
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  throw new Error(`render ${id} never finished`)
}

test('every route needs the owner', async () => {
  for (const [method, route] of [['GET', '/status'], ['GET', '/scenes'], ['GET', '/renders'], ['POST', '/renders'], ['PUT', '/settings'], ['DELETE', '/renders/render-20260101-abcdef']]) {
    assert.equal((await call(method, route, method === 'GET' ? undefined : {}, { owner: false })).status, 401, `${method} ${route}`)
  }
})

test('status reports the Blender found, its version and ffmpeg', async () => {
  const { body } = await call('GET', '/status')
  assert.deepEqual(body.blender, { available: true, path: BLENDER, version: '5.3.0', source: 'auto', reason: null })
  assert.equal(body.ffmpeg, true)
  assert.deepEqual(body.settings, { blenderPath: null })
})

test('scenes lists the scene picker and parameter form', async () => {
  const { body } = await call('GET', '/scenes')
  assert.deepEqual(Object.keys(body.scenes).sort(), ['bounce', 'character', 'title'])
  assert.equal(body.common.fps.max, 30)
})

test('settings take only an existing executable path, or null', async () => {
  assert.equal((await call('PUT', '/settings', { blenderPath: 'blender' })).status, 400)
  assert.equal((await call('PUT', '/settings', { blenderPath: '/no/such/blender' })).status, 400)
  assert.equal((await call('PUT', '/settings', { other: 1 })).status, 400)
  const cleared = await call('PUT', '/settings', { blenderPath: null })
  assert.equal(cleared.status, 200)
  assert.deepEqual(cleared.body.settings, { blenderPath: null })
  assert.equal(audits.at(-1).action, 'plugin.blender.settings.update')
})

test('a PNG still renders, passes the frame check and downloads', async () => {
  const created = await call('POST', '/renders', { scene: 'title', params: { text: 'Hello', width: 256, height: 144 } })
  assert.equal(created.status, 202, JSON.stringify(created.body))
  const render = await waitFor(created.body.render.id)
  assert.equal(render.status, 'done')
  assert.equal(render.quality.kind, 'image')
  assert.deepEqual(audits.find(a => a.action === 'plugin.blender.render.create').detail, { scene: 'title', output: 'png', width: 256, height: 144, frames: 1 })
  assert.ok(!JSON.stringify(audits).includes('Hello'), 'the title text is not audited')

  const file = await call('GET', `/renders/${render.id}/file`)
  assert.equal(file.status, 200)
  assert.equal(file.headers.get('content-type'), 'image/png')
  assert.equal(file.headers.get('x-content-type-options'), 'nosniff')
  assert.equal(file.buffer.subarray(1, 4).toString(), 'PNG')
  const download = await call('GET', `/renders/${render.id}/file?download=1`)
  assert.match(download.headers.get('content-disposition'), /^attachment; filename="render-\d{8}-[0-9a-f]{6}\.png"$/)
  // The broadcast follows the write that stores 'done' (renders.js setStatus), so a read can see 'done' first
  await until(() => events.some(e => e.event === 'render' && e.payload.id === render.id && e.payload.status === 'done'), 'the done broadcast')
})

test('an MP4 that the flash check cannot clear is flagged and its file is not served', async () => {
  const created = await call('POST', '/renders', { scene: 'bounce', params: { output: 'mp4', fps: 6, durationSec: 1, width: 128, height: 72 } })
  const render = await waitFor(created.body.render.id)
  assert.equal(render.status, 'flagged')
  assert.match(render.error, /flash check/)
  assert.equal((await call('GET', `/renders/${render.id}/file`)).status, 409)
})

test('bad input is a 400 that never reaches Blender, and MP4 needs ffmpeg', async () => {
  const before = fake.runs.length
  for (const body of [{ scene: 'title', params: { text: 'a\nb' } }, { scene: 'nope' }, { scene: 'bounce', params: { width: '640' } }, { scene: 'bounce', python: 'x' }]) {
    assert.equal((await call('POST', '/renders', body)).status, 400, JSON.stringify(body))
  }
  ffmpegState.available = false
  assert.equal((await call('POST', '/renders', { scene: 'bounce', params: { output: 'mp4' } })).status, 503)
  ffmpegState.available = true
  assert.equal(fake.runs.length, before)
})

test('cancel stops a running render; delete removes it; unknown ids are 404 and bad ones 400', async () => {
  fake.set('gate')
  const created = await call('POST', '/renders', { scene: 'character' })
  const { id } = created.body.render
  for (let i = 0; i < 200 && !fake.runs.some(r => r.job?.scene === 'character'); i++) await new Promise(resolve => setTimeout(resolve, 5))
  const cancelled = await call('POST', `/renders/${id}/cancel`)
  assert.equal(cancelled.status, 200)
  const render = await waitFor(id)
  assert.equal(render.status, 'cancelled')
  assert.equal(fake.runs.at(-1).killed, true)
  fake.set('ok')

  assert.equal((await call('DELETE', `/renders/${id}`)).status, 200)
  assert.equal((await call('GET', `/renders/${id}`)).status, 404)
  assert.equal((await call('GET', '/renders/render-20260101-abcdef')).status, 404)
  assert.equal((await call('GET', '/renders/..%2Fsettings')).status, 400)
  assert.deepEqual(audits.slice(-2).map(a => a.action), ['plugin.blender.render.cancel', 'plugin.blender.render.delete'])
})
