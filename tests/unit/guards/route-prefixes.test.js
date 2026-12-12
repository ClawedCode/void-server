// Guard: HTTP routes live under the owner-gated API prefixes. server/middleware/owner-gate.js gates
// /api/* and /wallet/api/*; anything registered elsewhere would answer without the owner check.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '../../..')
// Outside the API: the health probe, the client app and its SPA fallback, and the wallet router mount
const NON_API = new Set(["'/health'", "'/'", "'*'", "'/wallet'"])
const REGISTRATION = /\bapp\.(get|post|put|patch|delete|all|use)\(\s*([^,)\s]+)/g

const jsFiles = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
  const full = path.join(dir, entry.name)
  if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : jsFiles(full)
  return entry.name.endsWith('.js') && !entry.name.endsWith('.test.js') ? [full] : []
})

const isApiPath = (arg) => /^['"`]\/(api|wallet\/api)(\/|['"`])/.test(arg) || /apiPath\b/.test(arg)

test('core and bundled-plugin routes register only under the gated API prefixes', () => {
  const files = [...jsFiles(path.join(ROOT, 'server')), ...['mud', 'discord', 'livecode'].flatMap(p => jsFiles(path.join(ROOT, `plugins/void-plugin-${p}/server`)))]
  const offenders = []
  for (const file of files) {
    for (const m of fs.readFileSync(file, 'utf8').matchAll(REGISTRATION)) {
      const arg = m[2]
      // app.use(middleware) without a path is not a route
      if (m[1] === 'use' && !/^['"`]/.test(arg) && !/apiPath\b/.test(arg)) continue
      // Plugin client bundles are static files, public like the core client
      if (m[1] === 'use' && arg === '`${mountPath}/assets`') continue
      // The livecode audience page and OBS overlay: static HTML shells that hold no data
      if (m[1] === 'get' && arg === '`${mountPath}/${page}`' && file.endsWith(path.join('void-plugin-livecode', 'server', 'pages.js'))) continue
      if (isApiPath(arg) || NON_API.has(arg)) continue
      offenders.push(`${path.relative(ROOT, file)}: app.${m[1]}(${arg}`)
    }
  }
  assert.deepEqual(offenders, [])
})

test('the wallet router mounted at /wallet serves only /api routes', () => {
  const text = fs.readFileSync(path.join(ROOT, 'server/routes/wallet.js'), 'utf8')
  const paths = [...text.matchAll(/router\.(get|post|put|patch|delete|all|use)\(\s*(['"`][^'"`]*['"`])/g)].map(m => m[2])
  assert.ok(paths.length > 0)
  assert.deepEqual(paths.filter(p => !/^['"`]\/api\//.test(p)), [])
})
