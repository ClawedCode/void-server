const test = require('node:test')
const assert = require('node:assert/strict')
const http = require('node:http')
const express = require('express')
const { requestId } = require('../../server/middleware/request-id')
const { errorHandler } = require('../../server/middleware/error-handler')
const { asyncRoute } = require('../../server/lib/async-route')

const quiet = (t) => {
  const lines = []
  for (const method of ['log', 'error']) t.mock.method(console, method, (...args) => lines.push(args.join(' ')))
  return lines
}

const serve = async (t, app) => {
  const server = http.createServer(app)
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  return (route, headers = {}) => fetch(`http://127.0.0.1:${server.address().port}${route}`, { headers })
    .then(async res => ({ status: res.status, header: res.headers.get('x-request-id'), body: await res.json() }))
}

const appWith = (routes) => {
  const app = express()
  app.use(requestId)
  routes(app)
  app.use(errorHandler)
  return app
}

test('each request gets a generated id, exposed on req.id and the response header', async (t) => {
  const call = await serve(t, appWith(app => app.get('/id', (req, res) => res.json({ id: req.id }))))
  const a = await call('/id')
  const b = await call('/id')
  assert.match(a.header, /^[0-9a-f-]{36}$/)
  assert.equal(a.body.id, a.header)
  assert.notEqual(a.header, b.header)
})

test('a safe incoming X-Request-Id is kept; an unsafe one is replaced', async (t) => {
  const call = await serve(t, appWith(app => app.get('/id', (req, res) => res.json({ id: req.id }))))
  assert.equal((await call('/id', { 'X-Request-Id': 'trace-abc_123.4' })).header, 'trace-abc_123.4')
  for (const unsafe of ['has space', 'a'.repeat(65), 'line\tbreak', 'semi;colon']) {
    const res = await call('/id', { 'X-Request-Id': unsafe })
    assert.notEqual(res.header, unsafe)
    assert.match(res.header, /^[0-9a-f-]{36}$/)
  }
})

test('the error handler and asyncRoute log lines name the request id', async (t) => {
  const lines = quiet(t)
  const call = await serve(t, appWith((app) => {
    app.get('/crash', () => { throw new Error('kaput') })
    app.get('/async', asyncRoute(async () => { throw new Error('async kaput') }))
  }))
  await call('/crash', { 'X-Request-Id': 'req-one' })
  await call('/async', { 'X-Request-Id': 'req-two' })
  assert.ok(lines.some(line => line.includes('req-one') && line.includes('kaput')), lines.join('\n'))
  assert.ok(lines.some(line => line.includes('req-two') && line.includes('async kaput')), lines.join('\n'))
})
