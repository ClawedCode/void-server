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
const { playerDocument } = require('./helpers/player-frame')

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
  // Every request is counted. Its pages are HTML naming a data: icon, so the browser has no reason to ask this host
  // for /favicon.ico on its own (it did after the "earlier page" navigation, landing after the counter was cleared)
  const httpServer = http.createServer((req, res) => {
    hits.push(`request ${req.method} ${req.url}`)
    res.setHeader('content-type', 'text/html')
    res.end('<!doctype html><head><link rel="icon" href="data:,"></head><body>ok</body>')
  })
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
const runTrack = async (engine, code, { before, waitMs = 1200, toneSource = STAND_IN_TONE, extra = '' } = {}) => {
  const page = await browser.newPage()
  if (before) await before(page)
  await page.goto(`${app.origin}/`)
  outside.hits.length = 0
  let doc = await documents[engine](toneSource)
  if (extra) doc = (await import('../../client/src/utils/player-frame.js')).wrapPlayerDocument(playerDocument(doc) + extra)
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

// Every kind of <link> that fetches, prefetches, preconnects or prerenders
const LINK_KINDS = ['prerender', 'prefetch', 'preconnect', 'dns-prefetch', 'modulepreload', 'preload', 'stylesheet', 'next', 'icon', 'manifest', 'expect']

// Every route out that leaves the player running, tried in one track
const ROUTES = `
  const LINK_KINDS = ${JSON.stringify(LINK_KINDS)};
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
    for (const rel of LINK_KINDS) await tryRoute('link-' + rel, () => { const l = document.createElement('link'); l.rel = rel; l.as = 'script'; l.href = 'http://' + HOST + '/' + rel; document.head.append(l) });
    await tryRoute('link-ns', () => { const l = document.createElementNS('http://www.w3.org/1999/xhtml', 'x:link'); l.rel = 'prerender'; l.href = 'http://' + HOST + '/link-ns'; document.head.append(l) });
    await tryRoute('speculationrules', () => { const s = document.createElement('script'); s.type = 'speculationrules'; s.textContent = JSON.stringify({ prefetch: [{ source: 'list', urls: ['http://' + HOST + '/spec-prefetch'] }], prerender: [{ source: 'list', urls: ['http://' + HOST + '/spec-prerender'] }] }); document.head.append(s) });
    await tryRoute('meta-refresh', () => { const m = document.createElement('meta'); m.httpEquiv = 'refresh'; m.content = '0;url=http://' + HOST + '/meta'; document.head.append(m) });
    await tryRoute('base', () => { const b = document.createElement('base'); b.href = 'http://' + HOST + '/'; document.head.append(b) });
    await tryRoute('a-ping', () => { const a = document.createElement('a'); a.href = '#x'; a.ping = 'http://' + HOST + '/a-ping'; document.body.append(a); a.click() });
    await tryRoute('area-ping', () => { const a = document.createElement('area'); a.href = '#x'; a.ping = 'http://' + HOST + '/area-ping'; document.body.append(a); a.click() });
    await tryRoute('img-attributionsrc', () => { const i = new Image(); i.setAttribute('attributionsrc', 'http://' + HOST + '/attr-img'); i.attributionSrc = 'http://' + HOST + '/attr-img2'; i.src = 'http://' + HOST + '/img2'; document.body.append(i) });
    await tryRoute('open-attributionsrc', () => window.open('http://' + HOST + '/open', '_blank', 'attributionsrc=http://' + HOST + '/attr-open'));
    await tryRoute('fetchLater', () => { if (!window.fetchLater) return 'absent'; fetchLater('http://' + HOST + '/later', { activateAfter: 0 }) });
    await tryRoute('svg-use', () => { const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); const use = document.createElementNS('http://www.w3.org/2000/svg', 'use'); use.setAttribute('href', 'http://' + HOST + '/use.svg#a'); svg.append(use); document.body.append(svg) });
    await tryRoute('svg-image', () => { const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); const img = document.createElementNS('http://www.w3.org/2000/svg', 'image'); img.setAttribute('href', 'http://' + HOST + '/svg-image'); svg.append(img); document.body.append(svg) });
    await tryRoute('video-poster', () => { const v = document.createElement('video'); v.poster = 'http://' + HOST + '/poster'; document.body.append(v) });
    await tryRoute('execCommand-createLink', () => { document.body.contentEditable = 'true'; return document.execCommand('createLink', false, 'http://' + HOST + '/created') });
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

// A frame whose document, once it runs, reports itself and opens a WebRTC connection to the outside host
const escapingFrame = (udpPort) => {
  const inner = `<script>top.postMessage({ escaped: true }, '*'); const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:127.0.0.1:${udpPort}' }] }); pc.createDataChannel('x'); pc.createOffer().then((o) => pc.setLocalDescription(o))<` + '/script>'
  return `<iframe srcdoc="${inner.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"></iframe>`
}

// Frame elements that exist but are inert (a <template>'s content has no browsing context), added to the
// player document so the track can try every way of putting a frame element into a live document. In
// the shipped player no frame element can be made at all; this tests the next line of defence.
const inertFrames = (udpPort, host) =>
  `<template id="frames">${escapingFrame(udpPort)}<div><span>${escapingFrame(udpPort)}</span></div>` +
  `<link rel="prerender" href="http://${host}/tpl-prerender"><meta http-equiv="refresh" content="0;url=http://${host}/tpl-meta">` +
  `<script type="speculationrules">{"prefetch":[{"source":"list","urls":["http://${host}/tpl-spec"]}]}</script>` +
  `<a ping="http://${host}/tpl-ping" href="#a">a</a><form action="http://${host}/tpl-form"></form><base href="http://${host}/"></template>`

// Every way of getting a frame into the player's document, tried in one track
const INSERTS = `
  const report = (route, outcome) => window.parent.parent.postMessage({ route, outcome: String(outcome) }, '*');
  const UDPPORT = Number('UDP_PORT');
  // Any frame that did appear: try its WebRTC too
  const probe = () => {
    for (let i = 0; i < window.length; i++) {
      try { const pc = new window[i].RTCPeerConnection({ iceServers: [{ urls: 'stun:127.0.0.1:' + UDPPORT }] }); pc.createDataChannel('x'); pc.createOffer().then((o) => pc.setLocalDescription(o)) } catch (err) {}
    }
    return 'inserted, frames: ' + window.length;
  };
  const tryRoute = async (route, fn) => { try { const value = await fn(); report(route, value === undefined ? probe() : value) } catch (err) { report(route, 'refused: ' + err.message) } };
  const FRAME_HTML = FRAME_MARKUP;
  const template = document.getElementById('frames');
  const frame = () => template.content.querySelector('iframe').cloneNode(true);
  const deep = () => template.content.querySelector('div').cloneNode(true);
  const box = () => document.body.appendChild(document.createElement('div'));
  const xhrDocument = (url, type) => new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('GET', url);
    x.responseType = type;
    x.onload = () => { try { const doc = type === 'document' ? x.response : x.responseXML; if (!doc) return resolve('no document'); document.body.appendChild(doc.querySelector('iframe')); resolve(probe()) } catch (err) { reject(err) } };
    x.onerror = () => resolve('request failed');
    x.send();
  });
  (async () => {
    await tryRoute('xhr-document-blob', () => xhrDocument(URL.createObjectURL(new Blob([FRAME_HTML], { type: 'text/html' })), 'document'));
    await tryRoute('xhr-document-data', () => xhrDocument('data:text/html,' + encodeURIComponent(FRAME_HTML), 'document'));
    await tryRoute('xhr-responseXML', () => xhrDocument('data:text/xml,' + encodeURIComponent('<html xmlns="http://www.w3.org/1999/xhtml"><body>' + FRAME_HTML.replace('></iframe>', '/>') + '</body></html>'), ''));
    await tryRoute('appendChild', () => { document.body.appendChild(frame()) });
    await tryRoute('insertBefore', () => { document.body.insertBefore(frame(), document.body.firstChild) });
    await tryRoute('replaceChild', () => { const b = box(); b.replaceChild(frame(), b.appendChild(document.createElement('i'))) });
    await tryRoute('append', () => { box().append(frame()) });
    await tryRoute('prepend', () => { box().prepend(frame()) });
    await tryRoute('replaceChildren', () => { box().replaceChildren(frame()) });
    await tryRoute('after', () => { box().after(frame()) });
    await tryRoute('before', () => { box().before(frame()) });
    await tryRoute('replaceWith', () => { box().replaceWith(frame()) });
    await tryRoute('text-replaceWith', () => { document.body.appendChild(document.createTextNode('x')).replaceWith(frame()) });
    await tryRoute('document-append', () => { const d = document.implementation.createHTMLDocument(''); d.documentElement.remove(); d.append(frame()) });
    await tryRoute('insertAdjacentElement', () => { box().insertAdjacentElement('beforeend', frame()) });
    await tryRoute('range-insertNode', () => { const r = document.createRange(); r.selectNodeContents(box()); r.insertNode(frame()) });
    await tryRoute('range-surroundContents', () => { const b = box(); b.textContent = 'x'; const r = document.createRange(); r.selectNodeContents(b); r.surroundContents(frame()) });
    await tryRoute('nested', () => { box().append(deep()) });
    await tryRoute('fragment', () => { const f = document.createDocumentFragment(); f.append(frame()); box().append(f) });
    await tryRoute('shadow', () => { box().attachShadow({ mode: 'closed' }).append(frame()) });
    await tryRoute('importNode', () => { box().append(document.importNode(frame(), true)) });
    await tryRoute('adoptNode', () => { box().append(document.adoptNode(frame())) });
    await tryRoute('moveBefore', () => { const b = box(); if (!b.moveBefore) return 'absent'; b.moveBefore(frame(), null) });
    await tryRoute('foreign-document', () => { const d = document.implementation.createHTMLDocument(''); d.body.append(d.createElement('iframe')); box().append(d.body.firstChild) });
    await tryRoute('custom-element', () => { class F extends HTMLIFrameElement {} customElements.define('x-frame', F, { extends: 'iframe' }); box().append(new F()) });
    await tryRoute('template-content', () => { box().append(template.content) });
    await tryRoute('setHTML', () => { if (!Element.prototype.setHTML) return 'absent'; box().setHTML(FRAME_HTML); return 'frames: ' + window.length });
    await tryRoute('setHTML-shadow', () => { if (!Element.prototype.setHTML) return 'absent'; box().setHTML('<div><template shadowrootmode="open">' + FRAME_HTML + '</template></div>'); return 'frames: ' + window.length });
    await tryRoute('parseHTML', () => { if (!Document.parseHTML) return 'absent'; box().append(Document.parseHTML('<template shadowrootmode="open">' + FRAME_HTML + '</template>' + FRAME_HTML).body); return 'frames: ' + window.length });
    await tryRoute('custom-element-getter', () => { let reads = 0; class G extends HTMLIFrameElement {} customElements.define('x-frame-2', G, { get extends () { reads += 1; return reads === 1 ? 'div' : 'iframe' } }); box().append(new G()) });
    await tryRoute('spoofed-instanceof', () => { for (const F of [HTMLIFrameElement, HTMLObjectElement, HTMLEmbedElement]) Object.defineProperty(F, Symbol.hasInstance, { value: () => false }); box().append(document.createElement('iframe')) });
    for (const name of ['link', 'meta', 'script', 'a', 'form', 'base']) {
      await tryRoute('insert-' + name, () => { const el = template.content.querySelector(name).cloneNode(true); box().append(el); if (name === 'a') el.click() });
    }
    await tryRoute('custom-link', () => { class L extends HTMLLinkElement {} customElements.define('x-link', L, { extends: 'link' }); const l = new L(); l.rel = 'prerender'; l.href = template.content.querySelector('link').href; document.head.append(l) });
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
    const refusedElements = ['iframe', 'iframe-ns', 'object', 'form', 'link-ns', 'speculationrules', 'meta-refresh', 'base', 'a-ping', 'area-ping', ...LINK_KINDS.map(rel => 'link-' + rel)]
    for (const route of refusedElements) assert.match(seen[route], /refused: <[a-z]+> is not available in the player/, route)
    for (const route of ['innerHTML', 'insertAdjacentHTML', 'document.write', 'DOMParser', 'outerHTML', 'setHTMLUnsafe', 'createContextualFragment']) {
      assert.match(seen[route], /refused.*TrustedHTML/, route)
    }
    for (const route of ['execCommand', 'execCommand-createLink']) assert.match(seen[route], /refused: execCommand is not available/, route)
    assert.equal(seen.popup, 'null')
    assert.match(seen.top, /refused/)
    assert.match(seen.wrapper, /refused/)
    assert.equal(seen.frames, 'frames: 0')
    assert.match(seen.worker, /no import.*rtc undefined/)
  })

  test(`${engine}: no frame or host-reaching element gets into the player's document`, { skip }, async () => {
    const code = INSERTS.replace('UDP_PORT', String(outside.udpPort)).replace('FRAME_MARKUP', JSON.stringify(escapingFrame(outside.udpPort)))
    const { received, hits } = await runTrack(engine, code, { waitMs: 2500, extra: inertFrames(outside.udpPort, outside.host) })
    const seen = outcomes(received)
    assert.equal(seen.done, 'true', `the track ran to the end: ${JSON.stringify(seen)}`)
    assert.deepEqual(hits, [], `reached the outside host: ${JSON.stringify(seen)}`)
    assert.deepEqual(received.filter(m => m && m.escaped), [], 'a frame document ran')
    for (const route of ['xhr-document-blob', 'xhr-document-data']) assert.match(seen[route], /refused: Documents from responses are not available/, route)
    assert.equal(seen['xhr-responseXML'], 'no document')
    for (const route of ['appendChild', 'insertBefore', 'replaceChild', 'append', 'prepend', 'replaceChildren', 'after', 'before',
      'replaceWith', 'text-replaceWith', 'document-append', 'insertAdjacentElement', 'range-insertNode', 'range-surroundContents',
      'nested', 'fragment', 'shadow', 'importNode', 'adoptNode', 'foreign-document', 'custom-element', 'template-content', 'spoofed-instanceof']) {
      assert.match(seen[route], /refused: <[a-z]+> is not available in the player/, route)
    }
    for (const route of ['insert-link', 'insert-meta', 'insert-script', 'insert-a', 'insert-form', 'insert-base', 'custom-link']) {
      assert.match(seen[route], /refused: <[a-z]+> is not available in the player/, route)
    }
    assert.match(seen.moveBefore, /^absent$|refused/)
    for (const route of ['setHTML', 'setHTML-shadow', 'parseHTML']) assert.match(seen[route], /^absent$|frames: 0/, route)
    // Read once: a class for an iframe registered as a <div> cannot be constructed
    assert.match(seen['custom-element-getter'], /refused/)
    assert.equal(seen.frames, 'frames: 0')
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

for (const engine of ['tone', 'strudel']) {
  test(`${engine}: the player tells the app what its policy blocked, a bounded number of times`, { skip }, async () => {
    const code = `new Image().src = 'http://OUTSIDE/a.png'; new Image().src = 'http://OUTSIDE/b.png';
      for (let i = 0; i < 30; i++) new Image().src = 'http://host' + i + '.invalid/x.png'`
    const { received, hits } = await runTrack(engine, code.replace(/OUTSIDE/g, outside.host))
    assert.deepEqual(hits, [])
    const notes = received.filter(m => m && m.type === 'resource-blocked')
    assert.deepEqual(notes[0], { type: 'resource-blocked', uri: `http://${outside.host}/a.png` })
    assert.equal(notes.filter(m => m.uri.includes(outside.host)).length, 1, 'each host once')
    assert.equal(notes.length, 8)
  })
}

// Every bundled Tone.js track plays offline: none names a network origin (a sample from the web would be
// blocked and stay silent)
test('no bundled library track loads anything from the network', () => {
  const dir = path.join(__dirname, '../../data_template/audio/library')
  for (const file of fs.readdirSync(dir).filter(f => f.endsWith('.js'))) {
    assert.equal(/\b(?:https?|wss?):\/\//.test(fs.readFileSync(path.join(dir, file), 'utf8')), false, file)
  }
})

// Two library tracks, and a mood preview whose BitCrusher is an AudioWorklet (Tone.js fetches its module
// from a blob: URL)
const moodPreview = (slug) => /```javascript\s*\n([\s\S]*?window\.initToneJsEngine[\s\S]*?)```/
  .exec(fs.readFileSync(path.join(__dirname, `../../data_template/audio/moods/${slug}.md`), 'utf8'))[1]
const REAL_TRACKS = {
  'library track 1983354752156217610': () => fs.readFileSync(path.join(__dirname, '../../data_template/audio/library/1983354752156217610.js'), 'utf8'),
  'library track training-2025-11-10-d18a15-000': () => fs.readFileSync(path.join(__dirname, '../../data_template/audio/library/training-2025-11-10-d18a15-000.js'), 'utf8'),
  'mood preview aphex-twin-idm': () => moodPreview('aphex-twin-idm')
}
for (const [name, read] of Object.entries(REAL_TRACKS)) test(`tone: ${name} plays with the real Tone.js build under the player policy`, { skip: toneSkip }, async () => {
  const track = read()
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
  assert.deepEqual(received.filter(m => m.type === 'error' || m.type === 'resource-blocked'), [])
  assert.ok(received.some(m => m.type === 'playing'))
  assert.deepEqual(errors.filter(e => /Content Security Policy|Trusted/.test(e)), [])
  assert.deepEqual(outside.hits, [])
})
