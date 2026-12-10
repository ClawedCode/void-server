const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const express = require('express')
// Core context builder, so the plugin sees exactly the ctx void-server hands it
const { buildPluginContext } = require('../../../server/plugin-loader')
const mudPlugin = require('../server')

// Mounts the plugin on a fresh app; the owner guard is bypassed (covered by core tests)
const startPlugin = async (t, { capabilities, aiProvider }) => {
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
  await mudPlugin(app, ctx)
  app.use((err, req, res, next) => res.status(err.status || 500).json({ success: false, error: err.message }))
  const server = app.listen(0)
  t.after(() => server.close())
  const base = `http://127.0.0.1:${server.address().port}/api/mud`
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
