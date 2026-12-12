// The routers that once had their own error handler now answer errors through the shared one
// (middleware/error-handler.js): same statuses, 500 messages and extra fields as before, plus scrubbed
// messages and the request id in the log line. Every dependency is a stub; nothing touches live services.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const express = require('express')
const { loadOrCreateKey, getKey } = require('../../server/services/owner-key-service')
const { requestId } = require('../../server/middleware/request-id')
const { HttpError } = require('../../server/lib/http-error')
const { registerSecret } = require('../../server/lib/scrub')
const { RenderCodeError } = require('../../server/lib/media-render/runner')
const { createFeatureRoutes } = require('../../server/routes/features')
const { createSystemRoutes } = require('../../server/routes/system')
const { createMediaQualityRoutes } = require('../../server/routes/media-quality')
const { createMediaAnalysisRoutes } = require('../../server/routes/media-analysis')
const { createMediaRenderRoutes } = require('../../server/routes/media-renders')
const { createPolicyRoutes } = require('../../server/routes/policy')
const { createQueuesRoutes } = require('../../server/routes/queues')
const { createClientErrorRoutes } = require('../../server/routes/client-errors')
const { listen } = require('./helpers/http-server')

const keyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'router-errors-key-'))
loadOrCreateKey(keyDir)
test.after(() => fs.rmSync(keyDir, { recursive: true, force: true }))

const secret = `router-secret-${'k7'.repeat(10)}`
registerSecret(secret)
const noAudit = { record: () => {} }

// Each router with one route whose dependency calls fail() (sync or async, as the real one is).
const ROUTERS = [
  { name: 'features', base: '/api/features', route: '/', fallback: 'Internal server error',
    make: (fail) => createFeatureRoutes({ registry: { list: fail }, audit: noAudit }) },
  { name: 'system', base: '/api/system', route: '/health', fallback: 'System request failed',
    make: (fail) => createSystemRoutes({ health: { check: async () => fail() }, catalog: {} }) },
  { name: 'media quality', base: '/api/media/quality', route: '/glsl', method: 'POST', body: { source: 'void main() {}' },
    fallback: 'Media quality check failed', make: (fail) => createMediaQualityRoutes({ quality: { checkGlslSource: fail } }) },
  { name: 'media analysis', base: '/api/media/analysis', route: '/presets', fallback: 'Media analysis failed',
    make: (fail) => createMediaAnalysisRoutes({ analysis: { visionPresets: fail } }) },
  { name: 'media renders', base: '/api/media/renders', route: '/', fallback: 'Render request failed',
    make: (fail) => createMediaRenderRoutes({ service: { list: async () => fail() } }) },
  { name: 'policy', base: '/api/policy', route: '/rules', fallback: 'Policy request failed',
    make: (fail) => createPolicyRoutes({ policy: { listRules: fail }, audit: noAudit }) },
  { name: 'queues', base: '/api/queues', route: '/', fallback: 'Internal server error',
    make: (fail) => createQueuesRoutes({ store: { list: async () => fail() }, audit: noAudit }) },
  { name: 'client errors', base: '/api/client-errors', route: '/', fallback: 'Could not record the error report',
    make: (fail) => createClientErrorRoutes({ clientErrors: { list: async () => fail() } }) }
]
const byName = (name) => ROUTERS.find(r => r.name === name)

// Mounts the router with no app-level error handler of its own kind: a 418 means the router let an error through.
const start = async (t, router, error) => {
  const lines = []
  for (const method of ['log', 'error']) t.mock.method(console, method, (...args) => lines.push(args.join(' ')))
  const app = express()
  app.use(express.json())
  app.use(requestId)
  app.use(router.base, router.make(() => { throw error() }))
  app.use((err, req, res, _next) => res.status(418).json({ leaked: true }))
  const { url } = await listen(app, t)
  const res = await fetch(`${url}${router.base}${router.route}`, {
    method: router.method || 'GET',
    headers: { authorization: `Bearer ${getKey()}`, 'content-type': 'application/json', 'x-request-id': 'req-abc.123' },
    body: router.body && JSON.stringify(router.body)
  })
  return { status: res.status, body: await res.json(), lines }
}

for (const router of ROUTERS) {
  test(`${router.name}: an unexpected error is a 500 with the router's message, logged scrubbed with the request id`, async (t) => {
    const { status, body, lines } = await start(t, router, () => new Error(`disk full at ${os.homedir()}/data, token ${secret}`))
    assert.deepEqual({ status, body }, { status: 500, body: { success: false, error: router.fallback } })
    const logged = lines.find(line => line.includes('disk full'))
    assert.ok(logged, lines.join('\n'))
    assert.match(logged, /req-abc\.123/)
    assert.ok(!logged.includes(secret) && !logged.includes(os.homedir()), logged)
  })

  test(`${router.name}: an HttpError keeps its status and shows its scrubbed message`, async (t) => {
    const { status, body } = await start(t, router, () => new HttpError(409, `busy with ${os.homedir()}/data and ${secret}`))
    assert.deepEqual({ status, body }, { status: 409, body: { success: false, error: 'busy with ~/data and [redacted:secret]' } })
  })
}

test('features: an HttpError(500) (an unreadable features.json) still shows its message', async (t) => {
  const { status, body } = await start(t, byName('features'), () => new HttpError(500, 'features.json is not valid JSON'))
  assert.deepEqual({ status, body }, { status: 500, body: { success: false, error: 'features.json is not valid JSON' } })
})

test('media quality and analysis: a file ffmpeg cannot decode is a 422 with its message', async (t) => {
  const decode = () => Object.assign(new Error('ffmpeg could not decode clip.mp4'), { code: 'MEDIA_DECODE_FAILED' })
  for (const name of ['media quality', 'media analysis']) {
    const { status, body } = await start(t, byName(name), decode)
    assert.deepEqual({ status, body }, { status: 422, body: { success: false, error: 'ffmpeg could not decode clip.mp4' } }, name)
  }
})

test('media analysis: an HttpError keeps its code and AI error kind', async (t) => {
  const noVision = await start(t, byName('media analysis'), () => Object.assign(new HttpError(409, 'No AI preset can see images'), { code: 'NO_VISION_PRESET' }))
  assert.deepEqual(noVision.body, { success: false, error: 'No AI preset can see images', code: 'NO_VISION_PRESET' })
  const limited = await start(t, byName('media analysis'), () => Object.assign(new HttpError(503, 'AI provider unavailable'), { kind: 'rate-limit' }))
  assert.deepEqual({ status: limited.status, body: limited.body }, { status: 503, body: { success: false, error: 'AI provider unavailable', kind: 'rate-limit' } })
})

test('media renders: a code error is a 422 with its line, column and errors', async (t) => {
  const errors = [{ line: 4, message: "'x' : undeclared identifier" }]
  const { status, body } = await start(t, byName('media renders'), () => new RenderCodeError("'x' : undeclared identifier (line 4, column 2)", { line: 4, column: 2, errors }))
  assert.deepEqual({ status, body }, {
    status: 422,
    body: { success: false, error: "'x' : undeclared identifier (line 4, column 2)", line: 4, column: 2, errors }
  })
})
