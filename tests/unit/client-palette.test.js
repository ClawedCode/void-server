// client/src/lib/palette.js: what the command palette lists for a query (recents first when the
// query is empty) and what choosing an entry does (navigate, or dispatch a plugin action event).
const test = require('node:test')
const assert = require('node:assert/strict')

const load = () => import('../../client/src/lib/palette.js')

const ENTRIES = [
  { id: 'chat', kind: 'page', label: 'Chat', path: '/chat', keywords: [] },
  { id: 'logs', kind: 'page', label: 'Logs', path: '/logs', keywords: [] },
  { id: 'wallet', kind: 'page', label: 'Wallet', path: '/wallet', keywords: ['solana'] },
  { id: 'action:void-plugin-x:ping', kind: 'action', label: 'Ping', keywords: [], plugin: 'void-plugin-x', actionId: 'ping', event: 'x:ping', parent: 'X' },
  { id: 'action:void-plugin-x:new', kind: 'action', label: 'New thing', keywords: [], plugin: 'void-plugin-x', actionId: 'new', path: '/x/new', parent: 'X' }
]

test('an empty query lists recents, then pages, then actions, each once', async () => {
  const { paletteResults } = await load()
  const rows = paletteResults({ query: '', entries: ENTRIES, recentIds: ['wallet', 'gone', 'action:void-plugin-x:ping'] })
  assert.deepEqual(rows.map(r => [r.group, r.entry.id]), [
    ['Recent', 'wallet'],
    ['Recent', 'action:void-plugin-x:ping'],
    ['Pages', 'chat'],
    ['Pages', 'logs'],
    ['Actions', 'action:void-plugin-x:new']
  ])
})

test('a query lists ranked matches without groups, capped', async () => {
  const { paletteResults } = await load()
  assert.deepEqual(paletteResults({ query: 'sol', entries: ENTRIES, recentIds: [] }).map(r => [r.group, r.entry.id]), [[null, 'wallet']])
  const many = Array.from({ length: 80 }, (_, i) => ({ id: `p${i}`, kind: 'page', label: `Page ${i}`, path: `/p${i}`, keywords: [] }))
  assert.equal(paletteResults({ query: 'page', entries: many, recentIds: [], limit: 25 }).length, 25)
})

test('choosing a page navigates; an event action dispatches void:plugin-action; both can happen', async () => {
  const { runEntry, PLUGIN_ACTION_EVENT } = await load()
  const calls = []
  const deps = { navigate: (to) => calls.push(['navigate', to]), dispatch: (name, detail) => calls.push(['dispatch', name, detail]) }
  runEntry(ENTRIES[0], deps)
  runEntry(ENTRIES[3], deps)
  runEntry({ ...ENTRIES[4], event: 'x:opened' }, deps)
  assert.equal(PLUGIN_ACTION_EVENT, 'void:plugin-action')
  assert.deepEqual(calls, [
    ['navigate', '/chat'],
    ['dispatch', 'void:plugin-action', { plugin: 'void-plugin-x', action: 'ping', event: 'x:ping' }],
    ['navigate', '/x/new'],
    ['dispatch', 'void:plugin-action', { plugin: 'void-plugin-x', action: 'new', event: 'x:opened' }]
  ])
})

test('the shortcut is Cmd+K or Ctrl+K, not with Shift or Alt', async () => {
  const { isPaletteShortcut } = await load()
  assert.equal(isPaletteShortcut({ key: 'k', metaKey: true }), true)
  assert.equal(isPaletteShortcut({ key: 'K', ctrlKey: true }), true)
  assert.equal(isPaletteShortcut({ key: 'k' }), false)
  assert.equal(isPaletteShortcut({ key: 'k', ctrlKey: true, shiftKey: true }), false)
  assert.equal(isPaletteShortcut({ key: 'k', metaKey: true, altKey: true }), false)
  assert.equal(isPaletteShortcut({ key: 'j', metaKey: true }), false)
})

test('the shortcut hint names the platform key', async () => {
  const { paletteShortcutLabel } = await load()
  assert.equal(paletteShortcutLabel('MacIntel'), '⌘K')
  assert.equal(paletteShortcutLabel('macOS'), '⌘K')
  assert.equal(paletteShortcutLabel('iPhone'), '⌘K')
  assert.equal(paletteShortcutLabel('Win32'), 'Ctrl+K')
  assert.equal(paletteShortcutLabel('Linux x86_64'), 'Ctrl+K')
  assert.equal(paletteShortcutLabel(''), 'Ctrl+K', 'unknown platform')
})
