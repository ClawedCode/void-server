const test = require('node:test')
const assert = require('node:assert/strict')
const http = require('node:http')
const os = require('node:os')
const express = require('express')
const { errorHandler, verboseErrorHandler } = require('../../server/middleware/error-handler')
const { HttpError } = require('../../server/lib/http-error')
const { registerSecret } = require('../../server/lib/scrub')

const apiKey = ['sk', 'ant', 'api03', 'Zz9'.repeat(12)].join('-')
const secret = `handler-secret-${'q4'.repeat(10)}`
registerSecret(secret)

const quiet = (t) => {
  const lines = []
  for (const method of ['log', 'error']) t.mock.method(console, method, (...args) => lines.push(args.join(' ')))
  return lines
}

const serve = async (t, app) => {
  const server = http.createServer(app)
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  return (route) => fetch(`http://127.0.0.1:${server.address().port}${route}`)
    .then(async res => ({ status: res.status, body: await res.json() }))
}

const corrupt = () => Object.assign(new Error('ai-providers.json is not valid JSON; fix or remove it'), { code: 'CONFIG_CORRUPT' })

// One route per kind of error, all async so the rejection takes the lib/async-routes.js path.
const failing = () => {
  const router = express.Router()
  router.get('/plain', async () => { throw new Error(`disk full at ${os.homedir()}/data, key ${apiKey}`) })
  router.get('/http', async () => { throw new HttpError(404, `no chat under ${os.homedir()}/data`) })
  router.get('/http-500', async () => { throw new HttpError(500, 'Safety snapshot failed verification') })
  router.get('/status-code', (req, res, next) => next(Object.assign(new Error(`leaked ${secret}`), { statusCode: 409 })))
  router.get('/kind', async () => { throw Object.assign(new HttpError(503, 'AI provider unavailable'), { kind: 'rate-limit' }) })
  router.get('/bad-status', async () => { throw Object.assign(new Error('odd'), { status: 'ENOENT' }) })
  router.get('/corrupt', async () => { throw corrupt() })
  return router
}

test('the default handler keeps statuses, hides 500 messages and scrubs what it shows', async (t) => {
  const lines = quiet(t)
  const app = express()
  app.use(failing())
  app.use(errorHandler)
  const call = await serve(t, app)

  assert.deepEqual(await call('/plain'), { status: 500, body: { success: false, error: 'Internal server error' } })
  assert.deepEqual(await call('/http'), { status: 404, body: { success: false, error: 'no chat under ~/data' } })
  assert.deepEqual(await call('/http-500'), { status: 500, body: { success: false, error: 'Internal server error' } })
  assert.deepEqual(await call('/status-code'), { status: 409, body: { success: false, error: 'leaked [redacted:secret]' } })
  assert.deepEqual(await call('/kind'), { status: 503, body: { success: false, error: 'AI provider unavailable', kind: 'rate-limit' } })
  assert.deepEqual(await call('/bad-status'), { status: 500, body: { success: false, error: 'Internal server error' } })
  assert.deepEqual(await call('/corrupt'), {
    status: 500,
    body: { success: false, code: 'CONFIG_CORRUPT', error: 'ai-providers.json is not valid JSON; fix or remove it' }
  })
  assert.ok(lines.every(line => !line.includes(secret) && !line.includes(apiKey) && !line.includes(os.homedir())), lines.join('\n'))
})

test('the verbose handler also shows unexpected messages, scrubbed and with the home directory redacted', async (t) => {
  const lines = quiet(t)
  const app = express()
  const router = failing()
  router.use(verboseErrorHandler)
  app.use('/api', router)
  app.get('/outside', async () => { throw new Error('outside the verbose router') })
  app.use(errorHandler)
  const call = await serve(t, app)

  assert.deepEqual(await call('/api/plain'), { status: 500, body: { success: false, error: 'disk full at ~/data, key [redacted:api-key]' } })
  assert.deepEqual(await call('/api/http'), { status: 404, body: { success: false, error: 'no chat under ~/data' } })
  assert.deepEqual(await call('/api/http-500'), { status: 500, body: { success: false, error: 'Safety snapshot failed verification' } })
  assert.deepEqual(await call('/api/kind'), { status: 503, body: { success: false, error: 'AI provider unavailable', kind: 'rate-limit' } })
  assert.equal((await call('/api/corrupt')).body.code, 'CONFIG_CORRUPT')
  // Mounted on a router, it only answers for that router's routes.
  assert.deepEqual(await call('/outside'), { status: 500, body: { success: false, error: 'Internal server error' } })
  assert.ok(lines.some(line => line.includes('/api/plain')), lines.join('\n'))
  assert.ok(lines.every(line => !line.includes(apiKey) && !line.includes(os.homedir())), lines.join('\n'))
})

test('a stream that fails after its headers were sent is ended, not left hanging', async (t) => {
  quiet(t)
  const app = express()
  app.get('/stream', async (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream')
    res.flushHeaders()
    res.write('data: {"type":"line"}\n\n')
    throw new Error('stream broke')
  })
  app.use(errorHandler)
  const server = http.createServer(app)
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())

  const res = await fetch(`http://127.0.0.1:${server.address().port}/stream`, { signal: AbortSignal.timeout(5000) })
  assert.equal(res.status, 200)
  assert.equal(await res.text(), 'data: {"type":"line"}\n\n')
})
