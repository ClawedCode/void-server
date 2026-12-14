// The Strudel player frame's document (client/src/utils/strudel-preview-frame.js) in real headless Chromium:
// its CSP and sandbox script keep track code off the network. WebRTC constructors are gone and cannot be
// put back, fetch and XHR reach no host, forms cannot submit and <base> cannot be set. Skipped cleanly when
// Chrome/Chromium is missing.
// page.evaluate bodies run in the page
/* global window, document, XMLHttpRequest */
const test = require('node:test')
const assert = require('node:assert/strict')
const { findChrome } = require('../../server/services/chrome-finder')
const { createSandboxedBrowser } = require('../../server/services/render-service')

const skip = findChrome() ? false : 'Chrome/Chromium not found'
const APP = 'http://localhost:4401'

let browser = null
test.before(() => { if (!skip) browser = createSandboxedBrowser({ maxPages: 1 }) })
test.after(() => browser?.close())

// Loads the frame document with a stand-in build, runs probe(page) and returns its answer with every
// http(s) request that got past the page's CSP and the CSP violations it reported
const inFrame = (probe) => browser.withPage({ width: 400, height: 300, timeoutMs: 15000 }, async (page) => {
  const { buildStrudelPreviewDocument } = await import('../../client/src/utils/strudel-preview-frame.js')
  // Chromium reports a request the CSP refused as a request that failed with "csp": it never left the page
  const tried = []
  const refusedByCsp = new Set()
  page.on('request', r => { if (/^(?:https?|wss?):/.test(r.url())) tried.push(r) })
  page.on('requestfailed', r => { if (r.failure()?.errorText === 'csp') refusedByCsp.add(r) })
  const doc = buildStrudelPreviewDocument(APP, { build: 'window.strudel = {}', durationSec: 4 })
    .replace('<head>', '<head><script>window.__violations = []; document.addEventListener("securitypolicyviolation", e => window.__violations.push(e.effectiveDirective))</script>')
  await page.setContent(doc)
  const answer = await probe(page)
  await page.waitForTimeout(300)
  const requests = tried.filter(r => !refusedByCsp.has(r)).map(r => r.url())
  return { answer, requests, violations: await page.evaluate(() => window.__violations) }
})

test('WebRTC constructors are removed before any script of the track runs, and stay removed', { skip }, async () => {
  const { answer, requests } = await inFrame(page => page.evaluate(() => {
    const name = 'RTCPeer' + 'Connection'
    const before = typeof globalThis[name]
    try { globalThis[name] = function () {} } catch {}
    let redefined = true
    try { Object.defineProperty(window, name, { value: function () {} }) } catch { redefined = false }
    return {
      before,
      after: typeof globalThis[name],
      redefined,
      deleted: delete window.webkitRTCPeerConnection,
      dataChannel: typeof RTCDataChannel
    }
  }))
  assert.deepEqual(answer, { before: 'undefined', after: 'undefined', redefined: false, deleted: false, dataChannel: 'undefined' })
  assert.deepEqual(requests, [])
})

test('fetch, XHR, beacons, forms and <base> reach no host', { skip }, async () => {
  const { answer, requests, violations } = await inFrame(page => page.evaluate(async () => {
    const fetched = await fetch('https://example.com/x').then(() => 'answered', err => err.message)
    const xhr = await new Promise(resolve => {
      const x = new XMLHttpRequest()
      x.onerror = () => resolve('blocked')
      x.onload = () => resolve('answered')
      try { x.open('GET', 'https://example.com/y'); x.send() } catch { resolve('blocked') }
    })
    // A beacon is queued (true) and then refused by connect-src: the requests list shows nothing left
    navigator.sendBeacon('https://example.com/b', 'x')
    const base = document.createElement('base')
    base.href = 'https://example.com/'
    document.head.appendChild(base)
    const form = document.createElement('form')
    form.action = 'https://example.com/f'
    form.method = 'POST'
    document.body.appendChild(form)
    form.submit()
    await new Promise(resolve => setTimeout(resolve, 200))
    return { fetched, xhr, stillHere: document.body.contains(form) }
  }))
  assert.match(answer.fetched, /network is off/)
  assert.equal(answer.xhr, 'blocked')
  assert.ok(violations.includes('connect-src'), `violations: ${violations}`)
  assert.equal(answer.stillHere, true, 'the form did not navigate the frame')
  assert.ok(violations.includes('form-action'), `violations: ${violations}`)
  assert.ok(violations.includes('base-uri'), `violations: ${violations}`)
  assert.deepEqual(requests, [])
})
