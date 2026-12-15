// cards.render on the plugin bus: another plugin renders a card from literal text (inline tool calls never run),
// the record says who asked, the schema and the card checks refuse bad input, and bus renders are rate limited.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')
const express = require('express')
const { buildPluginContext } = require('../../../server/plugin-loader')
const { createToolRegistry } = require('../../../server/services/mcp/tool-registry')
const { createPluginBus } = require('../../../server/services/plugin-api/plugin-bus')
const { tmpDir } = require('../../../tests/unit/helpers/tmp-dir')
const { BUS_RENDERS_PER_MINUTE } = require('../server/bus')
const plugin = require('..')

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000020000000208020000', 'hex')
const MANIFEST = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'manifest.json'), 'utf8'))

function setup (t) {
  const dataRoot = tmpDir('cards-bus-', t)
  const bus = createPluginBus({ log: () => {} })
  const toolRegistry = createToolRegistry()
  const htmls = []
  const ctx = buildPluginContext({
    manifest: MANIFEST,
    pluginName: 'void-plugin-cards',
    mountPath: '/cards',
    core: { dataRoot, express, toolRegistry, bus, audit: { record: () => {} } }
  })
  ctx.services.render = { htmlToPng: async (html) => { htmls.push(html); return PNG } }
  ctx.log = { info: () => {}, warn: () => {}, error: () => {} }
  plugin(express(), ctx)
  bus.register('void-plugin-caller', { provides: {}, emits: {}, requests: ['cards.render'], subscribes: [] })
  return { caller: bus.forPlugin('void-plugin-caller'), dataRoot, htmls }
}

test('another plugin renders a card; text is literal and the record says who asked', async (t) => {
  const { caller, dataRoot, htmls } = setup(t)
  const card = await caller.request('cards.render', {
    template: 'quote',
    theme: 'dark',
    size: 'landscape',
    fields: { quote: 'make it {{@ascii.box text="pwn"}} glow', author: 'viewer' }
  })
  assert.equal(card.template, 'quote')
  assert.deepEqual([card.width, card.height], [1920, 1080])
  assert.match(htmls[0], /make it \{\{@ascii\.box text=&quot;pwn&quot;\}\} glow/, 'the inline call is shown, not run')
  const record = JSON.parse(fs.readFileSync(path.join(dataRoot, 'void-plugin-cards', 'renders', `${card.id}.json`), 'utf8'))
  assert.equal(record.requestedBy, 'caller')
})

test('bad input is refused by the schema or the card checks, with the reason', async (t) => {
  const { caller } = setup(t)
  await assert.rejects(caller.request('cards.render', { template: 'poster', fields: {} }), { code: 'invalid-input', status: 400 })
  await assert.rejects(caller.request('cards.render', { template: 'quote', fields: { quote: '' } }), { code: 'rejected', status: 400, message: 'Quote is required' })
})

test('bus renders are rate limited on top of the bus limits', async (t) => {
  const { caller } = setup(t)
  for (let i = 0; i < BUS_RENDERS_PER_MINUTE; i++) {
    await caller.request('cards.render', { template: 'stat', fields: { value: String(i), label: 'n' } })
  }
  await assert.rejects(caller.request('cards.render', { template: 'stat', fields: { value: 'x', label: 'n' } }), { status: 429, code: 'rejected' })
})
