/* global window */
// Renders Tone.js code offline in the sandboxed browser and brings the audio back as Float32 channel
// data, a chunk at a time. Problems with the code (runtime errors, a render that never finishes) are
// RenderCodeErrors: HTTP 422 with the line in the user code when one is known.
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

const createAudioRenderRunner = ({
  browser = createSandboxedBrowser({ maxPages: 1 }),
  loadTone = loadInstalledTone,
  readyTimeoutMs = READY_TIMEOUT_MS,
  renderTimeoutMs = RENDER_TIMEOUT_MS,
  chunkSamples = CHUNK_SAMPLES
} = {}) => {
  // params: { code, durationSec, sampleRate, channels } (validated) -> { sampleRate, channelData, pageErrors }
  const render = async (params, { onProgress = () => {} } = {}) => {
    const tone = loadTone()
    if (!tone) throw new HttpError(503, 'Tone.js is not installed (run npm install --prefix client)')
    const html = buildAudioHarnessHtml(params, { tone })
    return browser.withPage({ width: 64, height: 64, timeoutMs: readyTimeoutMs }, async (page) => {
      // Page routes win over the context's abort-everything route, for this one URL only
      await page.route(HARNESS_URL, route => route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        headers: { 'Content-Security-Policy': CSP },
        body: html
      }))
      await withTimeout(page.goto(HARNESS_URL, { waitUntil: 'load' }), readyTimeoutMs, 'Loading the code')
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
    })
  }
  return { render, close: () => browser.close() }
}

module.exports = { createAudioRenderRunner }
