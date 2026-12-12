// scripts/lib/client-smoke.js: the pure parts of `npm run smoke:client` (route discovery, overflow and
// blank classification, the dead-backend allowlist, report naming, diffing and the verdict).
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')
const {
  appRoutePaths,
  discoverRoutes,
  classifyOverflow,
  classifyBlank,
  ALLOWLIST,
  allowedBy,
  splitErrors,
  reportFileName,
  previousReportName,
  diffReports,
  verdict
} = require('../../scripts/lib/client-smoke')

const APP = `
  <Route path="walkthroughs/:sessionId/stream" element={<X />} />
  <Route path="/" element={<Layout />}>
    <Route index element={<Dashboard />} />
    <Route path="logs" element={<LogsPage />} />
    <Route path="chat/:id" element={<ChatPage />} />
    <Route path="audio/*" element={<AudioPage />} />
    <Route path="settings" element={<SettingsPage />} />
    <Route path={\`\${plugin.mountPath}/*\`} element={<PluginViewer />} />
    <Route path="*" element={<PluginViewer />} />
  </Route>`

test('appRoutePaths: static routes only, wildcards trimmed, parameters and catch-alls skipped', () => {
  assert.deepEqual(appRoutePaths(APP), ['/', '/logs', '/audio', '/settings'])
})

test('discoverRoutes merges App routes with palette pages, tags plugins, dedupes and sorts', () => {
  const pages = [
    { id: 'logs', kind: 'page', path: '/logs' },
    { id: 'logs-audit', kind: 'page', path: '/logs?tab=audit' },
    { id: 'settings-ai', kind: 'page', path: '/settings/ai' },
    { id: 'plugin:void-plugin-mud', kind: 'page', path: '/mud' },
    { id: 'plugin:void-plugin-mud:/players', kind: 'page', path: '/mud/players' },
    { id: 'action:void-plugin-mud:new-game', kind: 'action', path: '/mud/games/new' },
    { id: 'action:x:ping', kind: 'action', event: 'x:ping' }
  ]
  assert.deepEqual(discoverRoutes({ appSource: APP, pages }), [
    { path: '/', source: 'core' },
    { path: '/audio', source: 'core' },
    { path: '/logs', source: 'core' },
    { path: '/logs?tab=audit', source: 'core' },
    { path: '/mud', source: 'plugin' },
    { path: '/mud/players', source: 'plugin' },
    { path: '/settings', source: 'core' },
    { path: '/settings/ai', source: 'core' }
  ])
})

test('discoverRoutes on the real App.jsx and nav manifest covers every core page', async () => {
  const root = path.join(__dirname, '../..')
  const appSource = fs.readFileSync(path.join(root, 'client/src/App.jsx'), 'utf8')
  const { NAV_ITEMS } = await import('../../client/src/config/navManifest.js')
  const { paletteEntries } = await import('../../client/src/lib/nav.js')
  const plugins = [{ name: 'void-plugin-ascii', mountPath: '/ascii', navTitle: 'ASCII', navItems: [] }]
  const routes = discoverRoutes({ appSource, pages: paletteEntries({ items: NAV_ITEMS, plugins }) })
  const paths = routes.map(r => r.path)
  assert.equal(new Set(paths).size, paths.length)
  for (const p of ['/', '/chat', '/memories', '/memories/inbox', '/settings/ai', '/logs?tab=audit', '/walkthroughs']) {
    assert.ok(paths.includes(p), `${p} is visited`)
  }
  assert.deepEqual(routes.filter(r => r.source === 'plugin').map(r => r.path), ['/ascii'])
  assert.ok(!paths.some(p => p.includes(':')), 'no parameterised routes')
})

test('classifyOverflow: document or main wider than the viewport, 1px tolerance', () => {
  assert.deepEqual(classifyOverflow({ viewportWidth: 390, documentScrollWidth: 390, mainScrollWidth: 380, mainClientWidth: 380 }), { overflow: false, by: null, px: 0 })
  assert.deepEqual(classifyOverflow({ viewportWidth: 390, documentScrollWidth: 391, mainScrollWidth: 380, mainClientWidth: 380 }), { overflow: false, by: null, px: 0 })
  assert.deepEqual(classifyOverflow({ viewportWidth: 390, documentScrollWidth: 512, mainScrollWidth: 380, mainClientWidth: 380 }), { overflow: true, by: 'document', px: 122 })
  assert.deepEqual(classifyOverflow({ viewportWidth: 390, documentScrollWidth: 390, mainScrollWidth: 600, mainClientWidth: 374 }), { overflow: true, by: 'main', px: 226 })
  assert.deepEqual(classifyOverflow({ viewportWidth: 390, documentScrollWidth: 390, mainScrollWidth: null, mainClientWidth: null }), { overflow: false, by: null, px: 0 })
})

test('classifyBlank: no main, or a main with neither text nor visible elements', () => {
  assert.equal(classifyBlank({ hasMain: false, textLength: 0, visibleElements: 0 }), 'no-main')
  assert.equal(classifyBlank({ hasMain: true, textLength: 0, visibleElements: 0 }), 'empty')
  assert.equal(classifyBlank({ hasMain: true, textLength: 12, visibleElements: 0 }), null)
  assert.equal(classifyBlank({ hasMain: true, textLength: 0, visibleElements: 1 }), null, 'a canvas-only page is not blank')
})

test('allowlist: every rule says why, and matches only dead-backend noise', () => {
  assert.ok(ALLOWLIST.length > 0 && ALLOWLIST.length <= 8, 'kept small')
  for (const rule of ALLOWLIST) {
    assert.match(rule.id, /^[a-z0-9-]+$/)
    assert.ok(rule.reason.length > 20, `${rule.id} explains itself`)
    assert.ok(rule.text instanceof RegExp)
  }
  const unrelated = [
    { type: 'page', text: "TypeError: Cannot read properties of undefined (reading 'map')", url: '' },
    { type: 'console', text: 'Warning: Each child in a list should have a unique "key" prop.', url: '' },
    { type: 'console', text: 'Failed to load resource: the server responded with a status of 500 (Internal Server Error)', url: 'http://127.0.0.1:4450/api/chat' },
    { type: 'console', text: 'Failed to load resource: the server responded with a status of 404 (Not Found)', url: 'http://127.0.0.1:4450/assets/index.js' }
  ]
  for (const error of unrelated) assert.equal(allowedBy(error), null, error.text)

  // Messages a smoke run logs against the dead services
  const failed = (code, text) => `Failed to load resource: the server responded with a status of ${code} (${text})`
  assert.equal(allowedBy({ type: 'console', text: failed(503, 'Service Unavailable'), url: 'http://127.0.0.1:4450/api/memories/hygiene/missing-source' }), 'memory-graph-down')
  assert.equal(allowedBy({ type: 'console', text: failed(503, 'Service Unavailable'), url: 'http://127.0.0.1:4450/api/memories?limit=50&offset=0&sort=timestamp&order=DESC' }), 'memory-graph-down', 'the Memories list')
  assert.equal(allowedBy({ type: 'console', text: failed(503, 'Service Unavailable'), url: 'http://127.0.0.1:4450/api/memoriesx' }), null, 'only the memory API')
  assert.equal(allowedBy({ type: 'console', text: failed(500, 'Internal Server Error'), url: 'http://127.0.0.1:4450/api/pm2/processes' }), 'pm2-unavailable')
  assert.equal(allowedBy({ type: 'console', text: failed(500, 'Internal Server Error'), url: 'http://127.0.0.1:4450/api/memories/x' }), null, 'a memory 500 is a bug')
  assert.equal(allowedBy({ type: 'page', text: failed(503, 'Service Unavailable'), url: 'http://127.0.0.1:4450/api/memories/x' }), null, 'uncaught page errors are never allowlisted')
})

test('allowedBy matches a rule on its text and, when the rule names one, its url', () => {
  const rules = [
    { id: 'memory-503', reason: 'the memory graph is down on purpose in the smoke run', text: /status of 503/, url: /\/api\/memories/ },
    { id: 'any-text', reason: 'a text-only rule applies whatever the url is', text: /^Neo4j unavailable$/ }
  ]
  const hit = { type: 'console', text: 'Failed to load resource: the server responded with a status of 503 ()', url: 'http://h/api/memories/stats' }
  assert.equal(allowedBy(hit, rules), 'memory-503')
  assert.equal(allowedBy({ ...hit, url: 'http://h/api/chat' }, rules), null)
  assert.equal(allowedBy({ type: 'console', text: 'Neo4j unavailable', url: '' }, rules), 'any-text')

  const { errors, ignored } = splitErrors([hit, { ...hit, url: 'http://h/api/chat' }], rules)
  assert.deepEqual(errors.map(e => e.url), ['http://h/api/chat'])
  assert.deepEqual(ignored.map(e => e.rule), ['memory-503'])
})

test('report names sort by time; the previous report is the newest other one', () => {
  assert.equal(reportFileName(new Date('2026-12-11T09:05:03.042Z')), '2026-12-11T09-05-03-042Z.json')
  const names = ['2026-12-10T08-00-00-000Z.json', 'notes.txt', '2026-12-11T09-05-03-042Z.json', '2026-12-09T08-00-00-000Z.json']
  assert.equal(previousReportName(names, '2026-12-11T09-05-03-042Z.json'), '2026-12-10T08-00-00-000Z.json')
  assert.equal(previousReportName(names), '2026-12-11T09-05-03-042Z.json')
  assert.equal(previousReportName(['notes.txt']), null)
})

const result = (routePath, viewport, extra = {}) => ({
  path: routePath,
  viewport,
  errors: [],
  overflow: { overflow: false, by: null, px: 0 },
  blank: null,
  bytes: 1000,
  ...extra
})

test('diffReports: new errors, newly overflowing or blank routes, byte growth over 10%', () => {
  const prev = {
    results: [
      result('/', 'desktop', { errors: [{ type: 'console', text: 'old error' }] }),
      result('/chat', 'mobile', { bytes: 1000 }),
      result('/logs', 'mobile', { overflow: { overflow: true, by: 'document', px: 40 }, bytes: 0 }),
      result('/wallet', 'desktop', { bytes: 1000 })
    ]
  }
  const curr = {
    results: [
      result('/', 'desktop', { errors: [{ type: 'console', text: 'old error' }, { type: 'page', text: 'new error' }] }),
      result('/chat', 'mobile', { bytes: 1101, overflow: { overflow: true, by: 'main', px: 12 } }),
      result('/logs', 'mobile', { overflow: { overflow: true, by: 'document', px: 40 }, bytes: 5000 }),
      result('/wallet', 'desktop', { bytes: 1100, blank: 'empty' }),
      result('/new', 'desktop', { errors: [{ type: 'console', text: 'boom' }] })
    ]
  }
  const diff = diffReports(prev, curr)
  assert.deepEqual(diff.newErrors, [
    { key: '/ desktop', type: 'page', text: 'new error' },
    { key: '/new desktop', type: 'console', text: 'boom' }
  ])
  assert.deepEqual(diff.newlyOverflowing, ['/chat mobile'])
  assert.deepEqual(diff.newlyBlank, ['/wallet desktop'])
  assert.deepEqual(diff.bytesGrown, [{ key: '/chat mobile', before: 1000, after: 1101, growth: 0.101 }])
  assert.deepEqual(diff.newRoutes, ['/new desktop'])
  assert.deepEqual(diff.goneRoutes, [])
  assert.equal(diffReports(null, curr), null)
})

test('verdict: errors and blank renders fail; overflow and byte growth warn unless strict', () => {
  const clean = { results: [result('/', 'desktop'), result('/', 'mobile', { overflow: { overflow: true, by: 'document', px: 30 } })] }
  const diff = { newErrors: [], newlyOverflowing: [], newlyBlank: [], bytesGrown: [{ key: '/ desktop', before: 100, after: 200, growth: 1 }], newRoutes: [], goneRoutes: [] }
  const loose = verdict(clean, diff)
  assert.equal(loose.ok, true)
  assert.deepEqual(loose.failures, [])
  assert.equal(loose.warnings.length, 2)

  const strict = verdict(clean, diff, { strict: true })
  assert.equal(strict.ok, false)
  assert.equal(strict.failures.length, 2)

  const broken = { results: [result('/', 'desktop', { errors: [{ type: 'page', text: 'x' }] }), result('/a', 'mobile', { blank: 'empty' })] }
  const bad = verdict(broken, null)
  assert.equal(bad.ok, false)
  assert.deepEqual(bad.failures, ['/ desktop: page error: x', '/a mobile: blank render (empty)'])
})

test('storeOwnerKey sets the key in the top frame only (a sandboxed iframe has no localStorage)', (t) => {
  const { storeOwnerKey } = require('../../scripts/lib/client-smoke')
  const saved = { window: globalThis.window, localStorage: globalThis.localStorage }
  t.after(() => Object.assign(globalThis, saved))
  const stored = []
  globalThis.localStorage = { setItem: (k, v) => stored.push([k, v]) }
  const top = {}
  top.top = top
  globalThis.window = top
  storeOwnerKey('key-1')
  globalThis.window = { top }
  storeOwnerKey('key-2')
  assert.deepEqual(stored, [['void-owner-key', 'key-1']])
})
