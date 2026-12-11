// client/src/shortcuts/registry.js: keyboard shortcut registry (key parsing, sequences such as
// `g m`, suppression while typing or inside a dialog, scopes for the help overlay) and the
// `g <letter>` navigation targets derived from the nav manifest.
const test = require('node:test')
const assert = require('node:assert/strict')

const load = () => import('../../client/src/shortcuts/registry.js')

// A keydown event as the registry reads it
const key = (k, extra = {}) => {
  const event = {
    key: k,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    repeat: false,
    isComposing: false,
    defaultPrevented: false,
    target: { tagName: 'BODY', closest: () => null },
    ...extra
  }
  event.preventDefault = () => { event.defaultPrevented = true }
  return event
}
const inField = (tagName, extra = {}) => ({ target: { tagName, closest: () => null, ...extra } })

const setup = async (options) => {
  const { createShortcutRegistry } = await load()
  let clock = 0
  const registry = createShortcutRegistry({ now: () => clock, ...options })
  const calls = []
  const add = (keys, extra = {}) =>
    registry.register({ keys, description: keys, handler: () => calls.push(keys), ...extra })
  return { registry, calls, add, advance: ms => { clock += ms } }
}

test('parseShortcut: single keys, modifiers, named keys and sequences', async () => {
  const { parseShortcut } = await load()
  const plain = { mod: false, alt: false, shift: false }
  assert.deepEqual(parseShortcut('?'), [{ key: '?', ...plain }])
  assert.deepEqual(parseShortcut('g m'), [{ key: 'g', ...plain }, { key: 'm', ...plain }])
  assert.deepEqual(parseShortcut('mod+k'), [{ key: 'k', ...plain, mod: true }])
  assert.deepEqual(parseShortcut('Shift+A'), [{ key: 'a', ...plain, shift: true }])
  assert.deepEqual(parseShortcut('Escape'), [{ key: 'escape', ...plain }])
  assert.deepEqual(parseShortcut('/'), [{ key: '/', ...plain }])
  assert.throws(() => parseShortcut(''), /empty/i)
})

test('formatShortcut labels keys for the help overlay, per platform', async () => {
  const { formatShortcut } = await load()
  assert.deepEqual(formatShortcut('mod+k', { mac: true }), ['⌘ K'])
  assert.deepEqual(formatShortcut('mod+k', { mac: false }), ['Ctrl K'])
  assert.deepEqual(formatShortcut('g m'), ['G', 'M'])
  assert.deepEqual(formatShortcut('Escape'), ['Esc'])
  assert.deepEqual(formatShortcut('?'), ['?'])
})

test('a single key runs its handler and prevents the default', async () => {
  const { registry, calls, add } = await setup()
  add('?')
  const event = key('?', { shiftKey: true })
  assert.equal(registry.handleKeyDown(event), true)
  assert.deepEqual(calls, ['?'])
  assert.equal(event.defaultPrevented, true)
  assert.equal(registry.handleKeyDown(key('x')), false)
})

test('sequences: g then m runs; a wrong key restarts; a pause too long forgets the prefix', async () => {
  const { registry, calls, add, advance } = await setup({ sequenceTimeoutMs: 1000 })
  add('g m')
  add('g c')
  assert.equal(registry.handleKeyDown(key('g')), true, 'a prefix is consumed')
  assert.deepEqual(calls, [])
  registry.handleKeyDown(key('m'))
  assert.deepEqual(calls, ['g m'])

  registry.handleKeyDown(key('g'))
  registry.handleKeyDown(key('x'))
  registry.handleKeyDown(key('m'))
  assert.deepEqual(calls, ['g m'], 'g x m is not g m')

  registry.handleKeyDown(key('g'))
  registry.handleKeyDown(key('g'))
  registry.handleKeyDown(key('c'))
  assert.deepEqual(calls, ['g m', 'g c'], 'a repeated prefix starts over')

  registry.handleKeyDown(key('g'))
  advance(1500)
  registry.handleKeyDown(key('m'))
  assert.deepEqual(calls, ['g m', 'g c'], 'timed out')

  registry.handleKeyDown(key('g'))
  registry.handleKeyDown(key('Shift'))
  registry.handleKeyDown(key('m'))
  assert.deepEqual(calls, ['g m', 'g c', 'g m'], 'a lone modifier key does not break a sequence')

  registry.handleKeyDown(key('g'))
  registry.handleKeyDown(key('Escape'))
  registry.handleKeyDown(key('m'))
  assert.equal(calls.length, 3, 'Escape cancels a pending sequence')
})

test('modifiers must match: mod+k is not k, and browser shortcuts like Ctrl+G are left alone', async () => {
  const { registry, calls, add } = await setup()
  add('mod+k')
  add('g m')
  assert.equal(registry.handleKeyDown(key('k')), false)
  assert.equal(registry.handleKeyDown(key('k', { metaKey: true })), true)
  assert.equal(registry.handleKeyDown(key('k', { ctrlKey: true })), true)
  assert.deepEqual(calls, ['mod+k', 'mod+k'])
  assert.equal(registry.handleKeyDown(key('g', { ctrlKey: true })), false)
  assert.equal(registry.handleKeyDown(key('G', { shiftKey: true })), false, 'Shift+G is not g')
})

test('nothing fires while typing in inputs, textareas, selects or contenteditable, unless allowed', async () => {
  const { registry, calls, add } = await setup()
  add('g m')
  add('?')
  add('mod+s', { allowInInputs: true })
  for (const target of [inField('INPUT'), inField('TEXTAREA'), inField('SELECT'), inField('DIV', { isContentEditable: true })]) {
    assert.equal(registry.handleKeyDown(key('g', target)), false)
    assert.equal(registry.handleKeyDown(key('m', target)), false)
    assert.equal(registry.handleKeyDown(key('?', { shiftKey: true, ...target })), false)
  }
  assert.deepEqual(calls, [])
  assert.equal(registry.handleKeyDown(key('s', { metaKey: true, ...inField('INPUT') })), true)
  // A prefix typed outside an input does not complete inside one
  registry.handleKeyDown(key('g'))
  registry.handleKeyDown(key('m', inField('INPUT')))
  assert.deepEqual(calls, ['mod+s'])
})

test('keys inside an open dialog are left to the dialog; repeats, IME composition and handled events are ignored', async () => {
  const { registry, calls, add } = await setup()
  add('?')
  const dialog = { target: { tagName: 'BUTTON', closest: sel => (sel.includes('dialog') ? {} : null) } }
  assert.equal(registry.handleKeyDown(key('?', { shiftKey: true, ...dialog })), false)
  assert.equal(registry.handleKeyDown(key('?', { repeat: true })), false)
  assert.equal(registry.handleKeyDown(key('?', { isComposing: true })), false)
  assert.equal(registry.handleKeyDown(key('?', { defaultPrevented: true })), false)
  assert.deepEqual(calls, [])
})

test('the latest registration of the same keys wins; unregistering restores the earlier one', async () => {
  const { registry, calls } = await setup()
  const first = registry.register({ keys: '/', description: 'Search A', scope: 'Page', handler: () => calls.push('A') })
  const second = registry.register({ keys: '/', description: 'Search B', scope: 'Page', handler: () => calls.push('B') })
  registry.handleKeyDown(key('/'))
  second()
  registry.handleKeyDown(key('/'))
  first()
  assert.equal(registry.handleKeyDown(key('/')), false)
  assert.deepEqual(calls, ['B', 'A'])
})

test('the snapshot lists active shortcuts grouped by scope; display-only entries are listed but never run', async () => {
  const { createShortcutRegistry, groupByScope } = await load()
  const registry = createShortcutRegistry()
  let notified = 0
  const unsubscribe = registry.subscribe(() => { notified++ })
  registry.register({ keys: 'mod+k', description: 'Open the command palette', scope: 'Global' })
  const offNav = registry.register({ keys: 'g m', description: 'Go to Memories', scope: 'Navigation', handler: () => {} })
  registry.register({ keys: '?', description: 'Show shortcuts', scope: 'Global', handler: () => {} })
  registry.register({ keys: '/', description: 'Search A', scope: 'Page', handler: () => {} })
  registry.register({ keys: '/', description: 'Search B', scope: 'Page', handler: () => {} })
  assert.equal(notified, 5)
  const before = registry.getSnapshot()
  assert.equal(registry.getSnapshot(), before, 'stable identity between changes')
  assert.deepEqual(groupByScope(before).map(g => [g.scope, g.shortcuts.map(s => s.description)]), [
    ['Global', ['Open the command palette', 'Show shortcuts']],
    ['Navigation', ['Go to Memories']],
    ['Page', ['Search B']]
  ])
  assert.equal(registry.handleKeyDown(key('k', { metaKey: true })), false, 'display-only')
  offNav()
  assert.notEqual(registry.getSnapshot(), before)
  assert.equal(groupByScope(registry.getSnapshot()).some(g => g.scope === 'Navigation'), false)
  unsubscribe()
})

test('navShortcuts: g <letter> targets from the manifest, only for features that are on, letters unique', async () => {
  const { NAV_ITEMS } = await import('../../client/src/config/navManifest.js')
  const { navShortcuts } = await import('../../client/src/lib/nav.js')
  const all = navShortcuts(NAV_ITEMS)
  const byKeys = Object.fromEntries(all.map(s => [s.keys, s.path]))
  assert.equal(byKeys['g h'], '/')
  assert.equal(byKeys['g c'], '/chat')
  assert.equal(byKeys['g m'], '/memories')
  assert.equal(byKeys['g s'], '/settings')
  assert.equal(new Set(all.map(s => s.keys)).size, all.length, 'no two targets share a letter')
  for (const s of all) assert.match(s.keys, /^g [a-z]$/)
  const withoutAudio = navShortcuts(NAV_ITEMS, id => id !== 'audio')
  assert.equal(withoutAudio.some(s => s.path === '/audio'), false)
  assert.equal(withoutAudio.length, all.length - 1)
  assert.deepEqual(all.find(s => s.path === '/memories'), { keys: 'g m', path: '/memories', label: 'Memories' })
})
