/* global window */
// Runs a harness page in the sandboxed browser and hands out frames as PNG buffers. Problems with
// the user's code (syntax, runtime, shader compile errors, setup or frames that take too long)
// are RenderCodeErrors: HTTP 422 with the line in the user's code when one is known.
const { HttpError } = require('../http-error')
const { createSandboxedBrowser } = require('../../services/render-service')
const { buildHarnessHtml, buildFragmentShader, mapShaderLog, loadInstalledThree } = require('./harness')

const READY_TIMEOUT_MS = 30000
const FRAME_TIMEOUT_MS = 30000

class RenderCodeError extends HttpError {
  constructor (message, { line = null, column = null, errors = null } = {}) {
    super(422, message)
    this.name = 'RenderCodeError'
    this.line = line
    this.column = column
    this.errors = errors || (line ? [{ line, message }] : null)
  }
}

// Its own chromium (not the html-to-png one) with WebGL on SwiftShader: software rendering, so a
// shader draws the same pixels on every machine, GPU or not.
const createMediaBrowser = () => createSandboxedBrowser({ extraArgs: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] })

// Rejects with a RenderCodeError when `promise` takes longer than `ms`; the caller then closes the
// page, which stops whatever the code was doing.
const withTimeout = (promise, ms, label) => {
  let timer = null
  promise.catch(() => {})
  const timeout = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new RenderCodeError(`${label} took longer than ${ms / 1000} s; the code may never return`)), ms)
  })
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}

const codeError = (error, { shader, frame }) => {
  if (error.shaderLog) {
    const errors = mapShaderLog(error.shaderLog, shader)
    const first = errors.find(e => e.line) || errors[0] || { line: null, message: 'unknown error' }
    return new RenderCodeError(`Shader compile error${first.line ? ` on line ${first.line}` : ''}: ${first.message}`, { line: first.line, errors })
  }
  const where = error.line ? ` (line ${error.line}${error.column ? `, column ${error.column}` : ''})` : ''
  const prefix = frame === undefined ? '' : `Frame ${frame}: `
  return new RenderCodeError(`${prefix}${error.message}${where}`, { line: error.line, column: error.column })
}

const createHarnessRunner = ({
  browser = createMediaBrowser(),
  loadThree = loadInstalledThree,
  readyTimeoutMs = READY_TIMEOUT_MS,
  frameTimeoutMs = FRAME_TIMEOUT_MS
} = {}) => {
  // params: validated render input. Runs fn({ frame(n, t) -> PNG Buffer }) on a ready harness page.
  const open = async (params, fn) => {
    const three = params.kind === 'three' ? loadThree() : null
    if (params.kind === 'three' && !three) throw new HttpError(503, 'three.js is not installed')
    const html = buildHarnessHtml(params, { three })
    const shader = params.kind === 'glsl' ? buildFragmentShader(params.code) : null
    return browser.withPage({ width: params.width, height: params.height, timeoutMs: readyTimeoutMs }, async (page) => {
      await withTimeout(page.setContent(html, { waitUntil: 'load' }), readyTimeoutMs, 'Loading the code')
      const status = await withTimeout(page.evaluate(() => window.__harnessReady), readyTimeoutMs, 'Starting the code')
      if (!status.ok) throw codeError(status.error, { shader })
      return fn({
        frame: async (n, t) => {
          const result = await withTimeout(page.evaluate(([i, time]) => window.__harness.frame(i, time), [n, t]), frameTimeoutMs, `Frame ${n}`)
          if (!result.ok) throw codeError(result.error, { shader, frame: n })
          return Buffer.from(result.png.slice(result.png.indexOf(',') + 1), 'base64')
        }
      })
    })
  }
  return { open, close: () => browser.close() }
}

module.exports = { RenderCodeError, createMediaBrowser, createHarnessRunner, withTimeout }
