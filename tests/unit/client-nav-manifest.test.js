// client/src/config/navManifest.js + client/src/lib/nav.js: one manifest for core nav items, merged
// with plugin nav entries into the sidebar and the command palette, filtered by feature, with the
// old-path redirect table. The expected sidebar below is what the hand-built sidebar rendered.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')
const { FEATURES } = require('../../server/services/feature-registry')

const loadManifest = () => import('../../client/src/config/navManifest.js')
const loadNav = () => import('../../client/src/lib/nav.js')

// The three bundled plugins as GET /api/plugins serves them (loadedPlugins)
const PLUGINS = [
  { name: 'void-plugin-ascii', mountPath: '/ascii', navSection: null, navTitle: 'ASCII', navIcon: 'terminal', navItems: [] },
  {
    name: 'void-plugin-mud',
    mountPath: '/mud',
    navSection: 'MUD',
    navTitle: 'MUD',
    navIcon: 'swords',
    navItems: [
      { title: 'Dashboard', path: '', icon: 'layout-dashboard' },
      { title: 'Themes', path: '/library/themes', icon: 'palette' },
      { title: 'Players', path: '/players', icon: 'users' }
    ],
    actions: [{ id: 'new-game', label: 'New game', keywords: ['play'], path: '/games/new' }]
  },
  { name: 'void-plugin-verify', mountPath: '/verify', navSection: null, navTitle: 'Verify', navIcon: 'shield', navItems: [] }
]

const ids = (entries) => entries.map(e => (e.kind === 'divider' ? '<divider>' : e.testId))

test('every core item has an id, label, icon and group; ids are unique', async () => {
  const { NAV_ITEMS } = await loadManifest()
  const all = NAV_ITEMS.flatMap(item => [item, ...(item.children || [])])
  assert.equal(new Set(all.map(i => i.id)).size, all.length, 'ids are unique, children included')
  for (const item of NAV_ITEMS) {
    assert.match(item.id, /^[a-z][a-z0-9-]*$/)
    assert.ok(item.label, item.id)
    assert.match(item.icon, /^[a-z][a-z0-9-]*$/, `${item.id} icon is a kebab-case lucide name`)
    assert.ok(['top', 'main', 'footer'].includes(item.group), `${item.id} group`)
    assert.ok(Array.isArray(item.keywords), `${item.id} keywords`)
    assert.ok(item.path || item.children?.length, `${item.id} links somewhere`)
  }
})

test('feature ids in the manifest exist on the server', async () => {
  const { NAV_ITEMS } = await loadManifest()
  const known = new Set(FEATURES.map(f => f.id))
  const used = NAV_ITEMS.flatMap(item => [item, ...(item.children || [])]).map(i => i.feature).filter(Boolean)
  assert.ok(used.length >= 5)
  for (const id of used) assert.ok(known.has(id), `unknown feature ${id}`)
})

test('every manifest path is a route the client serves', async () => {
  const { NAV_ITEMS } = await loadManifest()
  const app = fs.readFileSync(path.join(__dirname, '../../client/src/App.jsx'), 'utf8')
  const routes = new Set([...app.matchAll(/path="([^"]+)"/g)].map(m => `/${m[1]}`.replace(/\/\*$/, '')))
  routes.add('/')
  const paths = NAV_ITEMS.flatMap(item => [item, ...(item.children || [])]).map(i => i.path).filter(Boolean)
  for (const p of paths) {
    const pathname = p.split('?')[0]
    const ok = routes.has(pathname) || [...routes].some(r => r.includes(':') && new RegExp(`^${r.replace(/:[^/]+/g, '[^/]+')}$`).test(pathname)) ||
      [...routes].some(r => pathname.startsWith(`${r}/`) && app.includes(`path="${r.slice(1)}/*"`))
    assert.ok(ok, `${p} has a route`)
  }
})

test('the sidebar matches the hand-built one: order, groups, test ids, accents', async () => {
  const { NAV_ITEMS } = await loadManifest()
  const { buildSidebar } = await loadNav()
  const { entries, footer } = buildSidebar({ items: NAV_ITEMS, plugins: PLUGINS })
  assert.deepEqual(ids(entries), [
    'nav-link-dashboard', '<divider>', 'nav-link-ascii', 'nav-link-audio', 'nav-link-browsers', 'nav-link-chat',
    'nav-link-federation', 'nav-link-images', 'nav-link-ipfs', 'nav-link-logs', 'nav-link-memories', 'nav-section-mud', 'nav-link-plugins',
    'nav-section-prompts', 'nav-link-renders', 'nav-link-verify', 'nav-link-walkthroughs', 'nav-link-wallet'
  ])
  assert.deepEqual(entries.map(e => e.accent), entries.map((_, i) => i), 'accent follows the position, divider included')
  const mud = entries.find(e => e.testId === 'nav-section-mud')
  assert.equal(mud.kind, 'section')
  assert.equal(mud.icon, 'swords')
  assert.deepEqual(mud.children.map(c => [c.testId, c.label, c.path, c.icon]), [
    ['nav-link-mud', 'Dashboard', '/mud', 'layout-dashboard'],
    ['nav-link-mud-library-themes', 'Themes', '/mud/library/themes', 'palette'],
    ['nav-link-mud-players', 'Players', '/mud/players', 'users']
  ])
  const prompts = entries.find(e => e.testId === 'nav-section-prompts')
  assert.deepEqual(prompts.children.map(c => [c.testId, c.label, c.icon]), [
    ['nav-link-prompts-templates', 'Templates', 'file-code'],
    ['nav-link-prompts-variables', 'Variables', 'braces']
  ])
  assert.deepEqual(entries.filter(e => e.kind === 'link').map(e => e.icon), [
    'home', 'terminal', 'music', 'globe', 'message-square', 'network', 'image', 'hard-drive', 'file-text', 'brain', 'box', 'film', 'shield', 'clapperboard', 'wallet'
  ])
  assert.deepEqual(footer.map(e => [e.testId, e.label, e.path, e.icon]), [['nav-settings-button', 'Settings', '/settings', 'settings']])
})

test('plugins grouped by navSection share a section with a name-based icon', async () => {
  const { NAV_ITEMS } = await loadManifest()
  const { buildSidebar } = await loadNav()
  const plugins = [
    { name: 'void-plugin-a', mountPath: '/a', navSection: 'Audio', navTitle: 'Alpha', navIcon: 'zap' },
    { name: 'void-plugin-b', mountPath: '/b', navSection: 'Audio', navConfig: { navTitle: 'Beta' } },
    { name: 'void-plugin-c', mountPath: '/c', navSection: 'Clawed' },
    { name: 'void-plugin-d', mountPath: '/d', navSection: 'Tools' }
  ]
  const { entries } = buildSidebar({ items: NAV_ITEMS, plugins })
  const sections = entries.filter(e => e.kind === 'section' && e.id.startsWith('plugin'))
  assert.deepEqual(sections.map(s => [s.label, s.icon, s.children.map(c => [c.label, c.path, c.icon])]), [
    ['Audio', 'music', [['Alpha', '/a', 'zap'], ['Beta', '/b', 'box']]],
    ['Clawed', 'cat', [['c', '/c', 'box']]],
    ['Tools', 'box', [['d', '/d', 'box']]]
  ])
  assert.equal(entries.find(e => e.label === 'Audio' && e.kind === 'link').testId, 'nav-link-audio', 'core Audio stays a link')
})

test('items of a turned-off feature disappear from the sidebar; plugins are never feature-filtered', async () => {
  const { NAV_ITEMS } = await loadManifest()
  const { buildSidebar } = await loadNav()
  const off = new Set(['wallet', 'ipfs', 'audio', 'browsers', 'federation', 'walkthroughs', 'renders', 'imagegen'])
  const { entries } = buildSidebar({ items: NAV_ITEMS, plugins: PLUGINS, isEnabled: id => !off.has(id) })
  assert.deepEqual(ids(entries), [
    'nav-link-dashboard', '<divider>', 'nav-link-ascii', 'nav-link-chat', 'nav-link-logs', 'nav-link-memories',
    'nav-section-mud', 'nav-link-plugins', 'nav-section-prompts', 'nav-link-verify'
  ])
})

test('badges from the badge map land on items and children; empty values are dropped', async () => {
  const { NAV_ITEMS } = await loadManifest()
  const { buildSidebar } = await loadNav()
  const { entries } = buildSidebar({
    items: NAV_ITEMS,
    plugins: PLUGINS,
    badges: { memories: 3, chat: 0, 'prompts-templates': 'new', 'plugin:void-plugin-mud:/players': 2, logs: null }
  })
  const byTestId = Object.fromEntries(entries.flatMap(e => [e, ...(e.children || [])]).filter(e => e.testId).map(e => [e.testId, e]))
  assert.equal(byTestId['nav-link-memories'].badge, 3)
  assert.equal(byTestId['nav-link-chat'].badge, null)
  assert.equal(byTestId['nav-link-logs'].badge, null)
  assert.equal(byTestId['nav-link-prompts-templates'].badge, 'new')
  assert.equal(byTestId['nav-link-mud-players'].badge, 2)
  assert.equal(byTestId['nav-section-prompts'].badge, 'new', 'a collapsed section shows a child badge')
})

test('a static badge in the manifest shows unless the badge map overrides it', async () => {
  const { buildSidebar } = await loadNav()
  const items = [{ id: 'news', label: 'News', path: '/news', icon: 'newspaper', group: 'main', keywords: [], badge: 'beta' }]
  assert.equal(buildSidebar({ items }).entries[0].badge, 'beta')
  assert.equal(buildSidebar({ items, badges: { news: 4 } }).entries[0].badge, 4)
})

test('palette entries: pages, sub-pages, sidebar children, plugin pages and plugin actions', async () => {
  const { NAV_ITEMS } = await loadManifest()
  const { paletteEntries } = await loadNav()
  const entries = paletteEntries({ items: NAV_ITEMS, plugins: PLUGINS })
  const byId = Object.fromEntries(entries.map(e => [e.id, e]))
  assert.equal(new Set(entries.map(e => e.id)).size, entries.length, 'ids are unique')

  assert.equal(byId.wallet.path, '/wallet')
  assert.equal(byId['settings-features'].path, '/settings/features')
  assert.equal(byId['settings-features'].parent, 'Settings')
  assert.equal(byId['prompts-templates'].parent, 'Prompts')
  assert.equal(byId.prompts, undefined, 'a section without a page of its own is not an entry')
  assert.equal(byId['plugin:void-plugin-ascii'].path, '/ascii')
  assert.equal(byId['plugin:void-plugin-mud:/players'].parent, 'MUD')
  const action = byId['action:void-plugin-mud:new-game']
  assert.deepEqual([action.kind, action.label, action.path, action.parent, action.keywords], ['action', 'New game', '/mud/games/new', 'MUD', ['play']])
  for (const e of entries) {
    assert.ok(e.path !== undefined || e.event, `${e.id} goes somewhere`)
    assert.ok(Array.isArray(e.keywords))
  }
})

test('palette entries hide a turned-off feature, its sub-pages included', async () => {
  const { NAV_ITEMS } = await loadManifest()
  const { paletteEntries } = await loadNav()
  const entries = paletteEntries({ items: NAV_ITEMS, plugins: [], isEnabled: id => id !== 'audio' })
  assert.ok(!entries.some(e => e.id === 'audio' || e.id.startsWith('audio-')))
  assert.ok(entries.some(e => e.id === 'memories'))
})

test('event actions keep their event and only resolve a path when they name one', async () => {
  const { paletteEntries } = await loadNav()
  const plugins = [{ name: 'void-plugin-x', mountPath: '/x', navTitle: 'X', actions: [{ id: 'ping', label: 'Ping', keywords: [], event: 'x:ping' }] }]
  const [entry] = paletteEntries({ items: [], plugins }).filter(e => e.kind === 'action')
  assert.equal(entry.event, 'x:ping')
  assert.equal(entry.plugin, 'void-plugin-x')
  assert.equal(entry.path, undefined)
})

test('redirect table: old paths resolve to their new home, keeping the query', async () => {
  const { REDIRECTS, NAV_ITEMS } = await loadManifest()
  const { resolveRedirect } = await loadNav()
  assert.ok(REDIRECTS.length >= 1)
  assert.equal(resolveRedirect('/settings/providers'), '/settings/ai')
  assert.equal(resolveRedirect('/settings/providers/'), '/settings/ai')
  assert.equal(resolveRedirect('/settings/providers', '?x=1'), '/settings/ai?x=1')
  assert.equal(resolveRedirect('/settings/ai'), null)
  assert.equal(resolveRedirect('/chat'), null)
  const paths = new Set(NAV_ITEMS.flatMap(i => [i, ...(i.children || [])]).map(i => i.path))
  for (const { from, to } of REDIRECTS) {
    assert.ok(paths.has(to), `${from} points at a page in the manifest`)
    assert.ok(!paths.has(from), `${from} is no longer a page`)
  }
})

test('featureForPath finds the feature a page belongs to', async () => {
  const { NAV_ITEMS } = await loadManifest()
  const { featureForPath } = await loadNav()
  assert.equal(featureForPath(NAV_ITEMS, '/wallet'), 'wallet')
  assert.equal(featureForPath(NAV_ITEMS, '/audio/library'), 'audio')
  assert.equal(featureForPath(NAV_ITEMS, '/walletx'), null)
  assert.equal(featureForPath(NAV_ITEMS, '/chat/abc'), null)
  assert.equal(featureForPath(NAV_ITEMS, '/'), null)
})
