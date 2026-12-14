// /api/audio mood, library and training routes answer { success: true, ... } or { success: false, error }
// with the status they always had.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')
const { tmpDir } = require('./helpers/tmp-dir')
const { listen } = require('./helpers/http-server')
const { HOSTILE_STRINGS } = require('./helpers/hostile-ids')
const { listFiles } = require('./helpers/snapshot-fixture')

// The audio services resolve data/ when loaded: point them at a fresh directory first
const DATA = tmpDir('audio-routes-')
process.env.VOID_DATA_DIR = DATA

const http = require('http')
const express = require('express')
const { errorHandler } = require('../../server/middleware/error-handler')
const audioRoutes = require('../../server/routes/audio')

const LIBRARY = path.join(DATA, 'audio', 'library')
fs.mkdirSync(LIBRARY, { recursive: true })
fs.writeFileSync(path.join(LIBRARY, 'index.json'), JSON.stringify({ version: 2, moods: {}, tracks: [{ id: 't1', mood: 'ambient' }] }))
fs.writeFileSync(path.join(LIBRARY, 't1.json'), JSON.stringify({ id: 't1', mood: 'ambient' }))
fs.writeFileSync(path.join(LIBRARY, 't1.js'), 'window.initToneJsEngine = () => {}')
// What a traversal out of the library would reach
for (const ext of ['json', 'js']) fs.writeFileSync(path.join(DATA, 'audio', `secret.${ext}`), JSON.stringify({ id: 'secret', mood: 'ambient' }))

// Sends the path exactly as written: fetch would resolve '..' and '%2e%2e' segments away before sending
const start = async (t) => {
  const app = express()
  app.use(express.json())
  app.use('/api/audio', audioRoutes)
  app.use(errorHandler)
  const { port } = await listen(app, t)
  t.mock.method(console, 'log', () => {})
  t.mock.method(console, 'error', () => {})
  return (method, route, body) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: `/api/audio${route}`, headers: { 'content-type': 'application/json' } }, res => {
      let data = ''
      res.on('data', chunk => { data += chunk })
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(data) }))
    })
    req.on('error', reject)
    req.end(body ? JSON.stringify(body) : undefined)
  })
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
    ['POST', '/library/no-such-track/reclassify', { mood: 'ambient' }, 404, 'Track not found'],
    ['POST', '/library/no-such-track/update', { rating: 3 }, 404, 'Track not found'],
    ['DELETE', '/library/no-such-track', null, 404, 'Track not found'],
    ['POST', '/training/feedback', { moodSlug: 'ambient', trackId: 'no-such-track', rating: 3 }, 404, 'Track not found'],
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

test('a track id that is not a plain id is refused by every library and training route', async (t) => {
  const call = await start(t)
  const before = listFiles(DATA)
  const invalid = { success: false, error: 'Invalid track id' }

  for (const id of HOSTILE_STRINGS) {
    // In a path the id travels percent-encoded and Express decodes it
    const segment = encodeURIComponent(id)
    const inPath = [
      ['GET', `/library/${segment}`],
      ['GET', `/library/${segment}/analysis`],
      ['POST', `/library/${segment}/reclassify`, { mood: 'ambient' }],
      ['POST', `/library/${segment}/update`, { favorite: true }],
      ['POST', `/library/${segment}/approve`],
      ['PUT', `/library/${segment}/code`, { code: 'note("c")' }],
      ['DELETE', `/library/${segment}`]
    ]
    const inBody = [
      ['POST', '/training/save-track', { moodSlug: 'ambient', trackId: id, audioCode: 'window.x = 1' }],
      ['POST', '/training/feedback', { moodSlug: 'ambient', trackId: id, rating: 5 }],
      ['POST', '/training/analyze', { moodSlug: 'ambient', trackIds: [id] }]
    ]
    for (const [method, route, body] of [...inPath, ...inBody]) {
      assert.deepEqual(await call(method, route, body), { status: 400, body: invalid }, `${method} ${route.slice(0, 80)}`)
    }
  }
  // Dot segments spelled with percent-encoded dots, too
  for (const route of ['/library/%2e%2e', '/library/%2E%2E%2Fsecret', '/library/..%2Fsecret']) {
    assert.deepEqual(await call('GET', route), { status: 400, body: invalid }, route)
    assert.deepEqual(await call('DELETE', route), { status: 400, body: invalid }, route)
  }
  assert.deepEqual(listFiles(DATA), before)
})

test('approving is for tracks from a peer that wait for review', async (t) => {
  const call = await start(t)
  assert.deepEqual(await call('POST', '/library/t1/approve'), { status: 409, body: { success: false, error: 'This track is not waiting for review' } })
  assert.deepEqual(await call('POST', '/library/no-such-track/approve'), { status: 404, body: { success: false, error: 'Track not found' } })

  const peerTrack = { id: 'fed_0123456789abcdef01234567', mood: 'ambient', source: 'federation', provenance: { sourceServerId: 'void-remote01' }, review: { status: 'pending' } }
  const index = JSON.parse(fs.readFileSync(path.join(LIBRARY, 'index.json'), 'utf8'))
  fs.writeFileSync(path.join(LIBRARY, 'index.json'), JSON.stringify({ ...index, tracks: [...index.tracks, peerTrack] }))
  fs.writeFileSync(path.join(LIBRARY, `${peerTrack.id}.json`), JSON.stringify(peerTrack))
  fs.writeFileSync(path.join(LIBRARY, `${peerTrack.id}.js`), 'Tone.Transport.bpm.value = 90')

  const approved = await call('POST', `/library/${peerTrack.id}/approve`)
  assert.equal(approved.status, 200)
  assert.equal(approved.body.track.review.status, 'approved')
  assert.equal(approved.body.track.fingerprint.bpm, 90)
  assert.equal(approved.body.track.audioCode, undefined)
  assert.equal((await call('POST', `/library/${peerTrack.id}/approve`)).status, 409)
})

test('tracks are created from code with an engine, Tone.js by default; old tracks read as Tone.js', async (t) => {
  const call = await start(t)
  t.mock.method(require('../../server/services/audit-log'), 'record', async () => null)
  assert.equal((await call('GET', '/library/t1')).body.track.engine, 'tone')
  assert.ok((await call('GET', '/library')).body.tracks.every(track => typeof track.engine === 'string'))

  const created = await call('POST', '/library', { code: 'note("c3 e3").s("sine")', engine: 'strudel', mood: 'ambient' })
  assert.equal(created.status, 201)
  const { track } = created.body
  assert.match(track.id, /^strudel-\d{4}-\d{2}-\d{2}-[0-9a-f]{6}$/)
  assert.deepEqual([track.engine, track.mood, track.source, track.fingerprint], ['strudel', 'ambient', 'manual', null])
  assert.equal(fs.readFileSync(path.join(LIBRARY, `${track.id}.js`), 'utf8'), 'note("c3 e3").s("sine")')

  const tone = await call('POST', '/library', { code: 'Tone.Transport.bpm.value = 100' })
  assert.deepEqual([tone.body.track.engine, tone.body.track.fingerprint.bpm], ['tone', 100])

  assert.equal((await call('POST', '/library', { code: 'x', engine: 'csound' })).status, 400)
  assert.equal((await call('POST', '/library', { code: '  ' })).status, 400)
  assert.equal((await call('POST', '/library', { code: 'x', mood: '../etc' })).status, 400)
})

test('a track\'s code and engine can be replaced; not while it waits for review', async (t) => {
  const call = await start(t)
  t.mock.method(require('../../server/services/audit-log'), 'record', async () => null)
  const { track } = (await call('POST', '/library', { code: 'Tone.Transport.bpm.value = 80' })).body

  const saved = await call('PUT', `/library/${track.id}/code`, { code: 'note("a2").s("square")', engine: 'strudel' })
  assert.equal(saved.status, 200)
  assert.deepEqual([saved.body.track.engine, saved.body.track.fingerprint, saved.body.track.audioCode], ['strudel', null, 'note("a2").s("square")'])
  assert.ok(Date.parse(saved.body.track.codeUpdatedAt))
  assert.equal(fs.readFileSync(path.join(LIBRARY, `${track.id}.js`), 'utf8'), 'note("a2").s("square")')
  assert.equal(JSON.parse(fs.readFileSync(path.join(LIBRARY, `${track.id}.json`), 'utf8')).engine, 'strudel')
  // The engine stays when only the code is sent
  assert.equal((await call('PUT', `/library/${track.id}/code`, { code: 'note("b2")' })).body.track.engine, 'strudel')

  assert.equal((await call('PUT', '/library/no-such-track/code', { code: 'x' })).status, 404)
  assert.equal((await call('PUT', `/library/${track.id}/code`, { code: 'x', engine: 'nope' })).status, 400)

  const peerTrack = { id: 'fed_aaaaaaaaaaaaaaaaaaaaaaaa', mood: 'ambient', source: 'federation', review: { status: 'pending' } }
  const index = JSON.parse(fs.readFileSync(path.join(LIBRARY, 'index.json'), 'utf8'))
  fs.writeFileSync(path.join(LIBRARY, 'index.json'), JSON.stringify({ ...index, tracks: [...index.tracks, peerTrack] }))
  fs.writeFileSync(path.join(LIBRARY, `${peerTrack.id}.json`), JSON.stringify(peerTrack))
  fs.writeFileSync(path.join(LIBRARY, `${peerTrack.id}.js`), 'note("c")')
  assert.equal((await call('PUT', `/library/${peerTrack.id}/code`, { code: 'note("d")' })).status, 409)
  assert.equal(fs.readFileSync(path.join(LIBRARY, `${peerTrack.id}.js`), 'utf8'), 'note("c")')
})
