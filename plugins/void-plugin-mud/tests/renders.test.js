const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')
const express = require('express')
const lib = require('../../../server/lib/safe-path')
// Core HttpError: what ctx.services.render really throws (not the plugin's own class)
const { HttpError } = require('../../../server/lib/http-error')
const { createHtmlGenerator } = require('../server/services/html-generator')
const { createRendersRouter } = require('../server/routes/renders')
const { createFixture } = require('./support/render-fixture')

const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const CSP = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'"

// render.htmlToPng is swapped per test through `renderer.impl`
const startApp = async (t, fx) => {
  const renderer = { impl: async () => PNG_BYTES, calls: 0 }
  const render = { htmlToPng: (...args) => { renderer.calls++; return renderer.impl(...args) } }
  const generator = createHtmlGenerator({
    repo: fx.repo, content: fx.content, players: fx.players, dirs: fx.dirs, render, log: { info () {}, warn () {}, error () {} }
  })
  const limited = []
  const aiLimit = (req, res, next) => { limited.push(`${req.method} ${req.path}`); next() }
  const asyncRoute = (fn) => (req, res, next) => Promise.resolve().then(() => fn(req, res, next)).catch(next)

  const router = express.Router()
  router.use('/games', createRendersRouter({ express, generator, asyncRoute, aiLimit, assertSafeId: lib.assertSafeId }))
  const app = express()
  app.use('/api/mud', router)
  app.use((err, req, res, next) => res.status(err.status || 500).json({ success: false, error: err.message }))
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  t.after(() => new Promise(resolve => server.close(resolve)))

  const origin = `http://127.0.0.1:${server.address().port}/api/mud/games`
  const call = async (method, route, gameId = fx.gameId) => {
    const res = await fetch(`${origin}/${gameId}/renders${route}`, { method })
    const type = res.headers.get('content-type') || ''
    const body = type.includes('json') ? await res.json() : type.includes('html') ? await res.text() : Buffer.from(await res.arrayBuffer())
    return { status: res.status, headers: res.headers, body }
  }
  return { call, renderer, limited, rendersDir: path.join(fx.repo.gameDir(fx.gameId), 'renders') }
}

test('render failure keeps html and reports 503', async (t) => {
  const fx = await createFixture(t)
  await fx.saveTurn(1)
  const { call, renderer, rendersDir } = await startApp(t, fx)
  renderer.impl = async () => { throw new HttpError(503, 'Renderer unavailable: chromium missing') }

  const rendered = await call('POST', '/turn-1')
  assert.equal(rendered.status, 200, JSON.stringify(rendered.body))
  assert.deepEqual(rendered.body, { turn: 1, html: 'turn-1.html', png: null, renderError: 'Renderer unavailable: chromium missing' })
  assert.ok(fs.existsSync(path.join(rendersDir, 'turn-1.html')))

  const png = await call('GET', '/turn-1.png')
  assert.equal(png.status, 503)
  assert.deepEqual(png.body, { success: false, error: 'Renderer unavailable: chromium missing' })

  const html = await call('GET', '/turn-1.html')
  assert.equal(html.status, 200)
  assert.ok(html.body.startsWith('<!DOCTYPE html>'))
})

test('html route serves the saved card with the card CSP', async (t) => {
  const fx = await createFixture(t)
  await fx.saveTurn(1, { narration: 'Danger <script>alert(1)</script>' })
  const { call } = await startApp(t, fx)
  await call('POST', '/turn-1')

  const res = await call('GET', '/turn-1.html')
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('content-security-policy'), CSP)
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff')
  assert.match(res.headers.get('content-type'), /^text\/html/)
  assert.ok(!res.body.includes('<script>alert(1)'))
})

test('png route serves the saved png, rendering on demand when only html exists', async (t) => {
  const fx = await createFixture(t)
  await fx.saveTurn(1)
  const { call, renderer, rendersDir, limited } = await startApp(t, fx)
  renderer.impl = async () => { throw new HttpError(503, 'Renderer unavailable: busy') }
  await call('POST', '/turn-1')
  assert.equal(renderer.calls, 1)

  renderer.impl = async () => PNG_BYTES
  const first = await call('GET', '/turn-1.png')
  assert.equal(first.status, 200)
  assert.equal(first.headers.get('content-type'), 'image/png')
  assert.deepEqual(first.body, PNG_BYTES)
  assert.equal(renderer.calls, 2)
  assert.ok(fs.existsSync(path.join(rendersDir, 'turn-1.png')))

  const second = await call('GET', '/turn-1.png')
  assert.equal(second.status, 200)
  assert.equal(renderer.calls, 2, 'saved png is served without rendering')
  assert.deepEqual(limited, ['POST /mud_terminal_x/renders/turn-1', 'GET /mud_terminal_x/renders/turn-1.png']
    .map(route => route.replace('mud_terminal_x', fx.gameId)), 'only rendering requests are rate limited')
})

test('render routes answer JSON errors for missing renders, turns and games', async (t) => {
  const fx = await createFixture(t)
  await fx.saveTurn(1)
  const { call } = await startApp(t, fx)

  const notRendered = await call('GET', '/turn-1.html')
  assert.equal(notRendered.status, 404)
  assert.equal(notRendered.body.success, false)

  const noTurn = await call('POST', '/turn-2')
  assert.equal(noTurn.status, 404)
  assert.match(noTurn.body.error, /Turn 2/)

  const zero = await call('GET', '/turn-0.png')
  assert.equal(zero.status, 400)

  const otherGame = await call('POST', '/turn-1', 'mud_missing_1')
  assert.equal(otherGame.status, 404)
  assert.match(otherGame.body.error, /Game not found/)

  const unsafe = await call('GET', '/turn-1.html', 'bad.id')
  assert.equal(unsafe.status, 400)
})

test('a rendered turn removed from the game is no longer served', async (t) => {
  const fx = await createFixture(t)
  await fx.saveTurn(1)
  await fx.saveTurn(2)
  const { call, rendersDir } = await startApp(t, fx)
  const all = await call('POST', '/generate-all')
  assert.equal(all.status, 200)
  assert.deepEqual(all.body, { count: 2, turns: [{ turn: 1, png: true }, { turn: 2, png: true }] })

  await fx.repo.truncate(fx.gameId, { fromTurn: 2 })
  assert.equal((await call('GET', '/turn-2.html')).status, 404)
  assert.equal((await call('GET', '/turn-2.png')).status, 404)
  assert.ok(!fs.existsSync(path.join(rendersDir, 'turn-2.html')), 'truncate removes the turn card files')
  assert.ok(fs.existsSync(path.join(rendersDir, 'turn-1.html')))
})

test('generate-all and per-turn renders are rate limited', async (t) => {
  const fx = await createFixture(t)
  await fx.saveTurn(1)
  const { call, limited } = await startApp(t, fx)
  await call('POST', '/turn-1')
  await call('POST', '/generate-all')
  assert.deepEqual(limited.map(entry => entry.split('/').at(-1)), ['turn-1', 'generate-all'])
})
