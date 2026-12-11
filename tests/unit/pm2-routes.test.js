const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { EventEmitter } = require('events')
const express = require('express')
const { loadOrCreateKey, getKey } = require('../../server/services/owner-key-service')
const { createPm2Routes } = require('../../server/routes/pm2')

loadOrCreateKey(fs.mkdtempSync(path.join(os.tmpdir(), 'pm2-routes-')))

// Fake child_process: records every call, never runs pm2.
const fakeRunner = () => {
  const calls = []
  return {
    calls,
    execFile: (file, args, opts, cb) => {
      calls.push({ kind: 'execFile', file, args, opts })
      cb(null, args.includes('jlist') ? '[{"name":"void-server","pm_id":0,"pm2_env":{"status":"online"}}]' : 'line one\n', '')
    },
    spawn: (file, args, opts) => {
      calls.push({ kind: 'spawn', file, args, opts })
      const child = new EventEmitter()
      child.stdout = new EventEmitter()
      child.stderr = new EventEmitter()
      child.killed = false
      child.kill = () => { child.killed = true }
      return child
    }
  }
}

const startApp = async (t, runner) => {
  const app = express()
  app.use('/api/pm2', createPm2Routes(runner))
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve) }))
  const { port } = server.address()
  return async (route, { owner = true } = {}) => {
    const controller = new AbortController()
    const res = await fetch(`http://127.0.0.1:${port}/api/pm2${route}`, {
      headers: owner ? { authorization: `Bearer ${getKey()}` } : {},
      signal: controller.signal
    })
    // SSE never ends on its own: read the first chunk, then hang up.
    const reader = res.body.getReader()
    const { value } = await reader.read()
    controller.abort()
    return { status: res.status, text: new TextDecoder().decode(value) }
  }
}

test('GET /processes without the owner key -> 401 and runs nothing', async (t) => {
  const runner = fakeRunner()
  const get = await startApp(t, runner)
  const res = await get('/processes', { owner: false })
  assert.equal(res.status, 401)
  assert.equal(runner.calls.length, 0)
})

test('GET /logs without the owner key -> 401 and runs nothing', async (t) => {
  const runner = fakeRunner()
  const get = await startApp(t, runner)
  const res = await get('/logs?process=void-server', { owner: false })
  assert.equal(res.status, 401)
  assert.equal(runner.calls.length, 0)
})

test('GET /logs rejects shell metacharacters and option-like names', async (t) => {
  const runner = fakeRunner()
  const get = await startApp(t, runner)
  for (const name of ['x;touch /tmp/pwn', 'x$(id)', 'a`id`', '--help', '-s', 'a b', '../x', '']) {
    const res = await get(`/logs?process=${encodeURIComponent(name)}`)
    assert.equal(res.status, 400, JSON.stringify(name))
  }
  assert.equal(runner.calls.length, 0)
})

test('GET /logs runs pm2 with an argument array and no shell', async (t) => {
  const runner = fakeRunner()
  const get = await startApp(t, runner)
  const res = await get('/logs?process=void-server&lines=50')
  assert.equal(res.status, 200)
  assert.match(res.text, /connected/)
  const [initial] = runner.calls
  assert.equal(initial.kind, 'execFile')
  assert.equal(initial.file, process.execPath)
  assert.deepEqual(initial.args.slice(1), ['logs', 'void-server', '--lines', '50', '--nostream', '--raw'])
  for (const call of runner.calls) assert.notEqual(call.opts?.shell, true)
})

test('GET /logs clamps lines to a sane range', async (t) => {
  const runner = fakeRunner()
  const get = await startApp(t, runner)
  await get('/logs?process=all&lines=99999999')
  assert.deepEqual(runner.calls[0].args.slice(1), ['logs', '--lines', '1000', '--nostream', '--raw'])
})

test('GET /processes runs pm2 jlist without a shell and maps the result', async (t) => {
  const runner = fakeRunner()
  const get = await startApp(t, runner)
  const res = await get('/processes')
  assert.equal(res.status, 200)
  assert.deepEqual(runner.calls[0].args.slice(1), ['jlist'])
  assert.notEqual(runner.calls[0].opts?.shell, true)
  assert.equal(JSON.parse(res.text).processes[0].name, 'void-server')
})

test('stored log lines streamed from pm2 are scrubbed', () => {
  const { logEvent } = require('../../server/routes/pm2')
  const event = logEvent(`owner key ${getKey()} and ${['ghp', 'Rt5'.repeat(12)].join('_')}`, 'out')
  const data = JSON.parse(event.replace(/^data: /, ''))
  assert.equal(data.message, 'owner key [redacted:secret] and [redacted:github-token]')
  assert.equal(data.stream, 'out')
})
