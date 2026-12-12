// /api/media/renders over a fake service: owner only, status codes, file streaming and errors.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')

// Audit lines go to a throwaway data dir
const keyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mr-routes-key-'))
process.env.VOID_DATA_DIR = path.join(keyDir, 'data')

const express = require('express')
const { errorHandler } = require('../../server/middleware/error-handler')
const { loadOrCreateKey, getKey } = require('../../server/services/owner-key-service')
const { ownerGate } = require('../../server/middleware/owner-gate')
const { createJsonBodyParser } = require('../../server/middleware/body-parser')
const { createMediaRenderRoutes } = require('../../server/routes/media-renders')
const { HttpError } = require('../../server/lib/http-error')
const { RenderCodeError } = require('../../server/lib/media-render/runner')
const { assertSafeId } = require('../../server/lib/safe-path')

loadOrCreateKey(keyDir)

const DONE = { id: 'r1', status: 'done', progress: 1, format: 'gif', file: 'r1.gif', contentType: 'image/gif' }

const fakeService = (dir) => {
  const started = []
  const gif = path.join(dir, 'r1.gif')
  fs.writeFileSync(gif, 'GIF89a-not-really')
  return {
    started,
    start: async (input) => {
      started.push(input)
      if (input.code === 'bad') throw new RenderCodeError("'x' : undeclared identifier", { line: 4, errors: [{ line: 4, message: "'x' : undeclared identifier" }] })
      if (input.code === 'busy') throw new HttpError(429, 'The render queue is full')
      if (input.code === 'crash') throw new Error('internal detail /secret/path')
      return { id: 'r2', status: 'queued' }
    },
    list: async () => [DONE],
    get: async (id) => (assertSafeId(id), id === 'r1' ? DONE : null),
    file: async (id) => (assertSafeId(id), id === 'r1' ? { path: gif, contentType: 'image/gif', name: 'r1.gif' } : null),
    remove: async (id) => (assertSafeId(id), id === 'r1')
  }
}

const startApp = async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mr-routes-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  t.mock.method(console, 'log', () => {})
  const service = fakeService(dir)
  const app = express()
  app.use(createJsonBodyParser(express, { getPlugins: () => [] }))
  app.use(ownerGate)
  app.use('/api/media/renders', createMediaRenderRoutes({ service }))
  app.use(errorHandler)
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve) }))
  const base = `http://127.0.0.1:${server.address().port}/api/media/renders`
  const call = async (method, route, body, { owner = true } = {}) => {
    const headers = { 'content-type': 'application/json', ...(owner ? { authorization: `Bearer ${getKey()}` } : {}) }
    const res = await fetch(`${base}${route}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
    const type = res.headers.get('content-type') || ''
    return { status: res.status, headers: res.headers, body: type.includes('json') ? await res.json() : await res.text() }
  }
  return { call, service }
}

test('every route needs the owner', async (t) => {
  const { call, service } = await startApp(t)
  for (const [method, route] of [['POST', ''], ['GET', ''], ['GET', '/r1'], ['GET', '/r1/file'], ['DELETE', '/r1']]) {
    assert.equal((await call(method, route, method === 'POST' ? { code: 'x' } : undefined, { owner: false })).status, 401, `${method} ${route}`)
  }
  assert.equal(service.started.length, 0)
})

test('POST starts a job and answers 202 with its id', async (t) => {
  const { call, service } = await startApp(t)
  const res = await call('POST', '', { kind: 'canvas', code: 'ok' })
  assert.equal(res.status, 202)
  assert.deepEqual(res.body, { success: true, id: 'r2', status: 'queued' })
  assert.deepEqual(service.started, [{ kind: 'canvas', code: 'ok' }])
})

test('POST accepts code up to the 200 KB limit (above the default body limit)', async (t) => {
  const { call } = await startApp(t)
  const res = await call('POST', '', { kind: 'canvas', code: 'ok', pad: 'x'.repeat(190 * 1024) })
  assert.equal(res.status, 202)
})

test('POST passes code errors through as 422 with the line, and other errors by status', async (t) => {
  const { call } = await startApp(t)
  const bad = await call('POST', '', { code: 'bad' })
  assert.equal(bad.status, 422)
  assert.equal(bad.body.success, false)
  assert.equal(bad.body.line, 4)
  assert.deepEqual(bad.body.errors, [{ line: 4, message: "'x' : undeclared identifier" }])
  assert.match(bad.body.error, /undeclared/)

  assert.equal((await call('POST', '', { code: 'busy' })).status, 429)
  const crash = await call('POST', '', { code: 'crash' })
  assert.equal(crash.status, 500)
  assert.doesNotMatch(crash.body.error, /secret/)
})

test('GET lists renders and reads one; unknown ids are 404 and unsafe ones 400', async (t) => {
  const { call } = await startApp(t)
  assert.deepEqual((await call('GET', '')).body, { success: true, renders: [DONE] })
  assert.deepEqual((await call('GET', '/r1')).body, { success: true, render: DONE })
  assert.equal((await call('GET', '/missing')).status, 404)
  assert.equal((await call('GET', '/a.b')).status, 400)
})

test('GET /:id/file streams the file with its content type', async (t) => {
  const { call } = await startApp(t)
  const res = await call('GET', '/r1/file')
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('content-type'), 'image/gif')
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff')
  assert.match(res.headers.get('content-disposition'), /inline; filename="r1\.gif"/)
  assert.equal(res.body, 'GIF89a-not-really')
  assert.equal((await call('GET', '/missing/file')).status, 404)
})

test('DELETE removes a render', async (t) => {
  const { call } = await startApp(t)
  assert.deepEqual((await call('DELETE', '/r1')).body, { success: true })
  assert.equal((await call('DELETE', '/missing')).status, 404)
  assert.equal((await call('DELETE', '/a.b')).status, 400)
})
