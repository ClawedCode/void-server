// /api/media/analysis: owner only; the path stays inside the data dir; input errors (400/404/422) come
// before the ffmpeg 503; the vision preset list.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const express = require('express')
require('../../server/lib/async-routes') // as server/index.js: async route errors reach the error handler
const { loadOrCreateKey, getKey } = require('../../server/services/owner-key-service')
const { ownerGate } = require('../../server/middleware/owner-gate')
const { createMediaAnalysisRoutes } = require('../../server/routes/media-analysis')
const { createMediaAnalysis } = require('../../server/services/media-analysis-service')
const quality = require('../../server/lib/media-quality')
const { rainbow } = require('./helpers/frames')

loadOrCreateKey(fs.mkdtempSync(path.join(os.tmpdir(), 'ma-routes-key-')))

const PRESETS = {
  blind: { name: 'Blind', enabled: true, harness: 'direct', backend: 'ollama' },
  eyes: { name: 'Eyes', enabled: true, harness: 'direct', backend: 'anthropic-api' }
}

const startApp = async (t, { presets = PRESETS } = {}) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ma-routes-'))
  const dataDir = path.join(root, 'data')
  fs.mkdirSync(path.join(dataDir, 'media'), { recursive: true })
  fs.writeFileSync(path.join(dataDir, 'media', 'clip.mp4'), 'not really a video')
  fs.writeFileSync(path.join(dataDir, 'media', 'still.png'), quality.encodePng(rainbow(8, 8)))
  fs.writeFileSync(path.join(root, 'outside.png'), quality.encodePng(rainbow(8, 8)))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))

  const calls = []
  const aiProvider = {
    getProviders: () => ({ presets, assignments: { chat: { preset: 'blind' } } }),
    getPreset: (id) => presets[id] || null,
    generate: async (prompt, options) => {
      calls.push({ prompt, options })
      return { success: true, content: 'Colour bars.' }
    }
  }
  const ffmpeg = { isFfmpegAvailable: async () => false, getFfprobePath: async () => { throw new Error('none') } }
  const analysis = createMediaAnalysis({ aiProvider, ffmpeg, log: () => {} })
  const app = express()
  app.use(express.json())
  app.use(ownerGate)
  app.use('/api/media/analysis', createMediaAnalysisRoutes({ dataDir, analysis }))
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve) }))
  const base = `http://127.0.0.1:${server.address().port}/api/media/analysis`
  const call = async (method, route, body, { owner = true } = {}) => {
    const headers = { 'content-type': 'application/json', ...(owner ? { authorization: `Bearer ${getKey()}` } : {}) }
    const res = await fetch(`${base}${route}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
    return { status: res.status, body: await res.json().catch(() => null) }
  }
  return { call, calls, root }
}

test('the analysis routes need the owner', async (t) => {
  const { call, calls } = await startApp(t)
  assert.equal((await call('POST', '', { path: 'media/still.png' }, { owner: false })).status, 401)
  assert.equal((await call('GET', '/presets', undefined, { owner: false })).status, 401)
  assert.equal(calls.length, 0)
})

test('POST analyses a still inside data/ and answers { frames, audio, answer, preset }', async (t) => {
  const { call, calls } = await startApp(t)
  const res = await call('POST', '', { path: 'media/still.png', question: 'What is it?' })
  assert.equal(res.status, 200)
  assert.equal(res.body.success, true)
  assert.deepEqual(res.body.frames, [{ t: 0 }])
  assert.equal(res.body.audio.present, false)
  assert.equal(res.body.answer, 'Colour bars.')
  assert.equal(res.body.preset, 'eyes')
  assert.match(calls[0].prompt, /What is it\?/)
})

test('paths outside data/ are 400, missing files 404', async (t) => {
  const { call, root } = await startApp(t)
  assert.equal((await call('POST', '', { path: '../outside.png' })).status, 400)
  assert.equal((await call('POST', '', { path: path.join(root, 'outside.png') })).status, 400)
  assert.equal((await call('POST', '', {})).status, 400)
  assert.equal((await call('POST', '', { path: 'media/missing.mp4' })).status, 404)
})

test('validation errors stay 400/422 without ffmpeg; a valid video request is then a 503', async (t) => {
  const { call, calls } = await startApp(t)
  assert.equal((await call('POST', '', { path: 'media/clip.mp4', frames: 17 })).status, 400)
  assert.equal((await call('POST', '', { path: 'media/clip.mp4', question: 'x'.repeat(2001) })).status, 400)
  assert.equal((await call('POST', '', { path: 'media/clip.mp4', bogus: true })).status, 400)
  assert.equal((await call('POST', '', { path: 'media/clip.mp4', preset: 'blind' })).status, 422)
  const res = await call('POST', '', { path: 'media/clip.mp4' })
  assert.equal(res.status, 503)
  assert.match(res.body.error, /ffmpeg/)
  assert.equal(calls.length, 0)
})

test('no vision preset is a 409 with code NO_VISION_PRESET', async (t) => {
  const { call } = await startApp(t, { presets: { blind: PRESETS.blind } })
  const res = await call('POST', '', { path: 'media/still.png' })
  assert.equal(res.status, 409)
  assert.equal(res.body.code, 'NO_VISION_PRESET')
})

test('GET /presets lists the presets that can see', async (t) => {
  const { call } = await startApp(t)
  const res = await call('GET', '/presets')
  assert.equal(res.status, 200)
  assert.deepEqual(res.body.presets, [{ id: 'eyes', name: 'Eyes', chat: false }])
})
