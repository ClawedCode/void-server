// server/lib/async-routes.js: Express 4 does not catch a rejected promise from an async handler, so one
// failing await (a service that is down) became an unhandled rejection and stopped the whole server.
// With the patch loaded, the rejection goes to next(err) and the JSON error handler answers instead.
const test = require('node:test')
const assert = require('node:assert/strict')
const http = require('node:http')

require('../../server/lib/async-routes')
const express = require('express')
const { errorHandler } = require('../../server/middleware/error-handler')

const listen = async (t, app) => {
  const server = http.createServer(app)
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const base = `http://127.0.0.1:${server.address().port}`
  return async (path) => {
    const res = await fetch(base + path)
    return { status: res.status, body: await res.json() }
  }
}

const watchUnhandled = (t) => {
  const seen = []
  const onRejection = reason => seen.push(reason)
  process.on('unhandledRejection', onRejection)
  t.after(() => process.off('unhandledRejection', onRejection))
  return seen
}

const quietConsoleError = (t) => {
  const original = console.error
  console.error = () => {}
  t.after(() => { console.error = original })
}

test('a rejected async route handler becomes a 500 JSON response, not an unhandled rejection', async (t) => {
  quietConsoleError(t)
  const unhandled = watchUnhandled(t)
  const app = express()
  const router = express.Router()
  router.get('/down', async () => { throw new Error('connect ECONNREFUSED 127.0.0.1:9') })
  app.use('/api', router)
  app.use(errorHandler)
  const get = await listen(t, app)

  const { status, body } = await get('/api/down')
  assert.equal(status, 500)
  assert.deepEqual(body, { success: false, error: 'Internal server error' })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(unhandled.length, 0)
})

test('async middleware and app-level routes forward rejections too, keeping HttpError statuses', async (t) => {
  quietConsoleError(t)
  const app = express()
  app.use(async (req, res, next) => {
    if (req.path === '/blocked') throw Object.assign(new Error('Not allowed here'), { statusCode: 403 })
    next()
  })
  app.get('/reject-undefined', () => Promise.reject(undefined)) // eslint-disable-line prefer-promise-reject-errors
  app.use(errorHandler)
  const get = await listen(t, app)

  assert.deepEqual(await get('/blocked'), { status: 403, body: { success: false, error: 'Not allowed here' } })
  // A rejection without a reason must still be an error, not next() falling through to a 404
  assert.equal((await get('/reject-undefined')).status, 500)
})

test('handlers that succeed, and error-handling middleware, are unaffected', async (t) => {
  const app = express()
  app.get('/ok', async (req, res) => { res.json({ ok: true }) })
  app.get('/sync-throw', () => { throw Object.assign(new Error('bad input'), { statusCode: 400 }) })
  app.use((err, req, res, next) => next(err)) // a 4-argument handler is still treated as an error handler
  app.use(errorHandler)
  const get = await listen(t, app)

  assert.deepEqual(await get('/ok'), { status: 200, body: { ok: true } })
  assert.deepEqual(await get('/sync-throw'), { status: 400, body: { success: false, error: 'bad input' } })
})
