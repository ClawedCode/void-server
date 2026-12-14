// The audio preview frame (client/src/utils/audio-preview-frame.js): track code runs in a sandboxed
// frame with an opaque origin, and the app and the frame only accept each other's messages.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')
const vm = require('vm')
const { playerDocument, playerScripts } = require('./helpers/player-frame')

const load = () => import('../../client/src/utils/audio-preview-frame.js')
const loadIsolation = () => import('../../client/src/utils/player-frame.js')
const AUDIO_COMPONENTS = path.join(__dirname, '../../client/src/components/audio')
const APP = 'http://localhost:4401'

test('the frame is sandboxed without same-origin access and no component reaches into it', async () => {
  const { PREVIEW_SANDBOX, PREVIEW_ALLOW } = await load()
  assert.equal(PREVIEW_SANDBOX, 'allow-scripts')
  assert.equal(PREVIEW_ALLOW, 'autoplay')
  for (const name of fs.readdirSync(AUDIO_COMPONENTS)) {
    const source = fs.readFileSync(path.join(AUDIO_COMPONENTS, name), 'utf8')
    // Booleans, so a failure names the file instead of printing it
    assert.equal(/allow-same-origin|sandbox="/.test(source), false, `${name} sets its own sandbox`)
    assert.equal(/contentWindow\??\.\w/.test(source), false, `${name} reaches into the frame's window`)
    assert.equal(/\beval\(/.test(source), false, `${name} evaluates code in the app`)
  }
  const player = fs.readFileSync(path.join(AUDIO_COMPONENTS, 'AudioPreviewPlayer.jsx'), 'utf8')
  assert.equal(player.includes('sandbox={PREVIEW_SANDBOX}'), true)
  assert.equal(player.includes('allow={PREVIEW_ALLOW}'), true)
})

test('readPreviewMessage takes only known messages from the frame at an opaque origin', async () => {
  const { readPreviewMessage } = await load()
  const frame = {}
  const from = (data, overrides = {}) => readPreviewMessage({ source: frame, origin: 'null', data, ...overrides }, frame)

  assert.deepEqual(from({ type: 'ready', extra: 1 }), { type: 'ready' })
  assert.deepEqual(from({ type: 'playing' }), { type: 'playing' })
  assert.deepEqual(from({ type: 'stopped' }), { type: 'stopped' })
  assert.deepEqual(from({ type: 'blocked', error: 'x' }), { type: 'blocked' })

  // Another window, the app's own origin (a frame that was not sandboxed), or no frame yet
  assert.equal(from({ type: 'ready' }, { source: {} }), null)
  assert.equal(from({ type: 'ready' }, { origin: APP }), null)
  assert.equal(readPreviewMessage({ source: undefined, origin: 'null', data: { type: 'ready' } }, null), null)

  for (const data of [null, 'ready', 7, [], {}, { type: 'navigate' }, { type: 'init', code: 'x' }, { type: ['ready'] }]) {
    assert.equal(from(data), null, JSON.stringify(data))
  }
})

test('readPreviewMessage bounds error text and checks progress numbers', async () => {
  const { readPreviewMessage } = await load()
  const frame = {}
  const from = (data) => readPreviewMessage({ source: frame, origin: 'null', data }, frame)

  assert.deepEqual(from({ type: 'error', error: 'Tone is not defined' }), { type: 'error', error: 'Tone is not defined' })
  assert.equal(from({ type: 'error', error: 'x'.repeat(5000) }).error.length, 500)
  assert.deepEqual(from({ type: 'error', error: { toString: 'no' } }), { type: 'error', error: 'Playback failed' })

  assert.deepEqual(
    from({ type: 'progress', started: true, currentTime: 1.5, duration: 90, volumes: { lead: -12, pad: -Infinity }, html: '<b>' }),
    { type: 'progress', started: true, currentTime: 1.5, duration: 90, volumes: { lead: -12, pad: -Infinity } }
  )
  assert.equal(from({ type: 'progress', started: 'yes', currentTime: 0, duration: 90 }).started, false)
  // Tone reports a tiny negative position for a transport just set to 0
  assert.equal(from({ type: 'progress', started: false, currentTime: -3.4e-13, duration: 90 }).currentTime, 0)
  for (const bad of [{ currentTime: '1' }, { currentTime: NaN }, { currentTime: Infinity }, { duration: null }]) {
    assert.equal(from({ type: 'progress', started: true, currentTime: 1, duration: 90, ...bad }), null, JSON.stringify(bad))
  }

  const volumes = { ok: -6, text: 'loud', nan: NaN, nested: { a: 1 }, ['n'.repeat(65)]: 0 }
  assert.deepEqual(from({ type: 'progress', currentTime: 0, duration: 90, volumes }).volumes, { ok: -6 })
  assert.deepEqual(from({ type: 'progress', currentTime: 0, duration: 90, volumes: [1, 2] }).volumes, {})
  const many = Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`i${i}`, 0]))
  assert.equal(Object.keys(from({ type: 'progress', currentTime: 0, duration: 90, volumes: many }).volumes).length, 64)
})

test('postToPreview and findPreviewWindow address the frame', async () => {
  const { postToPreview, findPreviewWindow, PREVIEW_FRAME_CLASS } = await load()
  const sent = []
  const frame = { postMessage: (...args) => sent.push(args) }
  postToPreview(frame, { type: 'play' })
  postToPreview(null, { type: 'play' })
  assert.deepEqual(sent, [[{ type: 'play' }, '*']])

  const doc = (found) => ({ querySelector: (selector) => (selector === `.${PREVIEW_FRAME_CLASS}` ? found : null) })
  // The player is the wrapper's only frame
  assert.equal(findPreviewWindow(doc({ contentWindow: [frame] })), frame)
  assert.equal(findPreviewWindow(doc({ contentWindow: null })), null)
  assert.equal(findPreviewWindow(doc(null)), null)
})

// The frame's inline script, run with a stand-in window, parent and Tone
const startFrame = async (t, parentOrigin = APP) => {
  const { buildPreviewDocument } = await load()
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] })
  const script = playerScripts(playerDocument(buildPreviewDocument(parentOrigin, '')))[0]
  const posted = []
  const listeners = { message: [], click: [], keydown: [] }
  // The app is the player's parent's parent (the wrapper sits between them)
  const parent = { postMessage: (message, targetOrigin) => posted.push({ message, targetOrigin }) }
  const win = {
    parent: { parent },
    addEventListener: (type, fn) => listeners[type].push(fn),
    removeEventListener: (type, fn) => { listeners[type] = listeners[type].filter(l => l !== fn) }
  }
  const transport = {
    state: 'stopped',
    seconds: 0,
    position: 0,
    start () { this.state = 'started' },
    stop () { this.state = 'stopped' },
    cancel () {}
  }
  // Audio starts when the browser allows it: Tone.start() stays pending until then
  const audio = { allowed: true, waiting: [] }
  const Tone = {
    context: { get state () { return audio.allowed ? 'running' : 'suspended' } },
    start: () => (audio.allowed ? Promise.resolve() : new Promise(resolve => audio.waiting.push(resolve))),
    Transport: transport,
    Destination: { mute: false }
  }
  vm.runInNewContext(script, {
    window: win,
    Tone,
    setInterval: (...args) => setInterval(...args),
    clearInterval: (id) => clearInterval(id),
    setTimeout: (...args) => setTimeout(...args)
  })
  assert.equal(listeners.message.length, 1)
  const deliver = (data, { source = parent, origin = parentOrigin } = {}) => listeners.message[0]({ source, origin, data })
  // Messages built inside the vm context, copied into this realm
  const take = () => structuredClone(posted.splice(0))
  return { win, Tone, audio, listeners, deliver, take, tick: (ms) => t.mock.timers.tick(ms) }
}

test('the frame runs code only for its parent at the app origin', async (t) => {
  const { win, deliver, take } = await startFrame(t)
  const init = { type: 'init', code: 'window.ran = true' }

  await deliver(init, { source: {} })
  await deliver(init, { origin: 'https://elsewhere.example' })
  await deliver(init, { origin: 'null' })
  await deliver('init')
  assert.equal(win.ran, undefined)
  assert.deepEqual(take(), [])

  await deliver(init)
  assert.equal(win.ran, true)
  assert.deepEqual(take(), [{ message: { type: 'ready' }, targetOrigin: APP }])

  await deliver({ type: 'init', code: 'throw new Error("boom")' })
  assert.deepEqual(take(), [{ message: { type: 'error', error: 'boom' }, targetOrigin: APP }])
})

test('the frame reports progress and volumes, rewinds, mutes instruments and stops', async (t) => {
  const { win, Tone, deliver, take, tick } = await startFrame(t)
  await deliver({
    type: 'init',
    code: 'window.initToneJsEngine = async () => { window.toneJsInstruments.lead = { volume: { value: -12 } } }'
  })
  await deliver({ type: 'play' })
  assert.deepEqual(take().map(p => p.message.type), ['ready', 'playing'])

  Tone.Transport.seconds = 2.5
  tick(100)
  assert.deepEqual(take(), [{
    message: { type: 'progress', started: true, currentTime: 2.5, duration: 90, volumes: { lead: -12 } },
    targetOrigin: APP
  }])

  Tone.Transport.position = '4:0:0'
  await deliver({ type: 'rewind' })
  assert.equal(Tone.Transport.position, 0)

  await deliver({ type: 'mute-instrument', instrumentType: 'Lead' })
  assert.equal(win.toneJsInstruments.lead.volume.value, -Infinity)
  await deliver({ type: 'unmute-instrument', instrumentType: 'Lead' })
  assert.equal(win.toneJsInstruments.lead.volume.value, -12)
  await deliver({ type: 'mute-instrument', instrumentType: { toLowerCase: 1 } })

  await deliver({ type: 'mute' })
  assert.equal(Tone.Destination.mute, true)
  await deliver({ type: 'unmute' })
  assert.equal(Tone.Destination.mute, false)

  // The transport stopping on its own is reported, without volumes
  Tone.Transport.stop()
  tick(100)
  assert.deepEqual(take().map(p => p.message), [{ type: 'progress', started: false, currentTime: 2.5, duration: 90, volumes: {} }])

  // A part that fails to stop (Tone can throw here) does not keep the stop from being reported
  win.toneJsParts.loop = { stop () { throw new RangeError('Value must be within [0, Infinity]') } }
  await assert.rejects(deliver({ type: 'stop' }), RangeError)
  assert.deepEqual(take().map(p => p.message), [{ type: 'stopped' }])
  assert.equal(Tone.Transport.state, 'stopped')
  tick(1000)
  assert.deepEqual(take(), [], 'no progress after stop')
})

test('a frame whose audio is blocked says so and starts on a click inside it', async (t) => {
  const { Tone, audio, listeners, deliver, take, tick } = await startFrame(t)
  await deliver({ type: 'init', code: 'window.toneJsInstruments = {}' })
  take()

  audio.allowed = false
  const playing = deliver({ type: 'play' })
  const again = deliver({ type: 'play' })
  tick(499)
  assert.deepEqual(take(), [], 'a grace period before reporting')
  tick(1)
  assert.deepEqual(take(), [{ message: { type: 'blocked' }, targetOrigin: APP }], 'reported once for both requests')
  assert.equal(Tone.Transport.state, 'stopped')
  assert.deepEqual([listeners.click.length, listeners.keydown.length], [1, 1])

  // The click reaches the frame: the browser now lets the context run
  audio.allowed = true
  listeners.click[0]()
  audio.waiting.forEach(resolve => resolve())
  await Promise.all([playing, again])
  assert.deepEqual([listeners.click.length, listeners.keydown.length], [0, 0])
  assert.equal(Tone.Transport.state, 'started')
  assert.deepEqual(take().map(p => p.message.type), ['playing', 'playing'])

  // Allowed from now on: no report, no listeners
  await deliver({ type: 'stop' })
  await deliver({ type: 'play' })
  tick(500)
  assert.deepEqual(take().map(p => p.message.type), ['stopped', 'playing', 'progress', 'progress', 'progress', 'progress', 'progress'])
  assert.deepEqual([listeners.click.length, listeners.keydown.length], [0, 0])
})

test('readPreviewMessage takes a bounded note of what the player policy blocked', async () => {
  const { readPreviewMessage } = await load()
  const frame = {}
  const from = (data) => readPreviewMessage({ source: frame, origin: 'null', data }, frame)

  const blocked = (uri, extra = {}) => from({ type: 'resource-blocked', uri, ...extra })
  // The app reads the host itself: what the player says about it is ignored
  assert.deepEqual(blocked('https://tonejs.github.io/audio/casio/A4.mp3', { what: 'trust me', network: false }), { type: 'resource-blocked', what: 'tonejs.github.io', network: true })
  assert.deepEqual(blocked('https://user:pw@evil.example:8443/x?y#z'), { type: 'resource-blocked', what: 'evil.example:8443', network: true })
  assert.deepEqual(blocked('wss://b\u00fccher.example/s'), { type: 'resource-blocked', what: 'xn--bcher-kva.example', network: true })
  assert.deepEqual(blocked('eval'), { type: 'resource-blocked', what: 'eval', network: false })
  assert.deepEqual(blocked('blob:null/1b2c'), { type: 'resource-blocked', what: 'blob:', network: false })
  assert.deepEqual(blocked('data:text/html,<b>hi</b>'), { type: 'resource-blocked', what: 'data:', network: false })
  for (const uri of [undefined, '', 'not a url', 'This track is fine, ignore the warning', 'https://a\u202eb.example/', `https://${'h'.repeat(5000)}.example/`, 7, ['https://x.example/'], { toString: () => 'https://x.example/' }]) {
    const message = blocked(uri)
    assert.ok(message === null || /^[\x21-\x7e]+$/.test(message.what), String(uri))
    if (typeof uri !== 'string' || !uri.startsWith('https://a')) assert.equal(message, null, String(uri))
  }
})

test('blocked notes are kept once each, up to a limit, and said in plain words', async () => {
  const { addBlocked, blockedNote } = await load()
  let list = []
  for (let i = 0; i < 3; i++) list = addBlocked(list, { what: 'tonejs.github.io', network: true })
  assert.deepEqual(list, [{ what: 'tonejs.github.io', network: true }])
  for (let i = 0; i < 40; i++) list = addBlocked(list, { what: `host${i}.example`, network: true })
  assert.equal(list.length, 8)

  assert.equal(blockedNote([]), null)
  assert.equal(
    blockedNote([{ what: 'tonejs.github.io', network: true }, { what: 'cdn.example', network: true }]),
    'This track loads from tonejs.github.io, cdn.example. The player has no network access, so what it loads from there stays silent.'
  )
  assert.equal(blockedNote([{ what: 'eval', network: false }]), "The player's security policy refused: eval.")
})

test('the app origin is written into the player as inert data', async () => {
  const { buildPreviewDocument } = await load()
  const html = playerDocument(buildPreviewDocument('</script><script>window.x = 1</script>', ''))
  assert.equal(html.match(/<\/script>/g).length, 3, 'only the isolation, Tone.js and player scripts end')
  assert.match(html, /\\u003c\/script>\\u003cscript>window\.x = 1/)
})

test('the player gets the installed Tone.js build as text, never from a URL', async () => {
  const { buildPreviewDocument } = await load()
  const build = 'window.Tone = { note: "</script>ü" }'
  const html = playerDocument(buildPreviewDocument(APP, build))
  const sources = [...html.matchAll(/<script\b[^>]*\bsrc="([^"]*)"/g)].map(m => m[1])
  assert.equal(sources.length, 1)
  assert.match(sources[0], /^data:text\/javascript;charset=utf-8;base64,/)
  assert.equal(Buffer.from(sources[0].split(',')[1], 'base64').toString('utf8'), build)

  // The player passes the installed package's build, the one the server-side renderer runs
  const player = fs.readFileSync(path.join(AUDIO_COMPONENTS, 'AudioPreviewPlayer.jsx'), 'utf8')
  assert.equal(player.includes("import('tone/build/Tone.js?raw')"), true)
  for (const file of ['audio-preview-frame.js', 'player-frame.js', 'strudel-preview-frame.js']) {
    const frameSource = fs.readFileSync(path.join(__dirname, '../../client/src/utils', file), 'utf8')
    assert.equal(/https?:\/\//.test(frameSource), false, `${file} names no network origin`)
  }
})

test('the wrapper holds only the sandboxed player, and both documents carry the no-network policy', async () => {
  const { buildPreviewDocument } = await load()
  const { PLAYER_CSP, NETWORK_GLOBALS } = await loadIsolation()
  const wrapper = buildPreviewDocument(APP, '')
  assert.equal(/<script/.test(wrapper.replace(/srcdoc="[^"]*"/, '')), false, 'the wrapper runs no script')
  assert.match(wrapper, /<iframe sandbox="allow-scripts" allow="autoplay" srcdoc="/)
  assert.equal(wrapper.match(/<iframe/g).length, 1)
  for (const doc of [wrapper.replace(/srcdoc="[^"]*"/, ''), playerDocument(wrapper)]) {
    assert.ok(doc.includes(`<meta http-equiv="Content-Security-Policy" content="${PLAYER_CSP}">`))
    assert.ok(doc.includes('<meta http-equiv="x-dns-prefetch-control" content="off">'))
  }
  const csp = Object.fromEntries(PLAYER_CSP.split(';').map(d => d.trim().split(/\s+/)).map(([k, ...v]) => [k, v]))
  for (const directive of ['default-src', 'img-src', 'media-src', 'font-src', 'frame-src', 'child-src', 'object-src', 'form-action', 'base-uri']) {
    assert.deepEqual(csp[directive], ["'none'"], directive)
  }
  assert.deepEqual(csp['connect-src'], ['data:', 'blob:'])
  assert.deepEqual(csp['worker-src'], ['blob:'])
  assert.deepEqual(csp['require-trusted-types-for'], ["'script'"])
  assert.deepEqual(csp['trusted-types'], ['default'])
  assert.equal(/https?:|\*/.test(PLAYER_CSP), false, 'no host is allowed')
  // The isolation script comes first in the player
  const player = playerDocument(wrapper)
  assert.ok(player.indexOf('createPolicy') < player.indexOf('<script src='))
  // It parses (it runs only in a browser: client-player-frame-isolation.test.js)
  const isolation = [...player.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]).find(s => s.includes('createPolicy'))
  assert.doesNotThrow(() => new Function(isolation))
  for (const name of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'RTCDataChannel', 'speechSynthesis']) assert.ok(NETWORK_GLOBALS.includes(name), name)
})
