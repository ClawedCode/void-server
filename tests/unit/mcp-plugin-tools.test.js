// Plugins register extra MCP tools through the `tools` capability: namespaced, validated, removed on unload.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')
const express = require('express')
const { createToolRegistry } = require('../../server/services/mcp/tool-registry')
const { buildPluginContext, loadPlugins, unloadPlugin, CAPABILITIES } = require('../../server/plugin-loader')
const { tmpDir } = require('./helpers/tmp-dir')

const echo = { description: 'Echo the arguments back', handler: async (args) => args }

const makeCore = (overrides = {}) => ({
  dataRoot: tmpDir('mcp-plugin-data-'),
  pluginDirs: [],
  pluginConfig: {},
  express,
  browserService: {},
  ffmpegService: {},
  aiProvider: {},
  toolRegistry: createToolRegistry(),
  ...overrides
})

const quiet = (t) => {
  for (const method of ['log', 'warn', 'error']) t.mock.method(console, method, () => {})
}

const writePlugin = (dir, name, manifest, code) => {
  const pluginPath = path.join(dir, name)
  fs.mkdirSync(pluginPath, { recursive: true })
  fs.writeFileSync(path.join(pluginPath, 'manifest.json'), JSON.stringify({ name, ...manifest }))
  fs.writeFileSync(path.join(pluginPath, 'index.js'), code)
  return pluginPath
}

test('tools is a known capability', () => {
  assert.ok(CAPABILITIES.includes('tools'))
})

test('ctx.services.tools exists only with the tools capability', () => {
  const core = makeCore()
  const without = buildPluginContext({ manifest: {}, pluginName: 'void-plugin-demo', mountPath: '/demo', core })
  assert.equal(without.services.tools, undefined)
  const withTools = buildPluginContext({ manifest: { capabilities: ['tools'] }, pluginName: 'void-plugin-demo', mountPath: '/demo', core })
  assert.equal(typeof withTools.services.tools.register, 'function')
  assert.equal(typeof withTools.services.tools.expandInline, 'function')
  assert.equal(typeof withTools.services.tools.inlineTools, 'function')
})

test('registered tools are namespaced <plugin-short-name>.<tool> and listed', async () => {
  const registry = createToolRegistry()
  const tools = registry.forPlugin('void-plugin-weather')
  const registered = tools.register({ name: 'forecast', ...echo, inputSchema: { type: 'object', properties: { city: { type: 'string' } } } })
  assert.equal(registered, 'weather_forecast')
  tools.register({ name: 'alerts', ...echo, write: true })
  const listed = registry.list()
  assert.deepEqual(listed.map(t => t.name), ['weather_forecast', 'weather_alerts'])
  assert.deepEqual(listed[0].inputSchema, { type: 'object', properties: { city: { type: 'string' } } })
  assert.deepEqual(listed[1].inputSchema, { type: 'object', properties: {} })
  assert.equal(listed[0].write, false)
  assert.equal(listed[1].write, true)
  assert.equal(listed[0].plugin, 'void-plugin-weather')
  assert.deepEqual(await listed[0].handler({ city: 'x' }), { city: 'x' })
})

test('invalid registrations are refused', () => {
  const tools = createToolRegistry().forPlugin('void-plugin-weather')
  assert.throws(() => tools.register({ ...echo, name: 'has.dot' }), /name/)
  // The full "<short>_<name>" must still fit the 64 characters model APIs accept
  assert.throws(() => tools.register({ ...echo, name: 'x'.repeat(64) }), /longer than 64/)
  assert.throws(() => tools.register({ ...echo, name: '' }), /name/)
  assert.throws(() => tools.register({ ...echo, name: 'x'.repeat(65) }), /name/)
  assert.throws(() => tools.register({ name: 'ok', handler: echo.handler }), /description/)
  assert.throws(() => tools.register({ name: 'ok', description: 'd' }), /handler/)
  assert.throws(() => tools.register({ ...echo, name: 'ok', inputSchema: { type: 'string' } }), /inputSchema/)
  assert.throws(() => tools.register({ ...echo, name: 'ok', inputSchema: { type: 'object', big: 'x'.repeat(20000) } }), /inputSchema/)
  tools.register({ ...echo, name: 'ok' })
  assert.throws(() => tools.register({ ...echo, name: 'ok' }), /already registered/)
})

test('a plugin cannot claim the core memory namespace', () => {
  assert.throws(() => createToolRegistry().forPlugin('void-plugin-memory'), /reserved/)
})

test('unregistering a plugin removes only its tools', () => {
  const registry = createToolRegistry()
  registry.forPlugin('void-plugin-a').register({ name: 'one', ...echo })
  registry.forPlugin('void-plugin-b').register({ name: 'two', ...echo })
  registry.unregisterPlugin('void-plugin-a')
  assert.deepEqual(registry.list().map(t => t.name), ['b_two'])
})

test('loading registers plugin tools; unloadPlugin and a failed init remove them', async (t) => {
  quiet(t)
  const pluginsDir = tmpDir('mcp-plugins-')
  writePlugin(pluginsDir, 'void-plugin-good', { capabilities: ['tools'] }, `
    module.exports = (app, ctx) => {
      ctx.services.tools.register({ name: 'ping', description: 'Answer pong', handler: async () => 'pong' })
    }`)
  writePlugin(pluginsDir, 'void-plugin-broken', { capabilities: ['tools'] }, `
    module.exports = (app, ctx) => {
      ctx.services.tools.register({ name: 'half', description: 'Registered before failing', handler: async () => 1 })
      throw new Error('init failed')
    }`)
  writePlugin(pluginsDir, 'void-plugin-nocap', {}, `
    module.exports = (app, ctx) => { if (ctx.services.tools) throw new Error('tools without capability') }`)

  const core = makeCore({ pluginDirs: [pluginsDir] })
  const loaded = await loadPlugins(express(), core)
  assert.deepEqual(loaded.map(p => p.name).sort(), ['void-plugin-good', 'void-plugin-nocap'])
  assert.deepEqual(core.toolRegistry.list().map(t => t.name), ['good_ping'])
  assert.equal(await core.toolRegistry.list()[0].handler({}), 'pong')

  // Loading again starts from a clean registry instead of failing on duplicates
  await loadPlugins(express(), core)
  assert.deepEqual(core.toolRegistry.list().map(t => t.name), ['good_ping'])

  unloadPlugin('void-plugin-good', { toolRegistry: core.toolRegistry })
  assert.deepEqual(core.toolRegistry.list(), [])
})
