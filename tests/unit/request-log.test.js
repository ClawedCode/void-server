const test = require('node:test')
const assert = require('node:assert/strict')
const http = require('node:http')
const express = require('express')
const { createRequestLog, shouldLog, formatLine } = require('../../server/middleware/request-log')
const { errorHandler } = require('../../server/middleware/error-handler')
const { HttpError } = require('../../server/lib/http-error')

// An app with the request log (fake clock: every request takes 21 ms) and a few routes
const serve = async (t) => {
  const lines = []
  let clock = 0
  const app = express()
  app.use(createRequestLog({ log: line => lines.push(line), now: () => (clock += 21) }))
  app.use(express.json())
  app.all('/api/things', (req, res) => res.json({ success: true }))
  app.post('/api/things/:id', (req, res) => res.status(201).json({ success: true }))
  app.delete('/api/missing', () => { throw new HttpError(404, 'Thing not found') })
  app.put('/api/broken', () => { throw new Error('boom') })
  app.post('/wallet/api/wallet/settings', (req, res) => res.json({ success: true }))
  app.post('/api/client-errors', (req, res) => res.json({ success: true }))
  app.post('/api/mcp', (req, res) => res.json({ success: true }))
  app.post('/api/walkthroughs/sessions/:id/progress', (req, res) => res.json({ success: true }))
  app.post('/socket.io/', (req, res) => res.send('ok'))
  t.mock.method(console, 'error', () => {})
  app.use(errorHandler)
  const server = http.createServer(app)
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const call = async (method, route, body) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}${route}`, {
      method,
      headers: { 'content-type': 'application/json', authorization: 'Bearer secret-owner-key' },
      ...(body && { body: JSON.stringify(body) })
    })
    await res.text()
    // 'finish' fires after the response is flushed; give it a tick
    await new Promise(resolve => setImmediate(resolve))
    return res.status
  }
  return { call, lines }
}

test('a write logs method, path, status and duration in the house format', async (t) => {
  const { call, lines } = await serve(t)
  await call('POST', '/api/things/7', { name: 'x' })
  await call('PATCH', '/api/things')
  await call('DELETE', '/api/missing')
  await call('PUT', '/api/broken')
  await call('POST', '/wallet/api/wallet/settings')
  assert.deepEqual(lines, [
    '✅ POST /api/things/7 201 21ms',
    '✅ PATCH /api/things 200 21ms',
    '⚠️ DELETE /api/missing 404 21ms',
    '❌ PUT /api/broken 500 21ms',
    '✅ POST /wallet/api/wallet/settings 200 21ms'
  ])
})

test('reads, polls and bulk machine writes are not logged', async (t) => {
  const { call, lines } = await serve(t)
  await call('GET', '/api/things')
  await call('HEAD', '/api/things')
  await call('OPTIONS', '/api/things')
  await call('POST', '/api/client-errors', { message: 'x' })
  await call('POST', '/api/mcp', { jsonrpc: '2.0' })
  await call('POST', '/api/walkthroughs/sessions/s1/progress', { step: 1 })
  await call('POST', '/socket.io/')
  assert.deepEqual(lines, [])
})

test('the line never holds the query string, body or headers', async (t) => {
  const { call, lines } = await serve(t)
  await call('POST', '/api/things?token=sk-proj-abc123def456ghi789jkl', { password: 'hunter2hunter2' })
  assert.deepEqual(lines, ['✅ POST /api/things 200 21ms'])
})

test('a secret-shaped or very long path is scrubbed and cut', () => {
  const line = formatLine({ method: 'POST', path: '/api/x/sk-proj-abc123def456ghi789jkl', status: 200, ms: 3.4 })
  assert.equal(line, '✅ POST /api/x/[redacted:api-key] 200 3ms')
  const long = formatLine({ method: 'POST', path: `/api/${'a'.repeat(500)}`, status: 200, ms: 1 })
  assert.ok(long.length < 260)
  assert.match(long, /\.\.\. 200 1ms$/)
})

test('shouldLog: API and wallet writes only, minus the skip list', () => {
  assert.equal(shouldLog('POST', '/api/backup/run'), true)
  assert.equal(shouldLog('DELETE', '/wallet/api/wallet/w1'), true)
  assert.equal(shouldLog('GET', '/api/jobs'), false)
  assert.equal(shouldLog('POST', '/health'), false)
  assert.equal(shouldLog('POST', '/api/mcp/key/rotate'), true, 'only the MCP endpoint itself is skipped')
  assert.equal(shouldLog('POST', '/api/walkthroughs/sessions/s1/start'), true)
})
