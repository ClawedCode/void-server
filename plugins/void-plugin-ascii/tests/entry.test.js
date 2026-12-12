// The plugin entry registers the text tools through the tools capability: listed for MCP as ascii_*, and
// callable inline as {{@ascii.<tool> ...}} because they are registered as pure text tools.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')
const express = require('express')
const { createToolRegistry } = require('../../../server/services/mcp/tool-registry')
const { buildPluginContext } = require('../../../server/plugin-loader')
const { tmpDir } = require('../../../tests/unit/helpers/tmp-dir')
const plugin = require('..')

const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'manifest.json'), 'utf8'))

const load = async () => {
  const toolRegistry = createToolRegistry()
  const ctx = buildPluginContext({ manifest, pluginName: 'void-plugin-ascii', mountPath: '/ascii', core: { dataRoot: tmpDir('ascii-entry-'), express, toolRegistry } })
  ctx.log = { info: () => {}, warn: () => {}, error: () => {} }
  await plugin(express(), ctx)
  return toolRegistry
}

test('the manifest asks for the tools capability and names the server entry', () => {
  assert.deepEqual(manifest.capabilities, ['tools'])
  assert.equal(manifest.server.entry, 'server/index.js')
})

test('the entry registers the four text tools as pure MCP tools', async () => {
  const registry = await load()
  assert.deepEqual(registry.list().map(t => [t.name, t.pure, t.write]), [
    ['ascii_banner', true, false],
    ['ascii_box', true, false],
    ['ascii_decorate', true, false],
    ['ascii_chart', true, false]
  ])
  assert.deepEqual(registry.inlineTools().map(t => t.name), ['ascii.banner', 'ascii.box', 'ascii.decorate', 'ascii.chart'])
})

test('inline calls expand through the registry; bad arguments leave the tool error inline', async () => {
  const registry = await load()
  const { text, calls, errors } = await registry.expandInline('Hi:\n{{@ascii.box style=double text="hello"}}\n{{@ascii.chart type=sparkline values=[1, 8]}} {{@ascii.box style=fancy text="x"}}')
  assert.equal(text, 'Hi:\n╔═══════╗\n║ hello ║\n╚═══════╝\n▁█ [@ascii.box: style must be one of single, double, rounded, heavy, ascii]')
  assert.equal(calls, 3)
  assert.equal(errors.length, 1)
})
