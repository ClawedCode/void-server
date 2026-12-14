// The Audio pages' engine logic (client/src/lib/audioEngines.js) and the Strudel player frame
// (client/src/utils/strudel-preview-frame.js): sandbox, no network, seeded randomness like the render page,
// and the same message protocol as the Tone.js frame.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')
const vm = require('vm')
const { createRandom } = require('../../server/lib/media-render/page-runtime')

const loadLib = () => import('../../client/src/lib/audioEngines.js')
const loadFrame = () => import('../../client/src/utils/strudel-preview-frame.js')
const APP = 'http://localhost:4401'

const ENGINES = [
  { id: 'tone', name: 'Tone.js', license: 'MIT', available: true, installed: true, reason: null },
  { id: 'strudel', name: 'Strudel', license: 'AGPL-3.0-or-later', source: 'https://codeberg.org/uzu/strudel', available: false, installed: false, state: 'not-installed', reason: 'Strudel is not installed: install it from Settings › AI › Software' },
  { id: 'supercollider', name: 'SuperCollider', license: null, available: false, installed: false, reason: 'SuperCollider is not available in this version of Void Server' }
]

test('a track without an engine is Tone.js; problems and badges come from the engine list', async () => {
  const lib = await loadLib()
  assert.equal(lib.engineOf({}), 'tone')
  assert.equal(lib.engineOf({ engine: 'strudel' }), 'strudel')
  assert.equal(lib.engineProblem(ENGINES, 'tone'), null)
  assert.match(lib.engineProblem(ENGINES, 'strudel'), /Settings › AI › Software/)
  assert.equal(lib.engineNeeds(ENGINES, 'strudel'), 'Needs Strudel')
  assert.equal(lib.engineNeeds(ENGINES, 'tone'), null)
  // While the list loads (or when it failed) nothing is blocked: the server answers for itself
  assert.equal(lib.engineProblem(null, 'strudel'), null)
  assert.equal(lib.engineNeeds(null, 'strudel'), null)
  assert.equal(lib.engineEntry(null, 'strudel').name, 'Strudel')
  assert.equal(lib.INSTALL_PATH, '/settings/ai?view=software')
})

test('the Software card pill follows the install state', async () => {
  const { installPill } = await loadLib()
  assert.deepEqual(installPill({ state: 'installed', version: '1.4.0' }), ['success', 'Installed 1.4.0'])
  assert.deepEqual(installPill({ state: 'damaged' }), ['error', 'Damaged'])
  assert.deepEqual(installPill({ state: 'outdated' }), ['warning', 'Other version'])
  assert.deepEqual(installPill({ state: 'not-installed' }), ['muted', 'Not installed'])
})

test('SuperCollider: no live preview, its card follows Docker and the mode, native refusals explained', async () => {
  const { hasLivePreview, engineCard, installPill, sandboxSummary, nativeRefusal, STARTER_CODE } = await loadLib()
  assert.deepEqual(['tone', 'strudel', 'supercollider'].map(hasLivePreview), [true, true, false])
  assert.match(STARTER_CODE.supercollider, /SynthDef\(\\pluck/)

  const sc = (state, details, extra = {}) => ({ id: 'supercollider', name: 'SuperCollider', state, details, reason: 'why', available: state === 'installed', ...extra })
  const fresh = engineCard(sc('not-installed', { mode: 'docker', docker: 'up', image: { present: false } }))
  assert.deepEqual([fresh.install, fresh.remove, fresh.blocked, fresh.installLabel], [true, false, null, 'Build image'])
  const old = engineCard(sc('outdated', { mode: 'docker', docker: 'up', image: { present: true, version: '3.13.0' } }))
  assert.deepEqual([old.install, old.remove, old.installLabel], [true, true, 'Build again'])
  assert.match(old.note, /SuperCollider 3\.13\.0/)
  for (const docker of ['missing', 'down', 'host']) {
    const blocked = engineCard(sc('not-installed', { mode: 'docker', docker }))
    assert.deepEqual([blocked.install, blocked.remove, blocked.blocked], [false, false, 'why'])
  }
  const native = engineCard(sc('installed', { mode: 'native', native: { sclang: true, scsynth: true } }))
  assert.deepEqual([native.install, native.remove, native.blocked], [false, false, null])
  assert.deepEqual(installPill(sc('installed', { mode: 'native' })), ['warning', 'Native'])
  assert.deepEqual(installPill(sc('not-installed', { mode: 'native' })), ['error', 'Not found'])
  assert.equal(engineCard({ id: 'strudel', name: 'Strudel', state: 'installed', version: '1.4.0' }).install, false)

  assert.equal(sandboxSummary({ id: 'tone' }), null)
  assert.equal(sandboxSummary(sc('installed', { mode: 'docker' }))[0], 'muted')
  assert.equal(sandboxSummary(sc('installed', { mode: 'native' }))[0], 'warning')

  const nativeEntry = sc('installed', { mode: 'native' })
  assert.equal(nativeRefusal(nativeEntry, { codeOrigin: 'owner' }), null)
  assert.equal(nativeRefusal(sc('installed', { mode: 'docker' }), { codeOrigin: 'peer' }), null)
  assert.match(nativeRefusal(nativeEntry, { codeOrigin: 'peer' }), /came from a peer/)
  assert.match(nativeRefusal(nativeEntry, { codeOrigin: 'ai' }), /written by an AI/)
  assert.match(nativeRefusal(nativeEntry, {}), /not known/)
})

test('the frame document: no network in its CSP, the build inline as a data: script, the app origin escaped', async () => {
  const { buildStrudelPreviewDocument, STRUDEL_PREVIEW_CSP } = await loadFrame()
  const build = 'var strudel = { note: "ünïcode </script>" }'
  const doc = buildStrudelPreviewDocument(`${APP}</script>`, { build, samples: { 'samples/a.wav': 'AAAA' } })
  assert.ok(doc.includes(`content="${STRUDEL_PREVIEW_CSP}"`))
  const csp = Object.fromEntries(STRUDEL_PREVIEW_CSP.split(';').map(d => d.trim().split(/\s+/)).map(([k, ...v]) => [k, v]))
  assert.deepEqual(csp['default-src'], ["'none'"])
  assert.deepEqual(csp['connect-src'], ['data:', 'blob:'])
  assert.deepEqual(csp['worker-src'], ["'none'"])
  assert.deepEqual(csp['form-action'], ["'none'"])
  assert.deepEqual(csp['base-uri'], ["'none'"])
  assert.ok(!/https?:/.test(STRUDEL_PREVIEW_CSP), 'no host is allowed')
  const encoded = /src="data:text\/javascript;charset=utf-8;base64,([^"]+)"/.exec(doc)[1]
  assert.equal(Buffer.from(encoded, 'base64').toString('utf8'), build)
  // Only the four script elements of the document close in it
  assert.equal(doc.split('</script>').length - 1, 3)
  assert.ok(!doc.includes(`${APP}</script>`))
})

test('the frame components keep the sandbox: no same-origin, the bundle never imports Strudel', () => {
  const dir = path.join(__dirname, '../../client/src')
  const files = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? files(path.join(d, e.name)) : [path.join(d, e.name)]))
  for (const file of files(dir).filter(f => /\.(jsx?|mjs)$/.test(f))) {
    const source = fs.readFileSync(file, 'utf8')
    assert.equal(/from ['"](?:@strudel\/|superdough)/.test(source), false, `${path.relative(dir, file)} imports Strudel`)
    assert.equal(/import\(['"](?:@strudel\/|superdough)/.test(source), false, `${path.relative(dir, file)} imports Strudel`)
  }
})

// The frame's scripts, run with a stand-in window and Strudel
const startFrame = async (t, { evalFails = false, blocked = false } = {}) => {
  const { buildStrudelPreviewDocument } = await loadFrame()
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] })
  const doc = buildStrudelPreviewDocument(APP, { build: '', samples: { 'samples/kick.wav': Buffer.from('RIFF').toString('base64') }, durationSec: 4 })
  const scripts = [...doc.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1])
  const posted = []
  const listeners = { message: [], click: [], keydown: [] }
  const parent = { postMessage: (message, targetOrigin) => posted.push({ message, targetOrigin }) }
  const fetched = []
  const context = { currentTime: 10, state: blocked ? 'suspended' : 'running', resume () { if (!blocked) this.state = 'running'; return Promise.resolve() } }
  const gain = { value: 1 }
  const scheduler = { started: false, stop () { this.started = false } }
  const silence = { silence: true }
  class Pattern {}
  const evaluated = []
  const S = {
    Pattern,
    silence,
    evalScope: async () => {},
    registerSynthSounds: async () => {},
    miniAllStrings: () => {},
    initAudio: async () => {},
    transpiler: (code) => code,
    getAudioContext: () => context,
    getSuperdoughAudioController: () => ({ output: { destinationGain: { gain } } }),
    webaudioRepl: ({ onEvalError, audioContext }) => ({
      // Strudel 1.4.0 closes the current context when handed it: the frame must pass a new one
      audioContext: (assert.ok(audioContext && audioContext !== context, 'webaudioRepl gets a new AudioContext'), audioContext),
      scheduler,
      evaluate: async (code, autoplay) => {
        evaluated.push([code, autoplay])
        if (evalFails) { onEvalError(new Error('ReferenceError: x is not defined')); return undefined }
        if (code === 'silence') return silence
        if (autoplay) scheduler.started = true
        return new Pattern()
      }
    })
  }
  const win = {
    parent,
    strudel: S,
    fetch: async (url) => { fetched.push(url); return 'real' },
    addEventListener: (type, fn) => listeners[type].push(fn),
    removeEventListener: (type, fn) => { listeners[type] = listeners[type].filter(l => l !== fn) }
  }
  const sandbox = {
    window: win,
    AudioContext: class AudioContext {},
    Math: Object.create(Math),
    atob: (b) => Buffer.from(b, 'base64').toString('latin1'),
    Response: class { constructor (body) { this.body = body } },
    setInterval: (...args) => setInterval(...args),
    clearInterval: (id) => clearInterval(id),
    setTimeout: (...args) => setTimeout(...args)
  }
  vm.createContext(sandbox)
  for (const script of scripts) vm.runInContext(script, sandbox)
  const deliver = (data, { source = parent, origin = APP } = {}) => Promise.all(listeners.message.map(fn => fn({ source, origin, data })))
  const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve() }
  const take = () => structuredClone(posted.splice(0)).map(p => { assert.equal(p.targetOrigin, APP); return p.message })
  return { win, sandbox, S, context, gain, scheduler, evaluated, fetched, listeners, deliver, take, flush, tick: (ms) => t.mock.timers.tick(ms) }
}

test('Math.random in the frame is the render page\'s seeded generator', async (t) => {
  const { sandbox } = await startFrame(t)
  const expected = createRandom(1)
  for (let i = 0; i < 5; i++) assert.equal(sandbox.Math.random(), expected())
})

test('fetch in the frame answers only from the inline samples and for data:/blob: URLs', async (t) => {
  const { win, fetched } = await startFrame(t)
  const sample = await win.fetch('samples/kick.wav')
  assert.equal(Buffer.from(sample.body).toString(), 'RIFF')
  assert.equal(await win.fetch('data:audio/wav;base64,AA=='), 'real')
  await assert.rejects(win.fetch('https://example.com/kick.wav'), /network is off/)
  await assert.rejects(win.fetch('samples/other.wav'), /network is off/)
  assert.deepEqual(fetched, ['data:audio/wav;base64,AA=='])
})

test('the frame plays code only for its parent at the app origin, reports progress and stops at the render length', async (t) => {
  const { deliver, take, evaluated, scheduler, tick, context, gain } = await startFrame(t)
  await deliver({ type: 'init', code: 'note("c")' }, { origin: 'https://elsewhere.example' })
  await deliver({ type: 'init', code: 'note("c")' }, { source: {} })
  assert.deepEqual(evaluated, [])

  await deliver({ type: 'init', code: 'note("c")' })
  assert.deepEqual(take(), [{ type: 'ready' }])
  assert.deepEqual(evaluated, [['note("c")', false]])

  await deliver({ type: 'play' })
  assert.deepEqual(take(), [{ type: 'playing' }])
  assert.equal(scheduler.started, true)

  context.currentTime = 12
  tick(100)
  assert.deepEqual(take(), [{ type: 'progress', started: true, currentTime: 2, duration: 4 }])

  await deliver({ type: 'mute' })
  assert.equal(gain.value, 0)
  await deliver({ type: 'unmute' })
  assert.equal(gain.value, 1)

  context.currentTime = 14.5
  tick(100)
  assert.deepEqual(take(), [{ type: 'stopped' }])
  assert.equal(scheduler.started, false)
})

test('evaluation errors and code without a pattern are reported', async (t) => {
  const failing = await startFrame(t, { evalFails: true })
  await failing.deliver({ type: 'init', code: 'x' })
  assert.deepEqual(failing.take(), [{ type: 'error', error: 'ReferenceError: x is not defined' }])

  t.mock.timers.reset()
  const silent = await startFrame(t)
  await silent.deliver({ type: 'init', code: 'silence' })
  assert.match(silent.take()[0].error, /does not produce a pattern/)
})

test('a frame whose audio is blocked says so and starts on a click inside it', async (t) => {
  const { deliver, take, tick, flush, listeners, context } = await startFrame(t, { blocked: true })
  await deliver({ type: 'init', code: 'note("c")' })
  take()
  const playing = deliver({ type: 'play' })
  await flush()
  tick(500)
  await flush()
  assert.deepEqual(take(), [{ type: 'blocked' }])
  context.resume = function () { this.state = 'running'; return Promise.resolve() }
  listeners.click[0]()
  await playing
  assert.deepEqual(take(), [{ type: 'playing' }])
})
