// One server log line per API write once it is answered: method, path, status and duration, in the
// server log format (docs/STYLE-GUIDE.md): "✅ POST /api/backup/run 200 1204ms", ⚠️ for a 4xx, ❌ for a 5xx.
// - Only /api/* and /wallet/* are logged. Reads (GET, HEAD, OPTIONS) are not: they are most of every
//   page load and every poll (useVisibleRefetch views, the walkthrough session poll), so logging them
//   would flood the live log view. A read that throws is still logged by middleware/error-handler.js.
// - Writes that machines send in bulk are skipped too (SKIP below).
// - The line holds the path only: never the query string, the body or a header, and the path is
//   scrubbed of secret shapes (lib/scrub.js).
const { scrub } = require('../lib/scrub')

const LOGGED_PREFIXES = ['/api/', '/wallet/']
const READS = new Set(['GET', 'HEAD', 'OPTIONS'])
const MAX_PATH = 200

// [method, path pattern, why]
const SKIP = [
  ['POST', /^\/api\/client-errors\/?$/, 'browser error reports; the route logs its own failures'],
  ['POST', /^\/api\/walkthroughs\/sessions\/[^/]+\/progress\/?$/, 'one per step while a walkthrough stream runs'],
  ['POST', /^\/api\/mcp\/?$/, 'MCP tool calls from coding agents']
]

const pathOf = (url) => url.split('?')[0]

const shouldLog = (method, path) =>
  !READS.has(method) &&
  LOGGED_PREFIXES.some(prefix => path.startsWith(prefix)) &&
  !SKIP.some(([m, pattern]) => m === method && pattern.test(path))

const iconFor = (status) => (status >= 500 ? '❌' : status >= 400 ? '⚠️' : '✅')

const formatLine = ({ method, path, status, ms }) => {
  const shown = scrub(path.length > MAX_PATH ? `${path.slice(0, MAX_PATH)}...` : path)
  return `${iconFor(status)} ${method} ${shown} ${status} ${Math.round(ms)}ms`
}

// log and now are injectable for tests; log is looked up per call so index.js's console capture applies.
const createRequestLog = ({ log = (line) => console.log(line), now = () => performance.now() } = {}) =>
  (req, res, next) => {
    const path = pathOf(req.originalUrl || req.url || '')
    if (!shouldLog(req.method, path)) return next()
    const started = now()
    res.once('finish', () => log(formatLine({ method: req.method, path, status: res.statusCode, ms: now() - started })))
    next()
  }

const requestLog = createRequestLog()

module.exports = { requestLog, createRequestLog, shouldLog, formatLine }
