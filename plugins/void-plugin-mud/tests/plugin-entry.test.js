const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const express = require('express')
const { listen } = require('../../../tests/unit/helpers/http-server')
// Core context builder and body parser, so the plugin sees exactly what void-server hands it
const { buildPluginContext, createJsonBodyParser, normalizeBodyLimit } = require('../../../server/plugin-loader')
const mudPlugin = require('../server')
const manifest = require('../manifest.json')

// Mounts the plugin on a fresh app; the owner guard is bypassed (covered by core tests).
// coreParser: put void-server's app-wide JSON parser (with the manifest bodyLimit) in front.
const startPlugin = async (t, { capabilities, aiProvider, coreParser = false }) => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mud-entry-'))
  t.after(() => fs.rmSync(dataRoot, { recursive: true, force: true }))
  t.mock.method(console, 'log', () => {})
  const ctx = buildPluginContext({
    manifest: { capabilities },
    pluginName: 'void-plugin-mud',
    mountPath: '/mud',
    core: { dataRoot, express, aiProvider }
  })
  ctx.guards = { requireOwner: (req, res, next) => next() }
  const app = express()
  if (coreParser) {
    const loaded = [{ name: 'void-plugin-mud', mountPath: '/mud', bodyLimit: normalizeBodyLimit(manifest.bodyLimit) }]
    app.use(createJsonBodyParser(express, { getPlugins: () => loaded }))
  }
  await mudPlugin(app, ctx)
  app.use((err, req, res, next) => res.status(err.status || 500).json({ success: false, error: err.message }))
  const { url } = await listen(app, t)
  const base = `${url}/api/mud`
  const post = (route, body) => fetch(`${base}${route}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body)
  }).then(async res => ({ status: res.status, body: await res.json() }))
  post.dataDir = ctx.dataDir
  post.base = base
  return post
}

test('library generation runs the mudContentGenerate stage on the light tier', async (t) => {
  const calls = []
  const aiProvider = {
    generate: async (prompt, opts) => {
      calls.push({ prompt, opts })
      return { success: true, content: '[{"id":"glow_moss","name":"Glow Moss","type":"consumable","description":"Faintly luminous moss."}]' }
    }
  }
  const post = await startPlugin(t, { capabilities: ['ai', 'broadcast'], aiProvider })
  const res = await post('/library/items/generate', { count: 1 })
  assert.equal(res.status, 200, JSON.stringify(res.body))
  assert.equal(calls.length, 1)
  assert.equal(calls[0].opts.modelType, 'light')
  assert.equal(calls[0].opts.systemPrompt, undefined)
  assert.match(calls[0].prompt, /^Generate 1 new item/)
})

test('library generation answers 503 when the ai capability is missing or the provider fails', async (t) => {
  const withoutAi = await startPlugin(t, { capabilities: [] })
  const missing = await withoutAi('/library/clues/generate', { count: 1 })
  assert.equal(missing.status, 503)
  assert.match(missing.body.error, /^AI provider unavailable/)

  const failing = await startPlugin(t, {
    capabilities: ['ai'],
    aiProvider: { generate: async () => ({ success: false, error: 'no provider enabled' }) }
  })
  const down = await failing('/library/clues/generate', { count: 1 })
  assert.equal(down.status, 503)
  assert.equal(down.body.error, 'AI provider unavailable: no provider enabled')
})

test('games are mounted; a missing AI provider answers 503 and writes no turn', async (t) => {
  const post = await startPlugin(t, { capabilities: ['broadcast'] })
  const created = await post('/games', {
    theme: 'terminal', hostPlayerId: 'narrator', playerPlayerId: 'adventurer', mapId: 'map_test_dungeon_template'
  })
  assert.equal(created.status, 200, JSON.stringify(created.body))
  const { gameId } = created.body

  const res = await post(`/games/${gameId}/next-turn`)
  assert.equal(res.status, 503)
  assert.match(res.body.error, /^AI provider unavailable/)
  assert.deepEqual(fs.readdirSync(path.join(post.dataDir, 'games', gameId, 'turns')), [])
  assert.deepEqual(fs.readdirSync(path.join(post.dataDir, 'games', gameId, 'messages')), ['000001_invitation.md'])
})

test('saved turns are rendered to cards; without the render capability the PNG answers 503', async (t) => {
  const post = await startPlugin(t, { capabilities: ['broadcast'] })
  t.mock.method(console, 'warn', () => {})
  const created = await post('/games', {
    theme: 'terminal', hostPlayerId: 'narrator', playerPlayerId: 'adventurer', mapId: 'map_test_dungeon_template'
  })
  const { gameId } = created.body
  const saved = await fetch(`${post.base}/games/${gameId}/turn/1`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'Count me in.', narration: 'You stand at the <b>gate</b>.', areaId: 'R1' })
  })
  assert.equal(saved.status, 200, await saved.text())

  const html = await fetch(`${post.base}/games/${gameId}/renders/turn-1.html`)
  assert.equal(html.status, 200)
  assert.match(html.headers.get('content-security-policy'), /^default-src 'none'/)
  assert.ok((await html.text()).includes('You stand at the &lt;b&gt;gate&lt;/b&gt;.'))

  const png = await fetch(`${post.base}/games/${gameId}/renders/turn-1.png`)
  assert.equal(png.status, 503)
  assert.match((await png.json()).error, /^Renderer unavailable/)
})

test('startup logs name the data directory relatively (logs reach unauthenticated sockets)', async (t) => {
  const lines = []
  const post = await startPlugin(t, { capabilities: [] })
  t.mock.method(console, 'log', (...args) => lines.push(args.join(' ')))
  const dataRoot = path.dirname(post.dataDir)
  fs.rmSync(post.dataDir, { recursive: true, force: true })
  const ctx = buildPluginContext({ manifest: {}, pluginName: 'void-plugin-mud', mountPath: '/mud', core: { dataRoot, express } })
  await mudPlugin(express(), ctx)

  assert.ok(lines.some(l => l.includes('Seeded') && l.includes('data/void-plugin-mud')), lines.join('\n'))
  assert.equal(lines.some(l => l.includes(dataRoot)), false)
})

test('behind the core JSON parser, a 1.5 MB avatar upload reaches the players route', async (t) => {
  const post = await startPlugin(t, { capabilities: [], coreParser: true })
  const created = await post('/players', { name: 'Big Avatar' })
  assert.equal(created.status, 200, JSON.stringify(created.body))

  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(1536 * 1024)])
  const res = await fetch(`${post.base}/players/${created.body.id}/avatar`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ dataBase64: png.toString('base64'), mimeType: 'image/png' })
  })
  const body = await res.json()
  assert.equal(res.status, 200, JSON.stringify(body))
  assert.match(body.avatar, /\.png$/)
})
