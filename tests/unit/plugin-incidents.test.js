// Plugin load failures open incidents (source plugin:<name>); a plugin that loads resolves its own.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const express = require('express')
const { loadPlugins } = require('../../server/plugin-loader')

const tmpDir = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix))

const writePlugin = (dir, name, source) => {
  const pluginDir = path.join(dir, name)
  fs.mkdirSync(pluginDir, { recursive: true })
  fs.writeFileSync(path.join(pluginDir, 'manifest.json'), JSON.stringify({ name }))
  fs.writeFileSync(path.join(pluginDir, 'index.js'), source)
}

const makeCore = (pluginsDir, incidents) => ({
  dataRoot: tmpDir('plugin-data-'),
  pluginDirs: [pluginsDir],
  pluginConfig: {},
  express,
  incidents
})

test('a failed plugin reports an incident and a loaded one resolves its incidents', async (t) => {
  t.mock.method(console, 'log', () => {})
  const pluginsDir = tmpDir('plugins-')
  writePlugin(pluginsDir, 'void-plugin-fine', 'module.exports = () => {}')
  writePlugin(pluginsDir, 'void-plugin-broken', `module.exports = () => { throw new Error('init exploded at 12:30') }`)
  const calls = []
  const incidents = {
    report: async (source, error) => { calls.push(['report', source, error.message]) },
    resolve: async (source) => { calls.push(['resolve', source]) }
  }
  await loadPlugins(express(), makeCore(pluginsDir, incidents))
  assert.deepEqual(calls.sort(), [
    ['report', 'plugin:void-plugin-broken', 'Failed to initialize: init exploded at 12:30'],
    ['resolve', 'plugin:void-plugin-fine']
  ])
})

test('an incident store failure does not stop plugins loading', async (t) => {
  const lines = []
  t.mock.method(console, 'log', (...args) => lines.push(args.join(' ')))
  const pluginsDir = tmpDir('plugins-')
  writePlugin(pluginsDir, 'void-plugin-fine', 'module.exports = () => {}')
  writePlugin(pluginsDir, 'void-plugin-broken', 'module.exports = {}')
  const incidents = {
    report: async () => { throw new Error('store offline') },
    resolve: () => { throw new Error('store offline') }
  }
  const loaded = await loadPlugins(express(), makeCore(pluginsDir, incidents))
  assert.deepEqual(loaded.map(p => p.name), ['void-plugin-fine'])
  await new Promise(resolve => setImmediate(resolve))
  assert.ok(lines.some(l => l.includes('store offline')))
})
