// The plugin entry and its owner routes end to end (express on loopback) through the real loader context, the
// real "audio" capability over an in-memory library, and the real engine layer with a fake runner standing in
// for `say` (it answers the voice list and writes a synthetic WAV). No engine, ffmpeg or network is needed.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const express = require('express')
const { buildPluginContext } = require('../../../server/plugin-loader')
const { errorHandler } = require('../../../server/middleware/error-handler')
const { parseWav, encodeWav } = require('../../../server/lib/audio/wav')
const plugin = require('../server')
const { until } = require('../../../tests/unit/helpers/until')

const SR = 16000
const SAY_LIST = 'Albert              en_US    # Hello! My name is Albert.\nEddy (English (UK)) en_GB    # Hello!\n'
const MODEL_NAME = 'voice-a.onnx'

// Speech-like test signal: a 150 Hz buzz with a few formant-ish partials, swelling and fading
const speechWav = (seconds) => {
  const samples = new Float32Array(Math.round(seconds * SR))
  for (let i = 0; i < samples.length; i++) {
    const t = i / SR
    const env = Math.sin((Math.PI * i) / samples.length)
    samples[i] = 0.3 * env * (Math.sin(2 * Math.PI * 150 * t) + 0.5 * Math.sin(2 * Math.PI * 700 * t) + 0.3 * Math.sin(2 * Math.PI * 2200 * t))
  }
  return encodeWav({ sampleRate: SR, samples })
}

let server = null
let call = null
let dataRoot = null
let gate = null
const runs = []
const audits = []
const events = []
const library = { tracks: [], files: new Map() }

// The runner `say` would get: voice list, or speech written to the --output-file it was given
const run = async (file, args) => {
  runs.push({ file, args })
  if (args.includes('?')) return { ok: true, code: 0, stdout: SAY_LIST, stderr: '' }
  if (gate) await gate.promise
  const text = fs.readFileSync(args.find(a => a.startsWith('--input-file=')).slice('--input-file='.length), 'utf8')
  if (text.includes('BREAK')) return { ok: false, code: 1, stdout: '', stderr: 'say: voice data missing' }
  const out = args.find(a => a.startsWith('--output-file=')).slice('--output-file='.length)
  fs.writeFileSync(out, speechWav(text.includes('LONG') ? 91 : 0.5))
  return { ok: true, code: 0, stdout: '', stderr: '' }
}

const fakeLibrary = (dir) => ({
  getAllTracks: async () => library.tracks,
  findTrackAudio: async (id) => {
    const file = library.files.get(id)
    return file ? { file, ext: path.extname(file).slice(1), size: fs.statSync(file).size } : null
  },
  addAudioTrack: async (id, wav, metadata) => {
    const file = path.join(dir, `${id}.wav`)
    fs.writeFileSync(file, wav)
    library.files.set(id, file)
    const track = { id, mood: 'content-aware', generatedAt: new Date().toISOString(), ...metadata }
    library.tracks.push(track)
    return track
  }
})

const addLibraryFile = (id, ext, bytes) => {
  const file = path.join(dataRoot, 'library', `${id}.${ext}`)
  fs.writeFileSync(file, bytes)
  library.files.set(id, file)
  library.tracks.push({ id, mood: 'calm', source: 'manual', generatedAt: '2026-01-01T00:00:00Z' })
}

const loadPlugin = async (root) => {
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'manifest.json'), 'utf8'))
  const context = buildPluginContext({
    manifest,
    pluginName: 'void-plugin-vocals',
    mountPath: '/vocals',
    core: {
      dataRoot: root,
      express,
      audioLibrary: fakeLibrary(path.join(root, 'library')),
      features: { isEnabled: () => true, subscribe: () => () => {} },
      audit: { record: (req, action, target, detail) => audits.push({ action, target, detail, actor: req?.auditActor }) }
    }
  })
  context.guards.requireOwner = (req, res, next) => (req.get('x-owner') === 'yes' ? next() : res.status(401).json({ success: false, error: 'Owner key required' }))
  context.services.broadcast = (event, payload) => events.push({ event, payload })
  const app = express()
  app.use(express.json())
  await plugin(app, context, { run, platform: 'darwin', which: (name) => (name === 'say' ? '/usr/bin/say' : null), tmpRoot: fs.mkdtempSync(path.join(os.tmpdir(), 'vocals-tmp-')) })
  app.use(errorHandler)
  return { app }
}

test.before(async () => {
  dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vocals-routes-'))
  fs.mkdirSync(path.join(dataRoot, 'library'))
  // A take left rendering by a "restart" before the plugin loads
  fs.mkdirSync(path.join(dataRoot, 'void-plugin-vocals', 'takes'), { recursive: true })
  fs.writeFileSync(path.join(dataRoot, 'void-plugin-vocals', 'takes', 'take-20261201-abcdef.json'), JSON.stringify({ id: 'take-20261201-abcdef', status: 'rendering', text: 'old', createdAt: '2026-12-01T00:00:00Z' }))

  const loaded = await loadPlugin(dataRoot)
  server = await new Promise(resolve => { const s = loaded.app.listen(0, '127.0.0.1', () => resolve(s)) })
  const { port } = server.address()
  call = async (method, route, body, { owner = true } = {}) => {
    const res = await fetch(`http://127.0.0.1:${port}/api/vocals${route}`, {
      method,
      headers: { 'content-type': 'application/json', ...(owner ? { 'x-owner': 'yes' } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body)
    })
    const buffer = Buffer.from(await res.arrayBuffer())
    let json = null
    try { json = JSON.parse(buffer.toString('utf8')) } catch { /* a WAV */ }
    return { status: res.status, body: json, buffer, headers: res.headers }
  }
})

test.after(async () => {
  await new Promise(resolve => server.close(resolve))
  fs.rmSync(dataRoot, { recursive: true, force: true })
})

const waitFor = async (id, statuses = ['done', 'failed']) => {
  for (let i = 0; i < 400; i++) {
    const { body } = await call('GET', `/takes/${id}`)
    if (statuses.includes(body.take.status)) return body.take
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  throw new Error(`take ${id} never finished`)
}

const render = async (input) => {
  const { status, body } = await call('POST', '/takes', input)
  assert.equal(status, 202, JSON.stringify(body))
  return waitFor(body.take.id)
}

test('every route needs the owner', async () => {
  for (const [method, route] of [['GET', '/engines'], ['GET', '/engines/say/voices'], ['GET', '/takes'], ['POST', '/takes'], ['PUT', '/settings'], ['GET', '/carriers']]) {
    assert.equal((await call(method, route, method === 'GET' ? undefined : {}, { owner: false })).status, 401, `${method} ${route}`)
  }
})

test('a take left rendering by a restart is marked interrupted', async () => {
  const { body } = await call('GET', '/takes/take-20261201-abcdef')
  assert.equal(body.take.status, 'failed')
  assert.match(body.take.error, /restart/)
})

test('GET /engines reports each engine with a reason, and the settings', async () => {
  const { status, body } = await call('GET', '/engines')
  assert.equal(status, 200)
  assert.deepEqual(body.engines.map(e => [e.id, e.available]), [['say', true], ['espeak', false], ['piper', false]])
  assert.match(body.engines[1].reason, /not installed/)
  assert.deepEqual(body.settings, { piperModel: null })
})

test('GET /engines/:id/voices lists the engine\'s voices; bad or missing engines say why', async () => {
  const { body } = await call('GET', '/engines/say/voices')
  assert.deepEqual(body.voices.map(v => v.id), ['Albert', 'Eddy (English (UK))'])
  assert.equal((await call('GET', '/engines/espeak/voices')).status, 503)
  assert.equal((await call('GET', '/engines/nope/voices')).status, 400)
})

test('POST /takes validates the request before queuing anything', async () => {
  const before = runs.filter(r => !r.args.includes('?')).length
  const cases = [
    [{}, 400],
    [{ text: '', engine: 'say', voice: 'Albert' }, 400],
    [{ text: 'x'.repeat(1001), engine: 'say', voice: 'Albert' }, 400],
    [{ text: 'hi', engine: 'say', voice: 'Nobody' }, 400],
    [{ text: 'hi', engine: 'say', voice: '--output-file=/etc/passwd' }, 400],
    [{ text: 'hi', engine: 'espeak', voice: 'en-us' }, 503],
    [{ text: 'hi', engine: 'say', voice: 'Albert', extra: 1 }, 400],
    [{ text: 'hi', engine: 'say', voice: 'Albert', carrier: { type: 'synth', notes: 'H9' } }, 400],
    [{ text: 'hi', engine: 'say', voice: 'Albert', vocoder: { bands: 99 } }, 400],
    [{ text: 'hi', engine: 'say', voice: 'Albert', carrier: { type: 'library', trackId: 'missing' } }, 404]
  ]
  for (const [input, expected] of cases) assert.equal((await call('POST', '/takes', input)).status, expected, JSON.stringify(input).slice(0, 80))
  assert.equal(runs.filter(r => !r.args.includes('?')).length, before, 'nothing was synthesized')
})

test('a spoken take renders to a normalised WAV served for preview', async () => {
  audits.length = 0
  events.length = 0
  const take = await render({ text: 'Hello "; rm -rf ~ #', engine: 'say', voice: 'Albert' })
  assert.equal(take.status, 'done')
  assert.equal(take.carrier.type, 'none')
  assert.equal(take.sampleRate, SR)
  assert.equal(take.durationSec, 0.5)

  const audio = await call('GET', `/takes/${take.id}/audio`)
  assert.equal(audio.status, 200)
  assert.equal(audio.headers.get('content-type'), 'audio/wav')
  assert.equal(audio.headers.get('x-content-type-options'), 'nosniff')
  const decoded = parseWav(audio.buffer)
  const peak = decoded.samples.reduce((m, v) => Math.max(m, Math.abs(v)), 0)
  assert.ok(peak <= 10 ** (-1 / 20) + 1e-3 && peak > 0.85, `peak ${peak}`)

  // The text never reaches the audit log or the socket
  assert.deepEqual(audits.map(a => a.action), ['plugin.vocals.take.create'])
  assert.deepEqual(audits[0].detail, { engine: 'say', voice: 'Albert', carrier: 'none', textLength: 19 })
  // The broadcast follows the write that stores 'done' (takes.js setStatus), so a read can see 'done' first
  await until(() => events.some(e => e.payload.status === 'done'), 'the done broadcast')
  assert.deepEqual(events.map(e => e.payload.status), ['queued', 'rendering', 'done'])
  assert.ok(events.every(e => e.event === 'take' && Object.keys(e.payload).join() === 'id,status'))

  const file = path.join(dataRoot, 'void-plugin-vocals', 'takes', `${take.id}.json`)
  assert.equal(fs.statSync(file).mode & 0o777, 0o600)
})

test('a sung take vocodes the speech onto a synth chord or sequence', async () => {
  const spoken = await render({ text: 'sing', engine: 'say', voice: 'Albert' })
  const sung = await render({ text: 'sing', engine: 'say', voice: 'Albert', carrier: { type: 'synth', notes: 'C3+E3+G3:1 A2:1', waveform: 'pulse', bpm: 100 }, vocoder: { bands: 24, formantShift: 2, mix: 0.9, peakDb: -3 } })
  assert.equal(sung.status, 'done', sung.error)
  assert.deepEqual(sung.carrier, { type: 'synth', notes: 'C3+E3+G3:1 A2:1', waveform: 'pulse', bpm: 100 })
  assert.deepEqual(sung.vocoder, { bands: 24, formantShift: 2, mix: 0.9, peakDb: -3 })
  const a = parseWav((await call('GET', `/takes/${spoken.id}/audio`)).buffer).samples
  const b = parseWav((await call('GET', `/takes/${sung.id}/audio`)).buffer).samples
  assert.equal(a.length, b.length)
  assert.notDeepEqual(a, b)
  assert.ok(b.reduce((m, v) => Math.max(m, Math.abs(v)), 0) <= 10 ** (-3 / 20) + 1e-3)
})

test('a library WAV can be the carrier; other formats are refused', async () => {
  addLibraryFile('pad-wav', 'wav', encodeWav({ sampleRate: 8000, samples: new Float32Array(4000).map((_, i) => Math.sin(i / 3)) }))
  addLibraryFile('pad-mp3', 'mp3', Buffer.from('ID3 not really'))

  const { body } = await call('GET', '/carriers')
  assert.deepEqual(body.tracks.map(t => t.id), ['pad-wav'])

  const take = await render({ text: 'pad', engine: 'say', voice: 'Albert', carrier: { type: 'library', trackId: 'pad-wav' } })
  assert.equal(take.status, 'done', take.error)
  assert.equal((await call('POST', '/takes', { text: 'pad', engine: 'say', voice: 'Albert', carrier: { type: 'library', trackId: 'pad-mp3' } })).status, 415)
})

test('a failing engine or too long a speech fails the take with the reason', async () => {
  const broken = await render({ text: 'BREAK', engine: 'say', voice: 'Albert' })
  assert.equal(broken.status, 'failed')
  assert.match(broken.error, /macOS say failed \(exit 1\): say: voice data missing/)
  const long = await render({ text: 'LONG', engine: 'say', voice: 'Albert' })
  assert.equal(long.status, 'failed')
  assert.match(long.error, /at most 90 s/)
  assert.equal((await call('GET', `/takes/${long.id}/audio`)).status, 409)
})

test('save puts a finished take into the audio library once', async () => {
  audits.length = 0
  const take = await render({ text: 'keep me', engine: 'say', voice: 'Eddy (English (UK))' })
  const { status, body } = await call('POST', `/takes/${take.id}/save`)
  assert.equal(status, 200)
  assert.match(body.track.id, /^vocals-\d{8}-[0-9a-f]{6}$/)
  assert.equal(body.track.source, 'plugin:void-plugin-vocals')
  assert.equal(body.take.libraryTrackId, body.track.id)
  assert.deepEqual(fs.readFileSync(library.files.get(body.track.id)), (await call('GET', `/takes/${take.id}/audio`)).buffer)
  assert.deepEqual(audits.map(a => a.action), ['plugin.vocals.take.create', 'audio.library.add', 'plugin.vocals.take.save'])
  assert.deepEqual(audits[1].actor, { type: 'plugin', label: 'void-plugin-vocals' })

  assert.equal((await call('POST', `/takes/${take.id}/save`)).status, 409)
  const failed = (await call('GET', '/takes')).body.takes.find(t => t.status === 'failed')
  assert.equal((await call('POST', `/takes/${failed.id}/save`)).status, 409)
})

test('takes are listed newest first; delete removes the take and its audio', async () => {
  const { body } = await call('GET', '/takes')
  const times = body.takes.map(t => t.createdAt)
  assert.deepEqual(times, [...times].sort().reverse())
  const target = body.takes.find(t => t.status === 'done')
  assert.equal((await call('DELETE', `/takes/${target.id}`)).status, 200)
  assert.equal((await call('GET', `/takes/${target.id}`)).status, 404)
  assert.equal(fs.existsSync(path.join(dataRoot, 'void-plugin-vocals', 'takes', `${target.id}.wav`)), false)
  assert.equal(audits.at(-1).action, 'plugin.vocals.take.delete')
  for (const bad of ['..%2Fsettings', 'take-1', 'x'.repeat(90)]) assert.equal((await call('GET', `/takes/${bad}`)).status, 400, bad)
})

test('the queue holds at most 3 waiting takes', async () => {
  let open
  gate = { promise: new Promise(resolve => { open = resolve }) }
  const ids = []
  for (let i = 0; i < 4; i++) {
    const { status, body } = await call('POST', '/takes', { text: `queued ${i}`, engine: 'say', voice: 'Albert' })
    assert.equal(status, 202)
    ids.push(body.take.id)
  }
  // One rendering (held at the gate) plus three waiting: the next is refused
  const refused = await call('POST', '/takes', { text: 'one too many', engine: 'say', voice: 'Albert' })
  assert.equal(refused.status, 429)
  // A queued take can be deleted before it renders; the rendering one cannot
  assert.equal((await call('DELETE', `/takes/${ids[0]}`)).status, 409)
  assert.equal((await call('DELETE', `/takes/${ids[3]}`)).status, 200)
  gate = null
  open()
  for (const id of ids.slice(0, 3)) assert.equal((await waitFor(id)).status, 'done')
})

test('PUT /settings takes an absolute path to an existing .onnx model, or null', async () => {
  const model = path.join(dataRoot, MODEL_NAME)
  fs.writeFileSync(model, 'onnx')
  for (const piperModel of ['relative/voice.onnx', path.join(dataRoot, 'missing.onnx'), path.join(dataRoot, 'library'), `${model}\n`, 42]) {
    assert.equal((await call('PUT', '/settings', { piperModel })).status, 400, String(piperModel))
  }
  assert.equal((await call('PUT', '/settings', { other: 1 })).status, 400)
  const saved = await call('PUT', '/settings', { piperModel: model })
  assert.deepEqual(saved.body.settings, { piperModel: model })
  assert.deepEqual(audits.at(-1), { action: 'plugin.vocals.settings.update', target: null, detail: { keys: ['piperModel'] }, actor: undefined })
  const file = path.join(dataRoot, 'void-plugin-vocals', 'settings.json')
  assert.equal(fs.statSync(file).mode & 0o777, 0o600)
  assert.deepEqual((await call('PUT', '/settings', { piperModel: null })).body.settings, { piperModel: null })
})
