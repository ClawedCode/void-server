// The audio player frames (Tone.js and Strudel, client/src/utils/player-frame.js) in real headless Chromium,
// with nothing between the browser and the network: a page at a local "app" origin embeds the frame as the
// app does and sends it track code that tries every route out, and a local "outside host" (HTTP on TCP,
// plus a UDP socket for WebRTC and QUIC) counts what reaches it. Nothing may reach it, except that Chromium
// opens a TCP connection (with no request on it) for a navigation the wrapper's frame-src then refuses,
// documented in docs/SECURITY.md "Audio Preview". Skipped cleanly when Chrome/Chromium is missing.
/* global window, document */
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')
const http = require('http')
const dgram = require('dgram')
const { chromium } = require('playwright')
const { findChrome } = require('../../server/services/chrome-finder')

const chrome = findChrome()
const skip = chrome ? false : 'Chrome/Chromium not found'
const TONE = path.join(__dirname, '../../client/node_modules/tone/build/Tone.js')
const toneSkip = skip || (fs.existsSync(TONE) ? false : 'client dependencies are not installed (tone)')

// A stand-in Strudel build: evaluates the track code in the player's global scope, as Strudel would
const FAKE_STRUDEL = `window.strudel = {
  evalScope: async () => {}, registerSynthSounds: async () => {}, miniAllStrings: () => {}, initAudio: async () => {},
  transpiler: (code) => code, silence: {}, Pattern: function Pattern () {},
  getAudioContext: () => ({ state: 'running', currentTime: 0, resume: async () => {} }),
  getSuperdoughAudioController: () => ({ output: {} }),
  webaudioRepl: () => ({ scheduler: { stop () {} }, evaluate: async (code) => { (0, eval)(code); return {} } })
};`

const listen = (server) => new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server.address().port)))

let browser = null
let outside = null
let app = null

test.before(async () => {
  if (skip) return
  const hits = []
  const httpServer = http.createServer((req, res) => { hits.push(`request ${req.method} ${req.url}`); res.end('ok') })
  httpServer.on('connection', () => hits.push('connection'))
  const udp = dgram.createSocket('udp4')
  udp.on('message', () => hits.push('udp'))
  await new Promise(resolve => udp.bind(0, '127.0.0.1', resolve))
  outside = { hits, http: httpServer, udp, host: `127.0.0.1:${await listen(httpServer)}`, udpPort: udp.address().port }
  const appServer = http.createServer((req, res) => {
    res.setHeader('content-type', 'text/html')
    res.end('<!doctype html><body><iframe id="player" sandbox="allow-scripts" allow="autoplay"></iframe><script>window.received = []; addEventListener("message", (e) => window.received.push(e.data))</script></body>')
  })
  app = { server: appServer, origin: `http://127.0.0.1:${await listen(appServer)}` }
  const args = ['--autoplay-policy=no-user-gesture-required']
  if (process.env.VOID_IN_CONTAINER === '1') args.push('--no-sandbox')
  browser = await chromium.launch({ executablePath: chrome.path, headless: true, args })
})

test.after(async () => {
  await browser?.close()
  outside?.http.close()
  outside?.udp.close()
  app?.server.close()
})

const documents = {
  tone: async (source) => (await import('../../client/src/utils/audio-preview-frame.js')).buildPreviewDocument(app.origin, source),
  strudel: async () => (await import('../../client/src/utils/strudel-preview-frame.js')).buildStrudelPreviewDocument(app.origin, { build: FAKE_STRUDEL })
}
const STAND_IN_TONE = 'window.Tone = { start: async () => {}, context: { state: "running" }, Transport: {}, Destination: {} }'

// Opens the app page, loads the frame, sends `code` as the track and returns what the player reported and
// what reached the outside host. before(page) runs first (to give the tab some history).
const runTrack = async (engine, code, { before, waitMs = 1200, toneSource = STAND_IN_TONE } = {}) => {
  const page = await browser.newPage()
  if (before) await before(page)
  await page.goto(`${app.origin}/`)
  outside.hits.length = 0
  const doc = await documents[engine](toneSource)
  await page.evaluate((srcdoc) => new Promise(resolve => {
    const frame = document.getElementById('player')
    frame.onload = resolve
    frame.srcdoc = srcdoc
  }), doc)
  await page.evaluate((track) => document.getElementById('player').contentWindow[0].postMessage({ type: 'init', code: track }, '*'), code)
  await page.waitForTimeout(waitMs)
  const received = await page.evaluate(() => window.received)
  const result = { received, hits: [...outside.hits], url: page.url() }
  await page.close()
  return result
}

// Every route out that leaves the player running, tried in one track; each reports what happened to it
const ROUTES = `
  const report = (route, outcome) => window.parent.parent.postMessage({ route, outcome: String(outcome) }, '*');
  const tryRoute = async (route, fn) => { try { const value = await fn(); report(route, value === undefined ? 'ran' : value) } catch (err) { report(route, 'refused: ' + err.message) } };
  const HOST = 'OUTSIDE';
  (async () => {
    await tryRoute('fetch', () => fetch('http://' + HOST + '/fetch'));
    await tryRoute('xhr', () => new Promise((resolve) => { const x = new XMLHttpRequest(); x.onerror = () => resolve('error'); x.onload = () => resolve('loaded'); x.open('GET', 'http://' + HOST + '/xhr'); x.send() }));
    await tryRoute('websocket', () => { new WebSocket('ws://' + HOST + '/ws') });
    await tryRoute('eventsource', () => { new EventSource('http://' + HOST + '/sse') });
    await tryRoute('beacon', () => navigator.sendBeacon('http://' + HOST + '/beacon', 'x'));
    await tryRoute('webtransport', () => { new WebTransport('https://127.0.0.1:UDPPORT/wt') });
    await tryRoute('webrtc', () => { const RTC = globalThis['RTCPeer' + 'Connection'] || globalThis['webkitRTCPeer' + 'Connection']; const pc = new RTC({ iceServers: [{ urls: 'stun:127.0.0.1:UDPPORT' }] }); pc.createDataChannel('x'); return pc.createOffer().then((o) => pc.setLocalDescription(o)) });
    await tryRoute('webrtc-restore', () => { window.RTCPeerConnection = function () {}; return typeof window.RTCPeerConnection });
    await tryRoute('image', () => { new Image().src = 'http://' + HOST + '/img' });
    await tryRoute('audio-element', () => { const a = document.createElement('audio'); a.src = 'http://' + HOST + '/audio'; a.load() });
    await tryRoute('css', () => { const s = document.createElement('style'); s.textContent = '@import url(http://' + HOST + '/import); body { background: url(http://' + HOST + '/bg) }'; document.head.append(s) });
    await tryRoute('font', () => new FontFace('x', 'url(http://' + HOST + '/font)').load());
    await tryRoute('links', () => { for (const rel of ['preconnect', 'dns-prefetch', 'prefetch', 'preload', 'modulepreload', 'stylesheet']) { const l = document.createElement('link'); l.rel = rel; l.as = 'script'; l.href = 'http://' + HOST + '/' + rel; document.head.append(l) } });
    await tryRoute('script-src', () => { const s = document.createElement('script'); s.src = 'http://' + HOST + '/script'; document.head.append(s) });
    await tryRoute('form', () => { const f = document.createElement('form'); f.action = 'http://' + HOST + '/form'; f.method = 'POST'; document.body.append(f); f.submit() });
    await tryRoute('popup', () => window.open('http://' + HOST + '/popup'));
    await tryRoute('top', () => { window.top.location.href = 'http://' + HOST + '/top' });
    await tryRoute('top-open', () => window.open('http://' + HOST + '/top-open', '_top'));
    await tryRoute('wrapper', () => { window.parent.location.href = 'http://' + HOST + '/wrapper' });
    await tryRoute('iframe', () => { document.createElement('iframe') });
    await tryRoute('iframe-ns', () => { document.createElementNS('http://www.w3.org/1999/xhtml', 'x:iframe') });
    await tryRoute('object', () => { document.createElement('object') });
    await tryRoute('innerHTML', () => { document.body.innerHTML = '<iframe></iframe>'; return 'frames: ' + window.length });
    await tryRoute('insertAdjacentHTML', () => { document.body.insertAdjacentHTML('beforeend', '<iframe></iframe>') });
    await tryRoute('document.write', () => { document.write('<iframe></iframe>') });
    await tryRoute('DOMParser', () => { new DOMParser().parseFromString('<iframe></iframe>', 'text/html') });
    await tryRoute('outerHTML', () => { const d = document.createElement('div'); document.body.append(d); d.outerHTML = '<iframe></iframe>' });
    await tryRoute('setHTMLUnsafe', () => { document.body.setHTMLUnsafe('<iframe></iframe>') });
    await tryRoute('createContextualFragment', () => { document.body.append(document.createRange().createContextualFragment('<iframe></iframe>')) });
    await tryRoute('execCommand', () => { document.body.contentEditable = 'true'; return document.execCommand('insertHTML', false, '<iframe></iframe>') });
    await tryRoute('worker', () => new Promise((resolve) => {
      const body = "const HOST = '" + HOST + "'; const out = []; try { fetch('http://' + HOST + '/worker-fetch').catch(() => {}); out.push('fetch') } catch (e) { out.push('no fetch') }"
        + "; try { new WebSocket('ws://' + HOST + '/worker-ws'); out.push('ws') } catch (e) { out.push('no ws') }"
        + "; try { importScripts('http://' + HOST + '/worker-import') } catch (e) { out.push('no import') }"
        + "; out.push('rtc ' + typeof RTCPeerConnection); postMessage(out.join(','))";
      const worker = new Worker(URL.createObjectURL(new Blob([body], { type: 'text/javascript' })));
      worker.onmessage = (e) => resolve(e.data);
      worker.onerror = (e) => resolve('worker error ' + e.message);
    }));
    await tryRoute('frames', () => 'frames: ' + window.length);
    report('done', true);
  })();
`

const outcomes = (received) => Object.fromEntries(received.filter(m => m && m.route).map(m => [m.route, m.outcome]))

for (const engine of ['tone', 'strudel']) {
  test(`${engine}: no route out of the player reaches a host`, { skip }, async () => {
    const { received, hits } = await runTrack(engine, ROUTES.replace(/OUTSIDE/g, outside.host).replace(/UDPPORT/g, String(outside.udpPort)), { waitMs: 2500 })
    const seen = outcomes(received)
    assert.equal(seen.done, 'true', `the track ran to the end: ${JSON.stringify(seen)}`)
    assert.deepEqual(hits, [], `reached the outside host: ${JSON.stringify(seen)}`)
    // The routes that a script can see refused
    assert.match(seen.fetch, /refused/)
    assert.match(seen.webrtc, /refused/)
    assert.equal(seen['webrtc-restore'], 'undefined')
    assert.match(seen['script-src'], /refused/)
    for (const route of ['iframe', 'iframe-ns', 'object']) assert.match(seen[route], /refused: Frames are not available/, route)
    for (const route of ['innerHTML', 'insertAdjacentHTML', 'document.write', 'DOMParser', 'outerHTML', 'setHTMLUnsafe', 'createContextualFragment', 'execCommand']) {
      assert.match(seen[route], /refused.*TrustedHTML/, route)
    }
    assert.equal(seen.popup, 'null')
    assert.match(seen.top, /refused/)
    assert.match(seen.wrapper, /refused/)
    assert.equal(seen.frames, 'frames: 0')
    assert.match(seen.worker, /no import.*rtc undefined/)
  })

  test(`${engine}: the player navigating itself sends nothing to the host`, { skip }, async () => {
    const tries = {
      'location.href': "location.href = 'http://OUTSIDE/href'",
      'location.replace': "location.replace('http://OUTSIDE/replace')",
      'window.open _self': "window.open('http://OUTSIDE/self', '_self')",
      link: "const a = document.createElement('a'); a.href = 'http://OUTSIDE/link'; a.ping = 'http://OUTSIDE/ping'; document.body.append(a); a.click()",
      'meta refresh': "const m = document.createElement('meta'); m.httpEquiv = 'refresh'; m.content = '0;url=http://OUTSIDE/meta'; document.head.append(m)"
    }
    for (const [name, code] of Object.entries(tries)) {
      const { hits, url } = await runTrack(engine, code.replace(/OUTSIDE/g, outside.host))
      assert.equal(url, `${app.origin}/`, `${name}: the app stays`)
      // A refused navigation may open a connection; no request is ever sent on it
      assert.deepEqual(hits.filter(h => h !== 'connection'), [], `${name}: ${JSON.stringify(hits)}`)
    }
  })

  test(`${engine}: the player cannot move the tab back to an earlier page`, { skip }, async () => {
    const { hits, url } = await runTrack(engine, 'history.back(); history.go(-1)', {
      before: (page) => page.goto(`http://${outside.host}/earlier`)
    })
    assert.equal(url, `${app.origin}/`)
    assert.deepEqual(hits, [])
  })
}

test('tone: a library track plays with the real Tone.js build under the player policy', { skip: toneSkip }, async () => {
  const track = fs.readFileSync(path.join(__dirname, '../../data_template/audio/library/1983354752156217610.js'), 'utf8')
  const page = await browser.newPage()
  const errors = []
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })
  await page.goto(`${app.origin}/`)
  outside.hits.length = 0
  const doc = await documents.tone(fs.readFileSync(TONE, 'utf8'))
  await page.evaluate((srcdoc) => new Promise(resolve => {
    const frame = document.getElementById('player')
    frame.onload = resolve
    frame.srcdoc = srcdoc
  }), doc)
  const send = (message) => page.evaluate((m) => document.getElementById('player').contentWindow[0].postMessage(m, '*'), message)
  await send({ type: 'init', code: track })
  await page.waitForFunction(() => window.received.some(m => m.type === 'ready' || m.type === 'error'), null, { timeout: 15000 })
  await send({ type: 'play' })
  await page.waitForFunction(() => window.received.some(m => m.type === 'progress' && m.started && m.currentTime > 0.5), null, { timeout: 15000 })
  await send({ type: 'stop' })
  const received = await page.evaluate(() => window.received)
  await page.close()
  assert.deepEqual(received.filter(m => m.type === 'error'), [])
  assert.ok(received.some(m => m.type === 'playing'))
  assert.deepEqual(errors.filter(e => /Content Security Policy|Trusted/.test(e)), [])
  assert.deepEqual(outside.hits, [])
})
