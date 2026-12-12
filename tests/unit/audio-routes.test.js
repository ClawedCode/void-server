// /api/audio mood, library and training routes answer { success: true, ... } or { success: false, error }
// with the status they always had.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')
const { tmpDir } = require('./helpers/tmp-dir')
const { listen } = require('./helpers/http-server')

// The audio services resolve data/ when loaded: point them at a fresh directory first
const DATA = tmpDir('audio-routes-')
process.env.VOID_DATA_DIR = DATA

const express = require('express')
const { errorHandler } = require('../../server/middleware/error-handler')
const audioRoutes = require('../../server/routes/audio')

const LIBRARY = path.join(DATA, 'audio', 'library')
fs.mkdirSync(LIBRARY, { recursive: true })
fs.writeFileSync(path.join(LIBRARY, 'index.json'), JSON.stringify({ version: 2, moods: {}, tracks: [{ id: 't1', mood: 'ambient' }] }))
fs.writeFileSync(path.join(LIBRARY, 't1.json'), JSON.stringify({ id: 't1', mood: 'ambient' }))
fs.writeFileSync(path.join(LIBRARY, 't1.js'), 'window.initToneJsEngine = () => {}')

const start = async (t) => {
  const app = express()
  app.use(express.json())
  app.use('/api/audio', audioRoutes)
  app.use(errorHandler)
  const { url } = await listen(app, t)
  t.mock.method(console, 'log', () => {})
  t.mock.method(console, 'error', () => {})
  return async (method, route, body) => {
    const res = await fetch(`${url}/api/audio${route}`, {
      method,
      headers: { 'content-type': 'application/json' },
      ...(body && { body: JSON.stringify(body) })
    })
    return { status: res.status, body: await res.json() }
  }
}

test('reads answer the standard envelope', async (t) => {
  const call = await start(t)
  const moods = await call('GET', '/moods')
  assert.equal(moods.status, 200)
  assert.equal(moods.body.success, true)
  assert.ok(moods.body.moods.length > 0)
  const slug = moods.body.moods[0].value

  const categories = await call('GET', '/moods/categories')
  assert.equal(categories.body.success, true)
  assert.ok(Array.isArray(categories.body.categories))

  const content = await call('POST', '/moods/content', { moodSlug: slug })
  assert.equal(content.body.success, true)
  assert.equal(content.body.slug, slug)
  assert.equal(typeof content.body.content, 'string')

  const preview = await call('GET', `/moods/${slug}/preview`)
  assert.equal(preview.body.success, true)
  assert.match(preview.body.previewCode, /initToneJsEngine/)

  const library = await call('GET', '/library')
  assert.equal(library.body.success, true)
  assert.ok(library.body.tracks.some(track => track.id === 't1'))

  const track = await call('GET', '/library/t1')
  assert.equal(track.status, 200)
  assert.equal(track.body.success, true)
  assert.equal(track.body.track.id, 't1', 'the track is under "track", not the top level')
  assert.match(track.body.track.audioCode, /initToneJsEngine/)
})

test('failures keep their status and message, with success: false', async (t) => {
  const call = await start(t)
  const cases = [
    ['POST', '/moods/content', {}, 400, 'moodSlug required'],
    ['POST', '/moods/content', { moodSlug: 'no-such-mood' }, 404, 'Mood file not found'],
    ['POST', '/moods/update', { moodSlug: 'x' }, 400, 'content required'],
    ['GET', '/moods/no-such-mood/preview', null, 404, 'Mood file not found'],
    ['GET', '/library/no-such-track', null, 404, 'Track not found'],
    ['POST', '/library/t1/reclassify', {}, 400, 'mood is required'],
    ['POST', '/training/generate-batch', { moodSlug: 'x', count: 9 }, 400, 'count must be between 2 and 5'],
    ['POST', '/training/generate-track', { moodSlug: 'x' }, 400, 'moodSlug and trackId are required'],
    ['POST', '/training/save-track', { moodSlug: 'x' }, 400, 'moodSlug, trackId, and audioCode are required'],
    ['POST', '/training/feedback', {}, 400, 'moodSlug and trackId are required'],
    ['POST', '/training/analyze', { moodSlug: 'ambient', trackIds: ['t1'] }, 400, 'No rated tracks found for analysis'],
    ['POST', '/training/apply-suggestions', { moodSlug: 'x' }, 400, 'moodSlug and suggestions are required']
  ]
  for (const [method, route, body, status, error] of cases) {
    const res = await call(method, route, body)
    assert.equal(res.status, status, `${method} ${route}`)
    assert.deepEqual(res.body, { success: false, error }, `${method} ${route}`)
  }
})

test('generate-batch numbers the batch inside the envelope', async (t) => {
  const call = await start(t)
  const res = await call('POST', '/training/generate-batch', { moodSlug: 'ambient', count: 2 })
  assert.equal(res.body.success, true)
  assert.equal(res.body.tracks.length, 2)
  assert.ok(res.body.sessionId)
})
