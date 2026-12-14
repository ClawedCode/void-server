// Audio engines over HTTP with the real render service and library in a throwaway data dir and fake
// engines: the registry, GET /api/audio/engines, dispatch of checks and renders on the track's engine
// (a WAV path result included), a missing engine (503), install/remove/build/preview routes and their gates.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'audio-engines-'))
process.env.VOID_DATA_DIR = DATA

const express = require('express')
const { loadOrCreateKey, getKey } = require('../../server/services/owner-key-service')
const { ownerGate } = require('../../server/middleware/owner-gate')
const { errorHandler } = require('../../server/middleware/error-handler')
const { createJsonBodyParser } = require('../../server/middleware/body-parser')
const { createAudioRenderRoutes } = require('../../server/routes/audio-render')
const { createAudioRenderService } = require('../../server/services/audio-render-service')
const { createEngineRegistry, ENGINE_IDS, engineOf, assertEngineId } = require('../../server/lib/audio-render/engines')
const { createToneEngine } = require('../../server/lib/audio-render/tone-engine')
const { encodeWav, parseWav } = require('../../server/lib/audio/wav')
const audit = require('../../server/services/audit-log')

loadOrCreateKey(fs.mkdtempSync(path.join(os.tmpdir(), 'audio-engines-key-')))
process.on('exit', () => fs.rmSync(DATA, { recursive: true, force: true }))

const LIBRARY = path.join(DATA, 'audio', 'library')
const STRUDEL = 'note("c3 e3 g3").s("sawtooth")'
const TONE = "const synth = new Tone.Synth().toDestination()\nsynth.triggerAttackRelease('C4', '8n', 0)\n"
const TRACKS = { pattern: ['strudel', STRUDEL], melody: [undefined, TONE], scd: ['supercollider', '{ SinOsc.ar(440) }.play'] }
fs.mkdirSync(LIBRARY, { recursive: true })
fs.writeFileSync(path.join(LIBRARY, 'index.json'), JSON.stringify({
  version: 2,
  moods: {},
  tracks: Object.entries(TRACKS).map(([id, [engine]]) => ({ id, mood: 'ambient', ...(engine ? { engine } : {}) }))
}))
for (const [id, [engine, code]] of Object.entries(TRACKS)) {
  fs.writeFileSync(path.join(LIBRARY, `${id}.json`), JSON.stringify({ id, mood: 'ambient', ...(engine ? { engine } : {}) }))
  fs.writeFileSync(path.join(LIBRARY, `${id}.js`), code)
}

const sine = (seconds, sampleRate, amp = 0.5) =>
  Float32Array.from({ length: Math.round(seconds * sampleRate) }, (_, i) => amp * Math.sin((2 * Math.PI * 440 * i) / sampleRate))

// A Strudel-like engine whose render writes a stereo WAV and answers with its path (as an external
// program would); install/uninstall flip `installed`
const fakeStrudel = ({ installed = true } = {}) => {
  const state = { installed, renders: [], installs: 0 }
  const engine = {
    id: 'strudel',
    name: 'Strudel',
    license: 'AGPL-3.0-or-later',
    source: 'https://codeberg.org/uzu/strudel',
    liveSupported: true,
    status: async () => ({ installed: state.installed, available: state.installed, version: '1.4.0', state: state.installed ? 'installed' : 'not-installed', reason: state.installed ? null : 'Strudel is not installed: install it from Settings › AI › Software' }),
    check: async (code) => (code.includes('github:')
      ? { ok: false, errors: [{ line: 1, column: 9, code: 'remote-url', message: 'Remote URLs and sample banks cannot be loaded' }], warnings: [] }
      : { ok: true, errors: [], warnings: [], samples: [] }),
    render: async (params) => {
      state.renders.push(params)
      params.onProgress(0.5)
      const wavPath = path.join(DATA, `strudel-${state.renders.length}.wav`)
      fs.writeFileSync(wavPath, encodeWav({ sampleRate: params.sampleRate, channelData: [sine(params.durationSec, params.sampleRate), sine(params.durationSec, params.sampleRate, 0.25)] }))
      return { wavPath, pageErrors: [] }
    },
    install: async ({ emit }) => { emit('fetching'); state.installs++; state.installed = true; return engine.status() },
    uninstall: async () => { state.installed = false; return engine.status() },
    loadBuild: async () => ({ version: '1.4.0', source: 'var strudel = {}' }),
    previewAssets: async (code) => ({ version: '1.4.0', warnings: [], samples: {}, code })
  }
  return { engine, state }
}

const fakeToneRunner = () => ({
  calls: [],
  render: async function (params) {
    this.calls.push(params)
    return { sampleRate: params.sampleRate, channelData: [sine(params.durationSec, params.sampleRate)], pageErrors: [] }
  },
  close: async () => {}
})

const startApp = async (t, { strudelInstalled = true } = {}) => {
  t.mock.method(console, 'log', () => {})
  const strudel = fakeStrudel({ installed: strudelInstalled })
  const engines = createEngineRegistry([createToneEngine({ runner: fakeToneRunner(), loadTone: () => ({ version: '15.0.0', source: '' }) }), strudel.engine])
  const service = createAudioRenderService({ engines, broadcast: () => {} })
  const app = express()
  app.use(createJsonBodyParser(express, { getPlugins: () => [] }))
  app.use(ownerGate)
  app.use('/api/audio', createAudioRenderRoutes({ service }))
  app.use(errorHandler)
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  t.after(async () => {
    await service.idle()
    await new Promise(resolve => { server.closeAllConnections(); server.close(resolve) })
  })
  const base = `http://127.0.0.1:${server.address().port}/api/audio`
  const call = async (method, route, body, { owner = true, headers = {} } = {}) => {
    const res = await fetch(`${base}${route}`, {
      method,
      headers: { 'content-type': 'application/json', ...(owner ? { authorization: `Bearer ${getKey()}` } : {}), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body)
    })
    const type = res.headers.get('content-type') || ''
    return { status: res.status, headers: res.headers, body: type.includes('json') ? await res.json() : await res.text() }
  }
  return { call, service, strudel }
}

test('registry: known ids, a 400 for an unknown id, a 503 for an engine this server does not have', async () => {
  assert.deepEqual(ENGINE_IDS, ['tone', 'strudel', 'supercollider'])
  assert.equal(engineOf({}), 'tone')
  assert.equal(engineOf({ engine: 'strudel' }), 'strudel')
  assert.equal(engineOf({ engine: 'nope' }), 'tone')
  assert.throws(() => assertEngineId('csound'), { status: 400 })
  const registry = createEngineRegistry([fakeStrudel().engine])
  assert.equal(registry.get('strudel').id, 'strudel')
  assert.throws(() => registry.get('supercollider'), { status: 503, message: /SuperCollider is not available in this version/ })
  assert.throws(() => registry.get('../x'), { status: 400 })
})

test('GET /engines lists every engine with what the UI needs to explain it; owner only', async (t) => {
  const { call } = await startApp(t, { strudelInstalled: false })
  assert.equal((await call('GET', '/engines', undefined, { owner: false })).status, 401)
  const res = await call('GET', '/engines')
  assert.equal(res.status, 200)
  const byId = Object.fromEntries(res.body.engines.map(e => [e.id, e]))
  assert.deepEqual(Object.keys(byId), ['tone', 'strudel', 'supercollider'])
  assert.deepEqual(byId.tone, { id: 'tone', name: 'Tone.js', license: 'MIT', source: 'https://github.com/Tonejs/Tone.js', version: '15.0.0', installed: true, available: true, reason: null, liveSupported: true })
  assert.equal(byId.strudel.license, 'AGPL-3.0-or-later')
  assert.equal(byId.strudel.installed, false)
  assert.equal(byId.strudel.state, 'not-installed')
  assert.match(byId.strudel.reason, /Settings › AI › Software/)
  assert.equal(byId.supercollider.available, false)
})

test('checks dispatch on the engine named in the request (Tone.js by default)', async (t) => {
  const { call } = await startApp(t, { strudelInstalled: false })
  const tone = await call('POST', '/render/check', { code: TONE })
  assert.equal(tone.body.engine, 'tone')
  // Checks never run code, so they work before the engine is installed
  const ok = await call('POST', '/render/check', { code: STRUDEL, engine: 'strudel', durationSec: 4 })
  assert.equal(ok.status, 200)
  assert.deepEqual([ok.body.engine, ok.body.options.durationSec], ['strudel', 4])
  const bad = await call('POST', '/render/check', { code: "samples('github:x/y')", engine: 'strudel' })
  assert.equal(bad.status, 422)
  assert.deepEqual(bad.body.errors.map(e => e.code), ['remote-url'])
  assert.equal((await call('POST', '/render/check', { code: STRUDEL, engine: 'csound' })).status, 400)
  assert.equal((await call('POST', '/render/check', { code: STRUDEL, engine: 'supercollider' })).status, 503)
})

test('a Strudel track renders through its engine; a WAV path result goes through the shared pipeline', async (t) => {
  const { call, service, strudel } = await startApp(t)
  const auditCalls = t.mock.method(audit, 'record', async () => null)
  const res = await call('POST', '/library/pattern/render', { durationSec: 1, sampleRate: 22050 })
  assert.equal(res.status, 202)
  assert.equal(res.body.engine, 'strudel')
  await service.idle()

  const [params] = strudel.state.renders
  assert.equal(params.code, STRUDEL)
  assert.deepEqual([params.durationSec, params.sampleRate, params.channels], [1, 22050, 2])
  assert.ok(params.signal instanceof AbortSignal)
  assert.equal(fs.existsSync(path.join(DATA, 'strudel-1.wav')), false, 'the engine WAV is deleted once read')

  const wav = parseWav(fs.readFileSync(path.join(LIBRARY, 'pattern.wav')), { keepChannels: true })
  assert.deepEqual([wav.sampleRate, wav.channels, wav.channelData[0].length], [22050, 2, 22050])
  assert.ok(Math.abs(wav.channelData[1][100] - wav.channelData[0][100] / 2) < 1e-3, 'channels are kept apart')
  const meta = JSON.parse(fs.readFileSync(path.join(LIBRARY, 'pattern.json'), 'utf8'))
  assert.deepEqual([meta.render.engine, meta.render.engineVersion, meta.render.check.ok], ['strudel', '1.4.0', true])
  assert.equal(auditCalls.mock.calls[0].arguments[1], 'audio.render')
})

test('a track whose engine is not installed or not here answers 503 with the reason; nothing is queued', async (t) => {
  const { call, strudel } = await startApp(t, { strudelInstalled: false })
  const res = await call('POST', '/library/pattern/render', {})
  assert.equal(res.status, 503)
  assert.match(res.body.error, /Strudel is not installed/)
  const scd = await call('POST', '/library/scd/render', {})
  assert.equal(scd.status, 503)
  assert.match(scd.body.error, /SuperCollider is not available/)
  assert.equal(strudel.state.renders.length, 0)
  assert.equal((await call('GET', '/library/pattern/render')).body.job, null)
})

test('install streams progress and is audited; remove answers the new state; both need local access or the admin token', async (t) => {
  const { call, strudel } = await startApp(t, { strudelInstalled: false })
  const auditCalls = t.mock.method(audit, 'record', async () => null)
  assert.equal((await call('POST', '/engines/strudel/install', {}, { owner: false })).status, 401)
  // A request that names another host is not local
  const remote = await call('POST', '/engines/strudel/install', {}, { headers: { 'x-forwarded-for': '203.0.113.9' } })
  assert.equal(remote.status, 403)
  assert.equal(strudel.state.installs, 0)

  const res = await call('POST', '/engines/strudel/install', {})
  assert.equal(res.status, 200)
  assert.match(res.headers.get('content-type'), /text\/event-stream/)
  assert.match(res.body, /"line":"fetching"/)
  assert.match(res.body, /"type":"done"/)
  assert.equal(strudel.state.installed, true)
  assert.deepEqual(auditCalls.mock.calls.map(c => [c.arguments[1], c.arguments[2]]), [['audio.engine.install', 'strudel']])

  const removed = await call('DELETE', '/engines/strudel')
  assert.equal(removed.status, 200)
  assert.equal(removed.body.engine.installed, false)
  assert.equal(auditCalls.mock.calls[1].arguments[1], 'audio.engine.uninstall')

  // Tone.js ships with the client: nothing to install or remove
  assert.equal((await call('POST', '/engines/tone/install', {})).status, 400)
  assert.equal((await call('DELETE', '/engines/tone')).status, 400)
  assert.equal((await call('DELETE', '/engines/nope')).status, 400)
})

test('build and preview: owner only; the build is served as inert script text', async (t) => {
  const { call } = await startApp(t)
  assert.equal((await call('GET', '/engines/strudel/build', undefined, { owner: false })).status, 401)
  const build = await call('GET', '/engines/strudel/build')
  assert.equal(build.status, 200)
  assert.equal(build.body, 'var strudel = {}')
  assert.match(build.headers.get('content-type'), /text\/javascript/)
  assert.equal(build.headers.get('x-content-type-options'), 'nosniff')
  assert.equal(build.headers.get('x-engine-version'), '1.4.0')

  const preview = await call('POST', '/engines/strudel/preview', { code: STRUDEL })
  assert.deepEqual([preview.status, preview.body.version, preview.body.code], [200, '1.4.0', STRUDEL])
  assert.equal((await call('POST', '/engines/tone/preview', { code: TONE })).status, 400)
})
