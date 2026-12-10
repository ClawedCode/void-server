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
  return (route, body) => fetch(`${base}${route}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body)
  }).then(async res => ({ status: res.status, body: await res.json() }))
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
