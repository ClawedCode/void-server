// Offline audio rendering of library tracks over HTTP, with the real service and library in a throwaway
// data dir and a fake page runner: owner auth, bad ids, code checks (422 with lines), the queue (429),
// the atomic WAV write, the check result in the track metadata, progress events and the audit log.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')

// The library and audit log resolve data/ when loaded: point them at a fresh directory first
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'audio-render-routes-'))
process.env.VOID_DATA_DIR = DATA

const express = require('express')
const { loadOrCreateKey, getKey } = require('../../server/services/owner-key-service')
const { ownerGate } = require('../../server/middleware/owner-gate')
const { errorHandler } = require('../../server/middleware/error-handler')
const { createJsonBodyParser } = require('../../server/middleware/body-parser')
const { createAudioRenderRoutes } = require('../../server/routes/audio-render')
const { createAudioRenderService } = require('../../server/services/audio-render-service')
const { parseWav } = require('../../server/lib/audio/wav')
const audit = require('../../server/services/audit-log')

loadOrCreateKey(fs.mkdtempSync(path.join(os.tmpdir(), 'audio-render-routes-key-')))

const LIBRARY = path.join(DATA, 'audio', 'library')
const MELODY = "const synth = new Tone.Synth().toDestination()\nsynth.triggerAttackRelease('C4', '8n', 0)\n"
const TRACKS = {
  melody: MELODY,
  second: MELODY,
  third: MELODY,
  'with-duration': `window.audioDuration = 12\n${MELODY}`,
  broken: "new Tone.Synth().toDestination()\n\nfetch('/notes.json')\n",
  'no-code': null
}
fs.mkdirSync(LIBRARY, { recursive: true })
fs.writeFileSync(path.join(LIBRARY, 'index.json'), JSON.stringify({
  version: 2,
  moods: {},
  tracks: Object.keys(TRACKS).map(id => ({ id, mood: 'ambient', rating: null }))
}))
for (const [id, code] of Object.entries(TRACKS)) {
  fs.writeFileSync(path.join(LIBRARY, `${id}.json`), JSON.stringify({ id, mood: 'ambient', rating: null }))
  if (code) fs.writeFileSync(path.join(LIBRARY, `${id}.js`), code)
}

const tone = (seconds, sampleRate) =>
  Float32Array.from({ length: Math.round(seconds * sampleRate) }, (_, i) => 0.5 * Math.sin((2 * Math.PI * 440 * i) / sampleRate))

// Renders a 440 Hz tone; `gate` holds every render until released
const fakeRunner = () => {
  const calls = []
  let release = null
  let gate = null
  return {
    calls,
    hold: () => { gate = new Promise(resolve => { release = resolve }) },
    release: () => { gate = null; release?.() },
    render: async (params, { onProgress }) => {
      calls.push(params)
      onProgress(0.5)
      if (gate) await gate
      if (params.code.includes('throw')) {
        const err = new Error('ReferenceError: nope is not defined (line 2)')
        err.status = 422
        err.line = 2
        throw err
      }
      const samples = tone(params.durationSec, params.sampleRate)
      return { sampleRate: params.sampleRate, channelData: Array.from({ length: params.channels }, () => samples), pageErrors: [] }
    },
    close: async () => {}
  }
}

const startApp = async (t, { maxPending = 3 } = {}) => {
  t.mock.method(console, 'log', () => {})
  t.mock.method(console, 'error', () => {})
  const runner = fakeRunner()
  const events = []
  const service = createAudioRenderService({ runner, maxPending, broadcast: (event, payload) => events.push({ event, payload }) })
  const app = express()
  app.use(createJsonBodyParser(express, { getPlugins: () => [] }))
  app.use(ownerGate)
  app.use('/api/audio', createAudioRenderRoutes({ service }))
  app.use(errorHandler)
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  t.after(async () => {
    runner.release()
    await service.idle()
    await new Promise(resolve => { server.closeAllConnections(); server.close(resolve) })
  })
  const base = `http://127.0.0.1:${server.address().port}/api/audio`
  const call = async (method, route, body, { owner = true } = {}) => {
    const headers = { 'content-type': 'application/json', ...(owner ? { authorization: `Bearer ${getKey()}` } : {}) }
    const res = await fetch(`${base}${route}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
    const type = res.headers.get('content-type') || ''
    return { status: res.status, headers: res.headers, body: type.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer()) }
  }
  return { call, service, runner, events }
}

const readMeta = (id) => JSON.parse(fs.readFileSync(path.join(LIBRARY, `${id}.json`), 'utf8'))

test('every route needs the owner', async (t) => {
  const { call, runner } = await startApp(t)
  const routes = [['POST', '/render/check', { code: MELODY }], ['POST', '/library/melody/render', {}], ['GET', '/library/melody/render'], ['GET', '/library/melody/audio']]
  for (const [method, route, body] of routes) {
    assert.equal((await call(method, route, body, { owner: false })).status, 401, `${method} ${route}`)
  }
  assert.equal(runner.calls.length, 0)
})

test('check: valid code answers ok with the render it would make', async (t) => {
  const { call } = await startApp(t)
  const res = await call('POST', '/render/check', { code: `window.audioDuration = 9\n${MELODY}setTimeout(() => {}, 10)` })
  assert.equal(res.status, 200)
  assert.equal(res.body.success, true)
  assert.equal(res.body.ok, true)
  assert.deepEqual(res.body.options, { durationSec: 9, sampleRate: 44100, channels: 2 })
  assert.equal(res.body.warnings[0].code, 'wall-clock-timer')
})

test('check: code errors are 422 with lines; bad input is 400', async (t) => {
  const { call } = await startApp(t)
  const res = await call('POST', '/render/check', { code: TRACKS.broken })
  assert.equal(res.status, 422)
  assert.equal(res.body.success, false)
  assert.equal(res.body.line, 3)
  assert.deepEqual(res.body.errors.map(e => [e.line, e.code]), [[3, 'network']])

  const syntax = await call('POST', '/render/check', { code: 'new Tone.Synth().toDestination(\n' })
  assert.equal(syntax.status, 422)
  assert.equal(syntax.body.errors[0].code, 'syntax')

  assert.equal((await call('POST', '/render/check', {})).status, 400)
  assert.equal((await call('POST', '/render/check', { code: MELODY, sampleRate: 1000 })).status, 400)
  // Up to 200 KB of code fits the body limit and reaches the size check
  const big = await call('POST', '/render/check', { code: `${MELODY}//${'x'.repeat(210 * 1024)}` })
  assert.equal(big.status, 400)
  assert.match(big.body.error, /200 KB/)
})

test('render: writes data/audio/library/<id>.wav and the check result into the track metadata', async (t) => {
  const { call, service, runner, events } = await startApp(t)
  const auditCalls = t.mock.method(audit, 'record', async () => null)
  const res = await call('POST', '/library/melody/render', { durationSec: 1, sampleRate: 22050, channels: 1 })
  assert.equal(res.status, 202)
  assert.deepEqual(res.body, { success: true, trackId: 'melody', engine: 'tone', status: 'queued', options: { durationSec: 1, sampleRate: 22050, channels: 1 } })
  await service.idle()

  assert.equal(runner.calls[0].code, MELODY)
  assert.deepEqual([runner.calls[0].durationSec, runner.calls[0].sampleRate, runner.calls[0].channels], [1, 22050, 1])
  const wav = parseWav(fs.readFileSync(path.join(LIBRARY, 'melody.wav')))
  assert.equal(wav.sampleRate, 22050)
  assert.equal(wav.channels, 1)
  assert.equal(wav.samples.length, 22050)
  assert.deepEqual(fs.readdirSync(LIBRARY).filter(n => n.includes('tmp')), [], 'no temporary files left')

  const { render } = readMeta('melody')
  assert.equal(render.file, 'melody.wav')
  assert.equal(render.format, 'wav')
  assert.equal(render.engine, 'tone')
  assert.deepEqual([render.durationSec, render.sampleRate, render.channels], [1, 22050, 1])
  assert.match(render.codeSha256, /^[0-9a-f]{64}$/)
  assert.equal(render.size, fs.statSync(path.join(LIBRARY, 'melody.wav')).size)
  assert.equal(render.check.ok, true)
  assert.deepEqual(render.check.issues, [])
  assert.ok(render.check.stats.rmsDbfs < -8 && render.check.stats.rmsDbfs > -10)
  assert.ok(render.renderedAt)
  // The index entry carries it too
  const index = JSON.parse(fs.readFileSync(path.join(LIBRARY, 'index.json'), 'utf8'))
  assert.equal(index.tracks.find(tr => tr.id === 'melody').render.file, 'melody.wav')

  // The track GET (library service) shows it, and the audio streams back
  const audio = await call('GET', '/library/melody/audio')
  assert.equal(audio.status, 200)
  assert.equal(audio.headers.get('content-type'), 'audio/wav')
  assert.equal(audio.headers.get('x-content-type-options'), 'nosniff')
  assert.equal(audio.body.length, render.size)

  const statuses = events.filter(e => e.event === 'audio-render:progress').map(e => e.payload.status)
  assert.deepEqual([statuses[0], statuses[statuses.length - 1]], ['queued', 'done'])
  assert.ok(statuses.includes('rendering'))
  assert.equal(events[events.length - 1].payload.render.file, 'melody.wav')

  assert.equal(auditCalls.mock.callCount(), 1)
  const [, action, target, detail] = auditCalls.mock.calls[0].arguments
  assert.equal(action, 'audio.render')
  assert.equal(target, 'melody')
  assert.deepEqual(detail, { durationSec: 1, sampleRate: 22050, channels: 1, engine: 'tone' })
})

test('render: the duration defaults to window.audioDuration in the track code', async (t) => {
  const { call, service, runner } = await startApp(t)
  assert.equal((await call('POST', '/library/with-duration/render', { sampleRate: 22050 })).status, 202)
  await service.idle()
  assert.equal(runner.calls[0].durationSec, 12)
  assert.equal(runner.calls[0].channels, 2)
  assert.equal(parseWav(fs.readFileSync(path.join(LIBRARY, 'with-duration.wav'))).channels, 2)
})

test('render: bad ids, missing tracks, missing code, bad code and bad options are refused up front', async (t) => {
  const { call, runner } = await startApp(t)
  assert.equal((await call('POST', '/library/bad.id/render', {})).status, 400)
  assert.equal((await call('POST', '/library/..%2F..%2Fetc/render', {})).status, 400)
  assert.equal((await call('POST', '/library/nope/render', {})).status, 404)
  const noCode = await call('POST', '/library/no-code/render', {})
  assert.equal(noCode.status, 404)
  assert.match(noCode.body.error, /no code/)
  const broken = await call('POST', '/library/broken/render', {})
  assert.equal(broken.status, 422)
  assert.equal(broken.body.line, 3)
  assert.equal((await call('POST', '/library/melody/render', { durationSec: 400 })).status, 400)
  assert.equal((await call('POST', '/library/melody/render', { channels: 6 })).status, 400)
  assert.equal((await call('GET', '/library/bad.id/audio')).status, 400)
  assert.equal((await call('GET', '/library/no-code/audio')).status, 404)
  assert.equal(runner.calls.length, 0)
})

test('one render at a time, a small queue, then 429; the same track twice is 409', async (t) => {
  const { call, service, runner } = await startApp(t, { maxPending: 2 })
  runner.hold()
  assert.equal((await call('POST', '/library/melody/render', { durationSec: 1, sampleRate: 22050 })).status, 202)
  assert.equal((await call('POST', '/library/second/render', { durationSec: 1, sampleRate: 22050 })).status, 202)
  const again = await call('POST', '/library/second/render', { durationSec: 1 })
  assert.equal(again.status, 409)
  const full = await call('POST', '/library/third/render', { durationSec: 1 })
  assert.equal(full.status, 429)
  assert.match(full.body.error, /queue is full/)

  const status = await call('GET', '/library/second/render')
  assert.equal(status.status, 200)
  assert.equal(status.body.job.status, 'queued')
  assert.equal(runner.calls.length, 1, 'the second waits for the first')

  runner.release()
  await service.idle()
  assert.equal(runner.calls.length, 2)
  assert.equal((await call('GET', '/library/second/render')).body.job, null)
})

test('a render that fails keeps the old audio and reports the error with its line', async (t) => {
  const { call, service, events } = await startApp(t)
  fs.writeFileSync(path.join(LIBRARY, 'third.js'), `${MELODY}throw new Error('x')\n`)
  fs.writeFileSync(path.join(LIBRARY, 'third.wav'), 'previous audio')
  assert.equal((await call('POST', '/library/third/render', { durationSec: 1 })).status, 202)
  await service.idle()
  assert.equal(fs.readFileSync(path.join(LIBRARY, 'third.wav'), 'utf8'), 'previous audio')
  assert.equal(readMeta('third').render, undefined)
  const failed = events.filter(e => e.payload.trackId === 'third').pop().payload
  assert.equal(failed.status, 'failed')
  assert.equal(failed.line, 2)
  assert.match(failed.error, /nope is not defined/)
  const status = await call('GET', '/library/third/render')
  assert.equal(status.body.job.status, 'failed')
  fs.writeFileSync(path.join(LIBRARY, 'third.js'), MELODY)
})
