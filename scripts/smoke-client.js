#!/usr/bin/env node
/**
 * Built-client smoke run: boots a throwaway production server that serves client/dist (temp HOME and
 * data dir, Neo4j/IPFS/Ollama pointed at a closed port, federation off), then opens every client
 * route in headless Chrome at desktop and mobile sizes and records console and page errors,
 * horizontal overflow, blank renders and first-load bytes. Writes a JSON report to
 * tests/e2e/reports/client-smoke/ and compares it with the previous one.
 *
 * Usage: npm run build && npm run smoke:client [-- --strict]
 * Exits non-zero on any console/page error (outside the allowlist in scripts/lib/client-smoke.js)
 * or blank render; overflow and >10% first-load byte growth only warn unless --strict.
 */
const { spawn } = require('child_process')
const fs = require('fs')
const http = require('http')
const net = require('net')
const os = require('os')
const path = require('path')
const { pathToFileURL } = require('url')
const {
  discoverRoutes,
  classifyOverflow,
  classifyBlank,
  splitErrors,
  reportFileName,
  previousReportName,
  diffReports,
  verdict
} = require('./lib/client-smoke')

const ROOT = path.join(__dirname, '..')
const DIST_INDEX = path.join(ROOT, 'client', 'dist', 'index.html')
const REPORT_DIR = path.join(ROOT, 'tests', 'e2e', 'reports', 'client-smoke')
const PORT_RANGE = [4450, 4690]
const HEALTH_TIMEOUT_MS = 60000
const NAV_TIMEOUT_MS = 30000
const SETTLE_MS = 1500
const CONCURRENCY = 4
const ERROR_TEXT_MAX = 400
const LOG_TAIL_LINES = 40
const DEAD = '127.0.0.1:9'
const VIEWPORTS = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'mobile', width: 390, height: 844 }
]

const strict = process.argv.includes('--strict')
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms))
const log = (msg) => console.log(`smoke:client ${msg}`)

const portFree = (port) => new Promise(resolve => {
  const srv = net.createServer()
  srv.once('error', () => resolve(false))
  srv.listen(port, '127.0.0.1', () => srv.close(() => resolve(true)))
})

// A free port in PORT_RANGE, starting at a random offset so parallel runs rarely collide.
const pickPort = async () => {
  const [lo, hi] = PORT_RANGE
  const span = hi - lo + 1
  const start = Math.floor(Math.random() * span)
  for (let i = 0; i < span; i++) {
    const port = lo + ((start + i) % span)
    if (await portFree(port)) return port
  }
  throw new Error(`no free port in ${lo}-${hi}`)
}

const request = (port, urlPath, headers = {}) => new Promise(resolve => {
  const req = http.get({ host: '127.0.0.1', port, path: urlPath, headers, timeout: 5000 }, res => {
    let text = ''
    res.setEncoding('utf8')
    res.on('data', chunk => { text += chunk })
    res.on('end', () => resolve({ status: res.statusCode, text }))
  })
  req.on('timeout', () => req.destroy())
  req.on('error', () => resolve({ status: null, text: '' }))
})

// The throwaway server: only PATH from the host, everything else points into the temp dir or at a
// closed port, so the run never touches data/, a real database or the user's PM2. PM2_HOME is a
// plain file, so the server's pm2 calls fail at once instead of starting a daemon that would
// outlive the run.
const serverEnv = (tmp, port) => ({
  PATH: process.env.PATH,
  HOME: tmp,
  PM2_HOME: path.join(tmp, 'pm2-disabled'),
  NODE_ENV: 'production',
  VOID_DATA_DIR: path.join(tmp, 'data'),
  VOID_MIGRATIONS_APP_DIR: path.join(tmp, 'app'),
  CONTENT_DIR: path.join(tmp, 'content'),
  PORT: String(port),
  FEDERATION_MODE: 'none',
  NEO4J_URI: `bolt://${DEAD}`,
  IPFS_API_URL: `http://${DEAD}`,
  OLLAMA_URL: `http://${DEAD}/v1`
})

// Everything started for the run, torn down once by cleanup() on success, failure or a signal.
const state = { tmp: null, server: null, browser: null, serverLog: [], cleaned: false, interrupted: false }

// The server may exit between the alive() check and the kill: that is fine
const killGroup = (pid, signal) => {
  try {
    process.kill(-pid, signal)
  } catch (err) {
    if (err.code !== 'ESRCH') throw err
  }
}
const alive = (child) => child && child.exitCode === null && child.signalCode === null

// Sync, so it also works from process.on('exit'): kills the server's process group (the server and
// anything it spawned), then removes the temp dir.
const cleanupSync = () => {
  if (state.cleaned) return
  state.cleaned = true
  if (alive(state.server)) killGroup(state.server.pid, 'SIGKILL')
  if (state.tmp) fs.rmSync(state.tmp, { recursive: true, force: true })
}

const cleanup = async () => {
  if (state.browser) await state.browser.close().catch(() => {})
  state.browser = null
  if (alive(state.server)) {
    const exited = new Promise(resolve => state.server.once('exit', resolve))
    killGroup(state.server.pid, 'SIGTERM')
    await Promise.race([exited, sleep(10000)])
  }
  cleanupSync()
}

const bootServer = async () => {
  state.tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'void-client-smoke-'))
  const dataDir = path.join(state.tmp, 'data')
  fs.mkdirSync(dataDir, { recursive: true })
  fs.writeFileSync(path.join(state.tmp, 'pm2-disabled'), '')
  const port = await pickPort()
  log(`booting a throwaway production server on port ${port}`)
  // cwd is the temp dir so a local .env is never read; detached gives it a process group to kill
  state.server = spawn(process.execPath, [path.join(ROOT, 'server', 'index.js')], {
    cwd: state.tmp,
    env: serverEnv(state.tmp, port),
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true
  })
  const collect = chunk => state.serverLog.push(...chunk.toString().split('\n').filter(Boolean))
  state.server.stdout.on('data', collect)
  state.server.stderr.on('data', collect)

  const deadline = Date.now() + HEALTH_TIMEOUT_MS
  while (Date.now() < deadline && alive(state.server)) {
    if ((await request(port, '/health')).status === 200) break
    await sleep(250)
  }
  if (!alive(state.server)) throw new Error(`server exited early (code ${state.server.exitCode})`)
  if ((await request(port, '/health')).status !== 200) throw new Error(`GET /health not 200 within ${HEALTH_TIMEOUT_MS}ms`)
  const keyFile = path.join(dataDir, '.owner-key')
  if (!fs.existsSync(keyFile)) throw new Error('owner key not created in the temp data dir')
  return { port, ownerKey: fs.readFileSync(keyFile, 'utf8').trim() }
}

const loadRoutes = async (port, ownerKey) => {
  const res = await request(port, '/api/plugins', { authorization: `Bearer ${ownerKey}` })
  if (res.status !== 200) throw new Error(`GET /api/plugins returned ${res.status}`)
  // As App.jsx does: loaded plugins with a mount path are the enabled plugin pages
  const plugins = (JSON.parse(res.text).loadedPlugins || []).filter(p => p.mountPath)
  const clientModule = (file) => import(pathToFileURL(path.join(ROOT, 'client/src', file)).href)
  const { NAV_ITEMS } = await clientModule('config/navManifest.js')
  const { paletteEntries } = await clientModule('lib/nav.js')
  const appSource = fs.readFileSync(path.join(ROOT, 'client/src/App.jsx'), 'utf8')
  return discoverRoutes({ appSource, pages: paletteEntries({ items: NAV_ITEMS, plugins }) })
}

// Runs in the page: raw numbers for classifyOverflow and classifyBlank.
/* global document, window, getComputedStyle */
const measure = () => {
  const main = document.querySelector('main')
  const shown = (el) => {
    const rect = el.getBoundingClientRect()
    const style = getComputedStyle(el)
    return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && Number(style.opacity) > 0
  }
  const media = 'img, svg, canvas, video, iframe, input, textarea, select, button'
  return {
    viewportWidth: window.innerWidth,
    documentScrollWidth: document.documentElement.scrollWidth,
    hasMain: Boolean(main),
    mainScrollWidth: main ? main.scrollWidth : null,
    mainClientWidth: main ? main.clientWidth : null,
    textLength: main ? main.innerText.trim().length : 0,
    visibleElements: main ? [...main.querySelectorAll(media)].filter(shown).length : 0
  }
}

const clip = (text) => (text.length > ERROR_TEXT_MAX ? `${text.slice(0, ERROR_TEXT_MAX)}...` : text)

// Identical errors from one visit are folded into one entry with a count.
const fold = (errors) => {
  const byId = new Map()
  for (const e of errors) {
    const id = `${e.type}\u0000${e.text}\u0000${e.url}`
    if (byId.has(id)) byId.get(id).count++
    else byId.set(id, { ...e, count: 1 })
  }
  return [...byId.values()]
}

// One route at one size, in a fresh context (empty cache, so the bytes are a first load).
const visit = async (browser, baseUrl, ownerKey, route, viewport) => {
  const context = await browser.newContext({ viewport: { width: viewport.width, height: viewport.height } })
  await context.addInitScript(k => localStorage.setItem('void-owner-key', k), ownerKey)
  const page = await context.newPage()
  const raw = []
  const sizes = []
  page.on('console', msg => {
    if (msg.type() === 'error') raw.push({ type: 'console', text: clip(msg.text()), url: msg.location().url || '' })
  })
  page.on('pageerror', err => raw.push({ type: 'page', text: clip(err.message), url: '' }))
  page.on('requestfinished', req => sizes.push(req.sizes().then(s => s.responseBodySize + s.responseHeadersSize, () => 0)))

  const started = Date.now()
  const response = await page.goto(baseUrl + route.path, { waitUntil: 'load', timeout: NAV_TIMEOUT_MS })
    .catch(err => { raw.push({ type: 'navigation', text: clip(err.message), url: '' }); return null })
  await sleep(SETTLE_MS)
  const m = await page.evaluate(measure).catch(() => null)
  const bytes = (await Promise.all(sizes)).reduce((a, b) => a + b, 0)
  await context.close()

  const { errors, ignored } = splitErrors(fold(raw))
  return {
    path: route.path,
    source: route.source,
    viewport: viewport.name,
    width: viewport.width,
    height: viewport.height,
    status: response ? response.status() : null,
    errors,
    ignored,
    overflow: m ? classifyOverflow(m) : { overflow: false, by: null, px: 0 },
    blank: m ? classifyBlank(m) : 'no-main',
    bytes,
    requests: sizes.length,
    durationMs: Date.now() - started,
    measurements: m
  }
}

// Visits every route at every size, CONCURRENCY at a time; results keep route then viewport order.
const visitAll = async (browser, baseUrl, ownerKey, routes) => {
  const jobs = routes.flatMap(route => VIEWPORTS.map(viewport => ({ route, viewport })))
  const results = new Array(jobs.length)
  let next = 0
  const worker = async () => {
    while (next < jobs.length) {
      // A server that died mid-run would turn every later visit into connection errors
      if (!alive(state.server)) throw new Error(`server exited during the run (code ${state.server.exitCode}, signal ${state.server.signalCode})`)
      const i = next++
      const { route, viewport } = jobs[i]
      results[i] = await visit(browser, baseUrl, ownerKey, route, viewport)
      const r = results[i]
      const flags = [r.errors.length && `${r.errors.length} error(s)`, r.blank && 'BLANK', r.overflow.overflow && `overflow ${r.overflow.px}px`].filter(Boolean)
      log(`${r.viewport.padEnd(7)} ${r.path}  ${(r.bytes / 1024).toFixed(0)} KiB${flags.length ? `  [${flags.join(', ')}]` : ''}`)
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker))
  return results
}

const printList = (title, items) => {
  if (!items.length) return
  console.log(`\n${title} (${items.length}):`)
  items.forEach(item => console.log(`  - ${item}`))
}

const printDiff = (diff, prevName) => {
  if (!diff) return log('no previous report to compare with')
  log(`compared with ${prevName}`)
  printList('New errors', diff.newErrors.map(e => `${e.key}: ${e.type}: ${e.text}`))
  printList('Newly overflowing', diff.newlyOverflowing)
  printList('Newly blank', diff.newlyBlank)
  printList('First-load bytes grew >10%', diff.bytesGrown.map(g => `${g.key}: ${g.before} -> ${g.after} (+${Math.round(g.growth * 100)}%)`))
  printList('Routes not in the previous report', diff.newRoutes)
  printList('Routes no longer visited', diff.goneRoutes)
}

const run = async () => {
  if (!fs.existsSync(DIST_INDEX)) {
    console.error('smoke:client client/dist is missing: build the client first (npm run build)')
    return 1
  }
  const { port, ownerKey } = await bootServer()
  const baseUrl = `http://127.0.0.1:${port}`
  const routes = await loadRoutes(port, ownerKey)
  log(`${routes.length} routes (${routes.filter(r => r.source === 'plugin').length} from plugins) x ${VIEWPORTS.length} viewports`)

  const { chromium } = require('playwright')
  state.browser = await chromium.launch({ channel: 'chrome', headless: true })
  const results = await visitAll(state.browser, baseUrl, ownerKey, routes)

  const createdAt = new Date()
  const report = { createdAt: createdAt.toISOString(), strict, viewports: VIEWPORTS, routes, results }
  fs.mkdirSync(REPORT_DIR, { recursive: true })
  const name = reportFileName(createdAt)
  const prevName = previousReportName(fs.readdirSync(REPORT_DIR), name)
  const prev = prevName ? JSON.parse(fs.readFileSync(path.join(REPORT_DIR, prevName), 'utf8')) : null
  const diff = diffReports(prev, report)
  report.diff = diff
  const outcome = verdict(report, diff, { strict })
  report.verdict = outcome
  fs.writeFileSync(path.join(REPORT_DIR, name), `${JSON.stringify(report, null, 2)}\n`)

  const ignored = results.reduce((n, r) => n + r.ignored.length, 0)
  log(`report: ${path.relative(ROOT, path.join(REPORT_DIR, name))} (${ignored} allowlisted dead-backend error(s) ignored)`)
  printDiff(diff, prevName)
  printList('Warnings', outcome.warnings)
  printList('Failures', outcome.failures)
  log(outcome.ok ? 'PASS' : 'FAIL')
  return outcome.ok ? 0 : 1
}

const onSignal = (signal) => {
  state.interrupted = true
  log(`${signal}: stopping the server`)
  cleanup().finally(() => process.exit(130))
}
process.once('SIGINT', onSignal)
process.once('SIGTERM', onSignal)
process.on('exit', cleanupSync)

run()
  .catch(err => {
    if (state.interrupted) return 130
    console.error(`smoke:client FAIL - ${err.message}`)
    console.error(`--- last ${LOG_TAIL_LINES} server log lines ---`)
    state.serverLog.slice(-LOG_TAIL_LINES).forEach(line => console.error(line))
    return 1
  })
  .then(async code => {
    if (state.interrupted) return
    await cleanup()
    process.exit(code)
  })
