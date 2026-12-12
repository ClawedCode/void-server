// The `METHOD /path  summary` lines in the header comments of server/routes/*.js name routes that exist.
// Boots the real server (throwaway data dir, offline services, PM2 off) and checks every documented
// route against its live route graph (GET /api/system/routes). Core routes without a header line are
// reported as a diagnostic list, not a failure.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { spawn } = require('child_process')
const { ROOT, freePort, getStatus, buildEnv, exitOf, withTimeout, sleep } = require('../../scripts/smoke-boot')
const { loadRouteDocs, routeKey } = require('../../server/lib/route-docs')

const BOOT_TIMEOUT_MS = 30000

// Full mode (not lite), every outside service unreachable, PM2 pointed at a file so it never starts.
const serverEnv = (tmp, port) => {
  const { VOID_LITE_MODE: _lite, ...env } = buildEnv(tmp, port)
  const pm2Off = path.join(tmp, 'pm2-off')
  fs.writeFileSync(pm2Off, '')
  return {
    ...env,
    CONTENT_DIR: path.join(tmp, 'content'),
    FEDERATION_MODE: 'none',
    PM2_HOME: pm2Off,
    NEO4J_URI: 'bolt://127.0.0.1:9',
    IPFS_API_URL: 'http://127.0.0.1:9',
    OLLAMA_URL: 'http://127.0.0.1:9/v1'
  }
}

// The live route graph of a freshly booted server
const liveRoutes = async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'route-docs-'))
  const port = await freePort()
  const log = []
  const child = spawn(process.execPath, [path.join(ROOT, 'server', 'index.js')], {
    cwd: tmp,
    env: serverEnv(tmp, port),
    stdio: ['ignore', 'pipe', 'pipe']
  })
  child.stdout.on('data', chunk => log.push(chunk.toString()))
  child.stderr.on('data', chunk => log.push(chunk.toString()))
  const exited = exitOf(child)
  t.after(async () => {
    child.kill('SIGTERM')
    if (!(await withTimeout(exited, 15000))) child.kill('SIGKILL')
    fs.rmSync(tmp, { recursive: true, force: true })
  })

  const deadline = Date.now() + BOOT_TIMEOUT_MS
  while (child.exitCode === null && Date.now() < deadline && (await getStatus(port)) !== 200) await sleep(200)
  assert.equal(await getStatus(port), 200, `server did not come up:\n${log.join('').slice(-4000)}`)

  const key = fs.readFileSync(path.join(tmp, 'data', '.owner-key'), 'utf8').trim()
  const res = await fetch(`http://127.0.0.1:${port}/api/system/routes`, { headers: { authorization: `Bearer ${key}` } })
  assert.equal(res.status, 200)
  return (await res.json()).routes
}

test('every route named in a route file header comment exists', async (t) => {
  const routes = await liveRoutes(t)
  const docs = loadRouteDocs()
  assert.ok(docs.length > 50, `expected the route headers to document many routes, found ${docs.length}`)

  const live = new Set(routes.map(r => routeKey(r.method, r.path)))
  const missing = docs.filter(d => !live.has(routeKey(d.method, d.path)))
  assert.deepEqual(missing.map(d => `${d.file}: ${d.method} ${d.path}`), [], 'header comments name routes that do not exist')

  const documented = new Set(docs.map(d => routeKey(d.method, d.path)))
  const undocumented = routes.filter(r => r.source === 'core' && !documented.has(routeKey(r.method, r.path)))
  const byPrefix = {}
  for (const r of undocumented) {
    const prefix = r.path.split('/').slice(0, 3).join('/')
    byPrefix[prefix] = (byPrefix[prefix] || 0) + 1
  }
  t.diagnostic(`warning: ${undocumented.length} core routes have no header line (listed plainly in the API explorer): ` +
    Object.entries(byPrefix).map(([prefix, n]) => `${prefix} ${n}`).join(', '))

  // The graph labels documented routes with their summary
  const summarized = routes.find(r => r.method === 'GET' && r.path === '/api/system/routes')
  assert.ok(summarized?.summary, 'GET /api/system/routes carries its header summary')
})
