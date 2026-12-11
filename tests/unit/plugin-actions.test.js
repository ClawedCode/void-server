// Plugin manifest "actions": commands a plugin adds to the command palette. The loader keeps only
// well-formed entries ({ id, label, keywords?, path? and/or event? }) and serves them with the
// loaded plugin, next to its nav items.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const express = require('express')
const { loadPlugins, normalizeActions } = require('../../server/plugin-loader')

test('well-formed actions pass through with defaults filled in', () => {
  const { actions, rejected } = normalizeActions([
    { id: 'new-game', label: 'New game', keywords: ['start', 'play'], path: '/games/new' },
    { id: 'roll', label: 'Roll dice', event: 'dice:roll' },
    { id: 'open', label: 'Open lobby', path: '', event: 'lobby:focus' }
  ])
  assert.deepEqual(actions, [
    { id: 'new-game', label: 'New game', keywords: ['start', 'play'], path: '/games/new' },
    { id: 'roll', label: 'Roll dice', keywords: [], event: 'dice:roll' },
    { id: 'open', label: 'Open lobby', keywords: [], path: '', event: 'lobby:focus' }
  ])
  assert.deepEqual(rejected, [])
})

test('malformed actions are dropped with a reason', () => {
  const { actions, rejected } = normalizeActions([
    { id: 'ok', label: 'Fine', path: '/x' },
    { id: 'ok', label: 'Duplicate', path: '/y' },
    { id: 'Bad Id!', label: 'x', path: '/x' },
    { id: 'nolabel', path: '/x' },
    { id: 'nowhere', label: 'Goes nowhere' },
    { id: 'abs', label: 'Absolute', path: 'https://example.com' },
    { id: 'up', label: 'Climbs', path: '/../../settings' },
    { id: 'evt', label: 'Bad event', event: 'has spaces' },
    { id: 'kw', label: 'Bad keywords', path: '/k', keywords: 'nope' },
    'not an object'
  ])
  assert.deepEqual(actions.map(a => a.id), ['ok'])
  assert.equal(rejected.length, 9)
  assert.ok(rejected.every(r => typeof r === 'string' && r.length > 0))
})

test('long labels, keyword lists and action lists are capped', () => {
  const many = Array.from({ length: 30 }, (_, i) => ({ id: `a${i}`, label: `Action ${i}`, path: `/${i}` }))
  assert.equal(normalizeActions(many).actions.length, 20)
  const [one] = normalizeActions([{ id: 'k', label: 'K', path: '/k', keywords: Array.from({ length: 15 }, (_, i) => `w${i}`) }]).actions
  assert.equal(one.keywords.length, 10)
  assert.equal(normalizeActions([{ id: 'l', label: 'x'.repeat(200), path: '/' }]).actions.length, 0)
})

test('a missing or non-array actions field means no actions', () => {
  assert.deepEqual(normalizeActions(undefined), { actions: [], rejected: [] })
  assert.deepEqual(normalizeActions({ id: 'x' }).actions, [])
})

test('loaded plugins carry their actions', async (t) => {
  for (const method of ['log', 'warn', 'error']) t.mock.method(console, method, () => {})
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-actions-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const pluginDir = path.join(root, 'plugins', 'void-plugin-act')
  fs.mkdirSync(pluginDir, { recursive: true })
  fs.writeFileSync(path.join(pluginDir, 'manifest.json'), JSON.stringify({
    name: 'void-plugin-act',
    actions: [{ id: 'go', label: 'Go somewhere', path: '/somewhere' }, { id: 'bad' }]
  }))
  fs.writeFileSync(path.join(pluginDir, 'index.js'), 'module.exports = () => {}')
  const loaded = await loadPlugins(express(), {
    dataRoot: path.join(root, 'data'),
    pluginDirs: [path.join(root, 'plugins')],
    pluginConfig: {},
    express,
    incidents: { report: async () => {}, resolve: async () => {} }
  })
  const plugin = loaded.find(p => p.name === 'void-plugin-act')
  assert.deepEqual(plugin.actions, [{ id: 'go', label: 'Go somewhere', keywords: [], path: '/somewhere' }])
})
