// SuperCollider wired into the audio engines over HTTP: the engines list, renders of library tracks through
// the shared pipeline, native mode's refusal of code by its stored origin (never a request field), and the
// settings routes with their gates. docker, sclang and scsynth are tests/unit/fixtures/fake-supercollider.js.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { spawn: nodeSpawn } = require('child_process')

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'audio-sc-wiring-'))
process.env.VOID_DATA_DIR = DATA

const express = require('express')
const { loadOrCreateKey, getKey } = require('../../server/services/owner-key-service')
const { ownerGate } = require('../../server/middleware/owner-gate')
const { errorHandler } = require('../../server/middleware/error-handler')
const { createJsonBodyParser } = require('../../server/middleware/body-parser')
const { createAudioRenderRoutes } = require('../../server/routes/audio-render')
const { createAudioRenderService } = require('../../server/services/audio-render-service')
const { createEngineRegistry } = require('../../server/lib/audio-render/engines')
const { createSuperColliderEngine } = require('../../server/lib/audio-render/supercollider')
const { createSettingsStore } = require('../../server/lib/audio-render/supercollider/settings')
const { CONTRACT, CONTRACT_LABEL } = require('../../server/lib/audio-render/supercollider/docker')
const { codeOrigin } = require('../../server/services/audio-library-service')
const library = require('../../server/services/audio-library-service')
const audit = require('../../server/services/audit-log')
const crypto = require('crypto')

loadOrCreateKey(fs.mkdtempSync(path.join(os.tmpdir(), 'audio-sc-wiring-key-')))
process.on('exit', () => fs.rmSync(DATA, { recursive: true, force: true }))

const FAKE = path.join(__dirname, 'fixtures', 'fake-supercollider.js')
const LIBRARY = path.join(DATA, 'audio', 'library')
const sha = (text) => crypto.createHash('sha256').update(text).digest('hex')
const CODE = '// FAKE: warn\nSynthDef(\\ping, { Out.ar(0, SinOsc.ar(440) * 0.1 ! 2) }).add;\nScore([[0.0, [\\s_new, \\ping, 1000, 0, 0]]])\n'
// id -> stored metadata
const TRACKS = {
  mine: { source: 'manual' },
  generated: { source: 'training' },
  generatedSaved: { source: 'training', codeUpdatedAt: '2026-12-01T00:00:00.000Z' },
  generatedChanged: { source: 'training', codeUpdatedAt: '2026-12-01T00:00:00.000Z', ownerCodeSha256: sha(CODE) },
  shared: { source: 'federation', review: { status: 'approved' } },
  template: { source: 'template' }
}
fs.mkdirSync(LIBRARY, { recursive: true })
fs.writeFileSync(path.join(LIBRARY, 'index.json'), JSON.stringify({
  version: 2,
  moods: {},
  tracks: Object.entries(TRACKS).map(([id, meta]) => ({ id, mood: 'ambient', engine: 'supercollider', ...meta }))
}))
for (const [id, meta] of Object.entries(TRACKS)) {
  fs.writeFileSync(path.join(LIBRARY, `${id}.json`), JSON.stringify({ id, mood: 'ambient', engine: 'supercollider', ...meta }))
  fs.writeFileSync(path.join(LIBRARY, `${id}.js`), CODE)
}

const startApp = async (t, { mode = 'docker' } = {}) => {
  t.mock.method(console, 'log', () => {})
  const settingsFile = path.join(fs.mkdtempSync(path.join(DATA, 'settings-')), 'supercollider.json')
  if (mode !== 'docker') fs.writeFileSync(settingsFile, JSON.stringify({ mode }))
  const renders = []
  const engine = createSuperColliderEngine({
    settings: createSettingsStore({ file: settingsFile }),
    exec: async (file, args) => (args[0] === 'image'
      ? { stdout: JSON.stringify([{ Config: { Labels: { [CONTRACT_LABEL]: CONTRACT, 'org.opencontainers.image.version': '3.13.0' } } }]) }
      : { stdout: '' }),
    spawn: (command, args, opts) => nodeSpawn(process.execPath, [FAKE, command, ...args], opts),
    which: (command) => `/opt/sc/bin/${command}`,
    isDocker: () => false,
    platform: 'linux',
    tmpRoot: fs.mkdtempSync(path.join(DATA, 'tmp-')),
    timeoutMs: 5000
  })
  const render = engine.render
  engine.render = (params) => { renders.push(params); return render(params) }
  const engines = createEngineRegistry([engine])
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
    return { status: res.status, body: await res.json() }
  }
  return { call, service, renders, settingsFile }
}

test('codeOrigin reads the stored metadata and the code; a save counts as the owner only when it changed the code', async () => {
  assert.equal(codeOrigin({ source: 'manual' }, CODE), 'owner')
  assert.equal(codeOrigin({ source: 'training' }, CODE), 'ai')
  assert.equal(codeOrigin({ source: 'training', codeUpdatedAt: '2026-12-01T00:00:00.000Z' }, CODE), 'ai', 'a save time alone proves nothing')
  assert.equal(codeOrigin({ source: 'training', ownerCodeSha256: sha(CODE) }, CODE), 'owner')
  assert.equal(codeOrigin({ source: 'federation', ownerCodeSha256: sha(CODE) }, `${CODE} `), 'peer', 'the owner hash names other code')
  assert.equal(codeOrigin({ source: 'federation', review: { status: 'approved' } }, CODE), 'peer')
  assert.equal(codeOrigin({ source: 'template' }, CODE), 'unknown')
  assert.equal(codeOrigin({}, CODE), 'unknown')
  assert.equal(codeOrigin(null), 'unknown')

  // A peer track, approved, then saved unchanged: still the peer's code
  const peer = 'Score([[0.0, [\\c_set, 0, 0]]])\n'
  await library.addTrack('peer-a', peer, { engine: 'supercollider', source: 'federation', review: { status: 'approved' } })
  const stored = await library.getTrackById('peer-a')
  assert.deepEqual([stored.receivedCodeSha256, stored.codeOrigin], [[sha(peer)], 'peer'])
  assert.equal((await library.updateTrackCode('peer-a', { code: peer })).codeOrigin, 'peer')
  assert.equal((await library.getTrackById('peer-a')).ownerCodeSha256, null)
  // Changed: the owner's; changed back to what arrived: the peer's again
  const mine = `// read and changed by me\n${peer}`
  assert.equal((await library.updateTrackCode('peer-a', { code: mine })).codeOrigin, 'owner')
  assert.equal((await library.getTrackById('peer-a')).codeOrigin, 'owner')
  assert.equal((await library.updateTrackCode('peer-a', { code: peer })).codeOrigin, 'peer')

  // AI code saved unchanged stays the AI's
  await library.addTrack('ai-a', peer, { engine: 'supercollider', source: 'training' })
  assert.equal((await library.updateTrackCode('ai-a', { code: peer })).codeOrigin, 'ai')

  // A peer track received before the hashes were kept: its code as it is counts as received
  fs.writeFileSync(path.join(LIBRARY, 'peer-old.js'), peer)
  await library.addTrack('peer-old', peer, { engine: 'supercollider', source: 'federation', review: { status: 'approved' } })
  const index = JSON.parse(fs.readFileSync(path.join(LIBRARY, 'index.json'), 'utf8'))
  delete index.tracks.find(t => t.id === 'peer-old').receivedCodeSha256
  fs.writeFileSync(path.join(LIBRARY, 'index.json'), JSON.stringify(index))
  const meta = JSON.parse(fs.readFileSync(path.join(LIBRARY, 'peer-old.json'), 'utf8'))
  delete meta.receivedCodeSha256
  fs.writeFileSync(path.join(LIBRARY, 'peer-old.json'), JSON.stringify(meta))
  assert.equal((await library.updateTrackCode('peer-old', { code: peer })).codeOrigin, 'peer')
  assert.equal((await library.updateTrackCode('peer-old', { code: mine })).codeOrigin, 'owner')

  // Written here: the owner's
  assert.equal((await library.createTrack({ code: peer, engine: 'supercollider' })).codeOrigin, 'owner')
})

test('GET /engines lists SuperCollider with its sandbox state and no host paths', async (t) => {
  const { call } = await startApp(t, { mode: 'native' })
  const sc = (await call('GET', '/engines')).body.engines.find(e => e.id === 'supercollider')
  assert.deepEqual({ name: sc.name, license: sc.license, live: sc.liveSupported, state: sc.state, available: sc.available }, { name: 'SuperCollider', license: 'GPL-3.0', live: false, state: 'installed', available: true })
  assert.deepEqual({ mode: sc.details.mode, sandboxed: sc.details.sandboxed, native: sc.details.native }, { mode: 'native', sandboxed: false, native: { sclang: true, scsynth: true } })
  assert.doesNotMatch(JSON.stringify(sc), /\/opt\/sc/)
})

test('a SuperCollider track renders in the sandbox through the shared pipeline, whatever its origin', async (t) => {
  const { call, service, renders } = await startApp(t)
  for (const id of ['mine', 'shared']) {
    const res = await call('POST', `/library/${id}/render`, { durationSec: 1, sampleRate: 22050 })
    assert.equal(res.status, 202)
    assert.equal(res.body.engine, 'supercollider')
    await service.idle()
  }
  assert.deepEqual(renders.map(r => r.origin), ['owner', 'peer'])
  const meta = JSON.parse(fs.readFileSync(path.join(LIBRARY, 'mine.json'), 'utf8'))
  assert.deepEqual([meta.render.engine, meta.render.engineVersion, meta.render.channels, meta.render.sampleRate], ['supercollider', '3.13.0', 2, 22050])
  assert.deepEqual(meta.render.warnings.map(w => w.code), ['events-after-end'])
  assert.deepEqual(meta.render.check.issues.filter(i => i.code === 'script-error').length, 1, 'the scsynth failure is reported as a script error')
  assert.ok(fs.existsSync(path.join(LIBRARY, 'mine.wav')))
})

test('native mode refuses code by its stored origin before queueing; a request cannot claim one', async (t) => {
  const { call, service, renders } = await startApp(t, { mode: 'native' })
  for (const [id, why] of [['generated', /written by an AI/], ['generatedSaved', /written by an AI/], ['shared', /came from a peer/], ['template', /not known/]]) {
    const res = await call('POST', `/library/${id}/render`, { durationSec: 1, sampleRate: 22050 })
    assert.equal(res.status, 403, id)
    assert.match(res.body.error, why)
  }
  const claimed = await call('POST', '/library/generated/render', { durationSec: 1, origin: 'owner' })
  assert.equal(claimed.status, 400, 'origin is not a render option')
  assert.equal(renders.length, 0)

  for (const id of ['mine', 'generatedChanged']) {
    assert.equal((await call('POST', `/library/${id}/render`, { durationSec: 1, sampleRate: 22050 })).status, 202)
    await service.idle()
  }
  assert.deepEqual(renders.map(r => r.origin), ['owner', 'owner'])
  assert.equal(JSON.parse(fs.readFileSync(path.join(LIBRARY, 'generatedChanged.json'), 'utf8')).render.engine, 'supercollider')
})

test('settings: owner only to read; changing them needs local access or the admin token and is audited', async (t) => {
  const { call, settingsFile } = await startApp(t)
  const auditCalls = t.mock.method(audit, 'record', async () => null)
  assert.equal((await call('GET', '/engines/supercollider/settings', undefined, { owner: false })).status, 401)
  const read = await call('GET', '/engines/supercollider/settings')
  assert.deepEqual(read.body.settings, { mode: 'docker', sclang: null, scsynth: null, nativeSince: null })
  assert.equal(read.body.engine.details.sandboxed, true)

  const remote = await call('PUT', '/engines/supercollider/settings', { mode: 'native' }, { headers: { 'x-forwarded-for': '203.0.113.9' } })
  assert.equal(remote.status, 403)
  assert.equal(fs.existsSync(settingsFile), false)

  const native = await call('PUT', '/engines/supercollider/settings', { mode: 'native' })
  assert.equal(native.status, 200)
  assert.equal(native.body.settings.mode, 'native')
  assert.match(native.body.settings.nativeSince, /^\d{4}-/)
  assert.equal(native.body.engine.details.mode, 'native')
  assert.deepEqual(auditCalls.mock.calls.map(c => [c.arguments[1], c.arguments[2], c.arguments[3]]), [['audio.engine.settings', 'supercollider', { mode: 'native', sclang: false, scsynth: false }]])

  assert.equal((await call('PUT', '/engines/supercollider/settings', { mode: 'root' })).status, 400)
  assert.equal((await call('PUT', '/engines/supercollider/settings', { sclang: 'relative/sclang' })).status, 400)
  assert.equal((await call('GET', '/engines/tone/settings')).status, 503)
})
