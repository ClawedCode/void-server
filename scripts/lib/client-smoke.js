// Pure helpers for scripts/smoke-client.js (`npm run smoke:client`): which routes to visit, how to
// read the page measurements, which console errors are expected noise, and how two reports compare.
// No browser, server or file system here, so tests/unit/client-smoke.test.js covers it under Node.

const BYTE_GROWTH_LIMIT = 0.1

// Static routes declared in client/src/App.jsx as path="..." (the same read the nav manifest test
// does). `audio/*` is visited as /audio; routes with a :param and the `*` catch-all are skipped.
const appRoutePaths = (appSource) => {
  const paths = [...appSource.matchAll(/path="([^"]+)"/g)]
    .map(m => m[1].replace(/\/?\*$/, ''))
    .filter(p => !p.includes(':'))
    .map(p => (p.startsWith('/') ? p : `/${p}`))
  return [...new Set(paths)]
}

const byPath = (a, b) => (a.path === '/' ? -1 : b.path === '/' ? 1 : a.path.localeCompare(b.path))

// Every route to visit: App.jsx static routes plus every page entry of the command palette
// (lib/nav.js paletteEntries: manifest pages, their sub-pages and plugin nav pages). Plugin actions
// are left out: they may start something rather than show a page.
const discoverRoutes = ({ appSource, pages }) => {
  const routes = new Map(appRoutePaths(appSource).map(p => [p, { path: p, source: 'core' }]))
  for (const page of pages) {
    if (page.kind !== 'page' || typeof page.path !== 'string' || routes.has(page.path)) continue
    routes.set(page.path, { path: page.path, source: page.id.startsWith('plugin') ? 'plugin' : 'core' })
  }
  return [...routes.values()].sort(byPath)
}

// Horizontal overflow: the document, or the scrolling <main> of the layout, is wider than it shows.
const classifyOverflow = ({ viewportWidth, documentScrollWidth, mainScrollWidth, mainClientWidth }) => {
  if (documentScrollWidth > viewportWidth + 1) return { overflow: true, by: 'document', px: documentScrollWidth - viewportWidth }
  if (mainScrollWidth > mainClientWidth + 1) return { overflow: true, by: 'main', px: mainScrollWidth - mainClientWidth }
  return { overflow: false, by: null, px: 0 }
}

// A blank render: the layout's <main> is missing, or it has neither text nor a visible element.
const classifyBlank = ({ hasMain, textLength, visibleElements }) => {
  if (!hasMain) return 'no-main'
  return textLength === 0 && visibleElements === 0 ? 'empty' : null
}

// Console errors the smoke run causes on purpose: the server starts with Neo4j, IPFS and Ollama
// pointed at a closed port and with PM2 unusable, so pages that read them log failed requests.
// Each rule matches the browser's exact message and the API path it came from, taken from what a
// run actually logs. Keep it tight: a rule that matches a whole class of errors would hide real bugs;
// add one only for a failure the dead services cause, never for one the page itself causes.
const failedStatus = (code, text) => new RegExp(`^Failed to load resource: the server responded with a status of ${code} \\(${text}\\)$`)
const ALLOWLIST = [
  {
    id: 'memory-graph-down',
    reason: 'Neo4j is unreachable, so the memory API answers 503 (the Memories list, and Memories › Hygiene asking for missing sources)',
    text: failedStatus(503, 'Service Unavailable'),
    url: /\/api\/memories([/?]|$)/
  },
  {
    id: 'pm2-unavailable',
    reason: 'the throwaway server is not run under PM2 and cannot start a daemon, so GET /api/pm2/processes answers 500 (Logs page)',
    text: failedStatus(500, 'Internal Server Error'),
    url: /\/api\/pm2\/processes$/
  }
]

// The id of the rule a console error matches, or null. Uncaught page errors are never allowlisted.
const allowedBy = (error, rules = ALLOWLIST) => {
  if (error.type !== 'console') return null
  const rule = rules.find(r => r.text.test(error.text) && (!r.url || r.url.test(error.url || '')))
  return rule ? rule.id : null
}

// { errors, ignored }: ignored entries carry the id of the rule that matched them.
const splitErrors = (all, rules = ALLOWLIST) => {
  const errors = []
  const ignored = []
  for (const error of all) {
    const rule = allowedBy(error, rules)
    if (rule) ignored.push({ ...error, rule })
    else errors.push(error)
  }
  return { errors, ignored }
}

const REPORT_NAME = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.json$/

const reportFileName = (date) => `${date.toISOString().replace(/[:.]/g, '-')}.json`

// The newest report other than `current` (names sort by time), or null.
const previousReportName = (names, current = null) =>
  names.filter(n => REPORT_NAME.test(n) && n !== current).sort().pop() || null

const keyOf = (r) => `${r.path} ${r.viewport}`
const errorId = (e) => `${e.type}\u0000${e.text}`
const round3 = (n) => Math.round(n * 1000) / 1000

// What changed since the previous report (null when there is none). A route the previous run did
// not visit counts all its errors as new; overflow and blank must have been absent before.
const diffReports = (prev, curr) => {
  if (!prev) return null
  const before = new Map(prev.results.map(r => [keyOf(r), r]))
  const diff = { newErrors: [], newlyOverflowing: [], newlyBlank: [], bytesGrown: [], newRoutes: [], goneRoutes: [] }
  for (const r of curr.results) {
    const key = keyOf(r)
    const old = before.get(key)
    if (!old) diff.newRoutes.push(key)
    const seen = new Set((old?.errors || []).map(errorId))
    for (const e of r.errors) if (!seen.has(errorId(e))) diff.newErrors.push({ key, type: e.type, text: e.text })
    if (old && r.overflow.overflow && !old.overflow.overflow) diff.newlyOverflowing.push(key)
    if (old && r.blank && !old.blank) diff.newlyBlank.push(key)
    if (old?.bytes > 0 && r.bytes > old.bytes * (1 + BYTE_GROWTH_LIMIT)) {
      diff.bytesGrown.push({ key, before: old.bytes, after: r.bytes, growth: round3(r.bytes / old.bytes - 1) })
    }
  }
  const now = new Set(curr.results.map(keyOf))
  diff.goneRoutes = [...before.keys()].filter(k => !now.has(k))
  return diff
}

// Errors and blank renders always fail. Overflow and first-load byte growth warn, or fail with strict.
const verdict = (report, diff, { strict = false } = {}) => {
  const failures = []
  const soft = []
  for (const r of report.results) {
    const key = keyOf(r)
    for (const e of r.errors) failures.push(`${key}: ${e.type} error: ${e.text}`)
    if (r.blank) failures.push(`${key}: blank render (${r.blank})`)
    if (r.overflow.overflow) soft.push(`${key}: horizontal overflow of ${r.overflow.px}px (${r.overflow.by})`)
  }
  for (const g of diff?.bytesGrown || []) {
    soft.push(`${g.key}: first-load bytes grew ${Math.round(g.growth * 100)}% (${g.before} -> ${g.after})`)
  }
  const all = strict ? [...failures, ...soft] : failures
  return { ok: all.length === 0, failures: all, warnings: strict ? [] : soft }
}

// Init script for every frame of a visited page (Playwright serializes it, so it may use only browser
// globals): the owner key goes into the top page's localStorage. A sandboxed iframe without
// allow-same-origin (the cards preview) has no localStorage, and touching it there throws.
/* global window */
const storeOwnerKey = (key) => {
  if (window !== window.top) return
  localStorage.setItem('void-owner-key', key)
}

module.exports = {
  storeOwnerKey,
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
}
