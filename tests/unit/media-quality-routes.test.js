// /api/media/quality: GLSL checks and video analysis. Owner only; video paths stay inside the data dir.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const express = require('express')
const { errorHandler } = require('../../server/middleware/error-handler')
const { loadOrCreateKey, getKey } = require('../../server/services/owner-key-service')
const { ownerGate } = require('../../server/middleware/owner-gate')
const { createMediaQualityRoutes } = require('../../server/routes/media-quality')
const quality = require('../../server/lib/media-quality')

loadOrCreateKey(fs.mkdtempSync(path.join(os.tmpdir(), 'mq-routes-key-')))

const startApp = async (t, { available = true, analyzeVideo } = {}) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-routes-'))
  const dataDir = path.join(root, 'data')
  fs.mkdirSync(path.join(dataDir, 'media'), { recursive: true })
  fs.writeFileSync(path.join(dataDir, 'media', 'clip.mp4'), 'not really a video')
  fs.writeFileSync(path.join(root, 'outside.mp4'), 'outside')
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))

  const analyzed = []
  const fakeFfmpeg = { isFfmpegAvailable: async () => available, getFfprobePath: async () => '/bin/ffprobe' }
  const fakeQuality = {
    ...quality,
    analyzeVideo: analyzeVideo || (async (file) => {
      analyzed.push(file)
      return { flash: { passed: true }, score: { score: 90, issues: [] }, sequence: { passed: true, issues: [] } }
    })
  }
  const app = express()
  app.use(express.json())
  app.use(ownerGate)
  app.use('/api/media/quality', createMediaQualityRoutes({ dataDir, ffmpeg: fakeFfmpeg, quality: fakeQuality }))
  app.use(errorHandler)
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve) }))
  t.mock.method(console, 'log', () => {})
  const base = `http://127.0.0.1:${server.address().port}/api/media/quality`
  const call = async (route, body, { owner = true } = {}) => {
    const headers = { 'content-type': 'application/json', ...(owner ? { authorization: `Bearer ${getKey()}` } : {}) }
    const res = await fetch(`${base}${route}`, { method: 'POST', headers, body: JSON.stringify(body) })
    return { status: res.status, body: await res.json().catch(() => null) }
  }
  return { call, analyzed, root, dataDir }
}

test('media quality routes need the owner', async (t) => {
  const { call, analyzed } = await startApp(t)
  assert.equal((await call('/glsl', { source: 'void main() {}' }, { owner: false })).status, 401)
  assert.equal((await call('/video', { path: 'media/clip.mp4' }, { owner: false })).status, 401)
  assert.equal(analyzed.length, 0)
})

test('POST /glsl checks the source', async (t) => {
  const { call } = await startApp(t)
  const res = await call('/glsl', { source: 'void main() { gl_FragColor = vec4(1.0); }' })
  assert.equal(res.status, 200)
  assert.equal(res.body.success, true)
  assert.equal(res.body.ok, true)
  assert.deepEqual(res.body.issues.map(i => i.code), ['no_time_uniform'])

  const broken = await call('/glsl', { source: 'float f() {' })
  assert.equal(broken.body.ok, false)
})

test('POST /glsl refuses a missing or empty source', async (t) => {
  const { call } = await startApp(t)
  assert.equal((await call('/glsl', {})).status, 400)
  assert.equal((await call('/glsl', { source: '' })).status, 400)
  assert.equal((await call('/glsl', { source: 42 })).status, 400)
})

test('POST /video analyses a file inside the data dir', async (t) => {
  const { call, analyzed, dataDir } = await startApp(t)
  const res = await call('/video', { path: 'media/clip.mp4' })
  assert.equal(res.status, 200)
  assert.deepEqual(res.body, {
    success: true,
    flash: { passed: true },
    score: { score: 90, issues: [] },
    sequence: { passed: true, issues: [] }
  })
  assert.deepEqual(analyzed, [fs.realpathSync(path.join(dataDir, 'media', 'clip.mp4'))])

  // An absolute path inside the data dir is accepted too
  assert.equal((await call('/video', { path: path.join(dataDir, 'media', 'clip.mp4') })).status, 200)
})

test('POST /video refuses paths outside the data dir, symlinks out of it and bad input', async (t) => {
  const { call, analyzed, root, dataDir } = await startApp(t)
  assert.equal((await call('/video', {})).status, 400)
  assert.equal((await call('/video', { path: '' })).status, 400)
  assert.equal((await call('/video', { path: '../outside.mp4' })).status, 400)
  assert.equal((await call('/video', { path: path.join(root, 'outside.mp4') })).status, 400)
  fs.symlinkSync(path.join(root, 'outside.mp4'), path.join(dataDir, 'media', 'link.mp4'))
  const link = await call('/video', { path: 'media/link.mp4' })
  assert.equal(link.status, 400)
  assert.match(link.body.error, /data directory/)
  assert.equal((await call('/video', { path: 'media/missing.mp4' })).status, 404)
  assert.equal((await call('/video', { path: 'media' })).status, 400)
  assert.equal(analyzed.length, 0)
})

test('POST /video answers 503 when ffmpeg is not installed', async (t) => {
  const { call, analyzed } = await startApp(t, { available: false })
  const res = await call('/video', { path: 'media/clip.mp4' })
  assert.equal(res.status, 503)
  assert.match(res.body.error, /ffmpeg/i)
  assert.equal(analyzed.length, 0)
})

test('POST /video reports a decode failure as 422 and anything else as a bare 500', async (t) => {
  const decodeError = Object.assign(new Error('ffmpeg could not decode clip.mp4: Invalid data'), { code: 'MEDIA_DECODE_FAILED' })
  const { call } = await startApp(t, { analyzeVideo: async () => { throw decodeError } })
  const res = await call('/video', { path: 'media/clip.mp4' })
  assert.equal(res.status, 422)
  assert.match(res.body.error, /could not decode clip\.mp4/)

  const crash = await startApp(t, { analyzeVideo: async () => { throw new Error('secret internals') } })
  const failed = await crash.call('/video', { path: 'media/clip.mp4' })
  assert.equal(failed.status, 500)
  assert.doesNotMatch(failed.body.error, /internals/)
})

test('POST /video runs one analysis at a time', async (t) => {
  let release = null
  const gate = new Promise(resolve => { release = resolve })
  const { call } = await startApp(t, {
    analyzeVideo: async () => { await gate; return { flash: { passed: true }, score: { score: 1, issues: [] }, sequence: { passed: true, issues: [] } } }
  })
  const first = call('/video', { path: 'media/clip.mp4' })
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal((await call('/video', { path: 'media/clip.mp4' })).status, 429)
  release()
  assert.equal((await first).status, 200)
  assert.equal((await call('/video', { path: 'media/clip.mp4' })).status, 200)
})
