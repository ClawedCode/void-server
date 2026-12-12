// Deny-by-default owner gate for every API surface (/api/* and the wallet API under /wallet/api/*),
// reads and writes. (/wallet itself is also a client page, so only its /api subtree is gated.)
// Mounted before all routes, so new core and plugin routes are owner-only unless listed here.
// Pages, static assets and /health are not API paths and stay open.
const { requireOwner } = require('./require-owner')
const { mcpGuard } = require('./mcp-auth')

// [methods or '*', pattern] matched against the lower-cased path (Express routing is case-insensitive,
// so the gate must be too).
const PUBLIC_ROUTES = [
  // Owner sign-in: the key fetch is loopback-only inside the route; verify and login are rate limited.
  ['*', /^\/api\/owner\/(key|verify|login|status)\/?$/],
  // Federation peers call these server-to-server; the federation router has its own auth (FEDERATION_AUTH_MODE).
  ['*', /^\/api\/federation(\/|$)/],
  // Version shown in the sidebar before sign-in.
  [['GET', 'HEAD'], /^\/api\/version\/?$/]
]

// The MCP endpoint is not public: it demands a different credential. MCP clients present the MCP key
// (data/mcp/.key), checked with the loopback, enabled and rate-limit rules in middleware/mcp-auth.js; the
// owner key does not open it, and the MCP key opens nothing else. Only the endpoint itself: the settings
// below it (/api/mcp/config, /api/mcp/key/rotate) stay owner-only.
const MCP_ENDPOINT = /^\/api\/mcp\/?$/

const isApiPath = (p) => p === '/api' || p.startsWith('/api/') || p === '/wallet/api' || p.startsWith('/wallet/api/')

const isPublicRoute = (method, routePath) => {
  const p = String(routePath).toLowerCase()
  return PUBLIC_ROUTES.some(([methods, pattern]) =>
    (methods === '*' || methods.includes(method)) && pattern.test(p))
}

const ownerGate = (req, res, next) => {
  const p = req.path.toLowerCase()
  if (!isApiPath(p) || req.method === 'OPTIONS' || isPublicRoute(req.method, p)) return next()
  if (MCP_ENDPOINT.test(p)) return mcpGuard(req, res, next)
  return requireOwner(req, res, next)
}

module.exports = { ownerGate, isPublicRoute, isApiPath, PUBLIC_ROUTES, MCP_ENDPOINT }
