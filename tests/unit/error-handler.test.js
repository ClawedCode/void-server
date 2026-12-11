const test = require('node:test')
const assert = require('node:assert/strict')
const http = require('node:http')
const express = require('express')
const { errorHandler } = require('../../server/middleware/error-handler')
const { asyncRoute } = require('../../server/lib/async-route')
const { HttpError, asyncRoute: forwardingRoute } = require('../../server/lib/http-error')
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

test('the global error handler scrubs client-facing messages', async (t) => {
  const lines = quiet(t)
  const app = express()
  app.get('/http', forwardingRoute(async () => { throw new HttpError(400, `bad key ${apiKey}`) }))
  app.get('/secret', (req, res, next) => next(Object.assign(new Error(`leaked ${secret}`), { status: 409 })))
  app.get('/crash', () => { throw new Error(`internal ${secret}`) })
  app.use(errorHandler)
  const call = await serve(t, app)

  assert.deepEqual(await call('/http'), { status: 400, body: { success: false, error: 'bad key [redacted:api-key]' } })
  assert.deepEqual(await call('/secret'), { status: 409, body: { success: false, error: 'leaked [redacted:secret]' } })
  assert.deepEqual(await call('/crash'), { status: 500, body: { success: false, error: 'Internal server error' } })
  assert.ok(lines.every(line => !line.includes(secret) && !line.includes(apiKey)), lines.join('\n'))
})

test('asyncRoute error bodies are scrubbed', async (t) => {
  const lines = quiet(t)
  const app = express()
  app.get('/boom', asyncRoute(async () => { throw new Error(`provider said ${apiKey} / ${secret}`) }))
  const call = await serve(t, app)

  const res = await call('/boom')
  assert.equal(res.status, 500)
  assert.equal(res.body.error, 'provider said [redacted:api-key] / [redacted:secret]')
  assert.ok(lines.every(line => !line.includes(secret) && !line.includes(apiKey)), lines.join('\n'))
})
