/* global window */
// Renders audio code offline in the sandboxed browser and brings the audio back as Float32 channel data,
// a chunk at a time. Every engine that renders in the browser builds a harness page that keeps one
// protocol (see page-runtime.js): window.__audioReady resolves { ok } once the code is in place, and
// window.__audioHarness has render(), progress() and chunk(channel, start, count). Problems with the code
// (runtime errors, a render that never finishes) are RenderCodeErrors: HTTP 422 with the line in the user
// code when one is known.
const { HttpError } = require('../http-error')
const { createSandboxedBrowser } = require('../../services/render-service')
const { RenderCodeError, withTimeout } = require('../media-render/runner')
const { buildAudioHarnessHtml, loadInstalledTone, HARNESS_URL, CSP } = require('./harness')
const { decodeFloat32Chunks } = require('./pcm')

const READY_TIMEOUT_MS = 30000
const RENDER_TIMEOUT_MS = 10 * 60 * 1000
const CHUNK_SAMPLES = 1 << 18 // 1 MiB of float32 per page round trip
const PROGRESS_MS = 250

const codeError = (error) => {
  const where = error.line ? ` (line ${error.line}${error.column ? `, column ${error.column}` : ''})` : ''
  return new RenderCodeError(`${error.message}${where}`, { line: error.line, column: error.column })
}

// The promise, or a rejection as soon as the signal aborts
const untilAborted = (promise, signal) => {
  if (!signal) return promise
  if (signal.aborted) return Promise.reject(new HttpError(503, 'The render was stopped'))
  let onAbort = null
  const aborted = new Promise((resolve, reject) => {
    onAbort = () => reject(new HttpError(503, 'The render was stopped'))
    signal.addEventListener('abort', onAbort, { once: true })
  })
  return Promise.race([promise, aborted]).finally(() => signal.removeEventListener('abort', onAbort))
}

/**
 * The shared browser side of every in-browser engine. renderPage({ html, csp, url }, { onProgress, signal })
 * serves the page at `url` (an https URL, so the page is a secure context; every other request stays
 * aborted by the sandboxed context) and resolves { sampleRate, channelData, pageErrors }.
 */
const createAudioPageRunner = ({
  browser = createSandboxedBrowser({ maxPages: 1 }),
  readyTimeoutMs = READY_TIMEOUT_MS,
  renderTimeoutMs = RENDER_TIMEOUT_MS,
  chunkSamples = CHUNK_SAMPLES
} = {}) => {
  const renderPage = ({ html, csp, url = HARNESS_URL }, { onProgress = () => {}, signal } = {}) =>
    untilAborted(browser.withPage({ width: 64, height: 64, timeoutMs: readyTimeoutMs }, async (page) => {
      // Page routes win over the context's abort-everything route, for this one URL only
      await page.route(url, route => route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        headers: { 'Content-Security-Policy': csp },
        body: html
      }))
      await withTimeout(page.goto(url, { waitUntil: 'load' }), readyTimeoutMs, 'Loading the code')
      const ready = await withTimeout(page.evaluate(() => window.__audioReady), readyTimeoutMs, 'Starting the code')
      if (!ready.ok) throw codeError(ready.error)

      let polling = false
      const timer = setInterval(() => {
        if (polling) return
        polling = true
        page.evaluate(() => window.__audioHarness.progress())
          .then(onProgress, () => {})
          .finally(() => { polling = false })
      }, PROGRESS_MS)
      const result = await withTimeout(page.evaluate(() => window.__audioHarness.render()), renderTimeoutMs, 'Rendering')
        .finally(() => clearInterval(timer))
      if (!result.ok) throw codeError(result.error)
      onProgress(1)

      const channelData = []
      for (let c = 0; c < result.channels; c++) {
        const samples = new Float32Array(result.length)
        for (let start = 0; start < result.length; start += chunkSamples) {
          const count = Math.min(chunkSamples, result.length - start)
          const chunk = await page.evaluate(([ch, s, n]) => window.__audioHarness.chunk(ch, s, n), [c, start, count])
          samples.set(decodeFloat32Chunks([chunk], count), start)
        }
        channelData.push(samples)
      }
      return { sampleRate: result.sampleRate, channelData, pageErrors: result.pageErrors }
    }), signal)

  return { renderPage, close: () => browser.close() }
}

// Tone.js on top of the page runner: render(params, { onProgress, signal }) with params
// { code, durationSec, sampleRate, channels } (validated)
const createAudioRenderRunner = ({ pageRunner = null, loadTone = loadInstalledTone, ...options } = {}) => {
  const pages = pageRunner || createAudioPageRunner(options)
  const render = async (params, { onProgress, signal } = {}) => {
    const tone = loadTone()
    if (!tone) throw new HttpError(503, 'Tone.js is not installed (run npm install --prefix client)')
    return pages.renderPage({ html: buildAudioHarnessHtml(params, { tone }), csp: CSP }, { onProgress, signal })
  }
  return { render, close: () => pages.close() }
}

module.exports = { createAudioPageRunner, createAudioRenderRunner, codeError }
