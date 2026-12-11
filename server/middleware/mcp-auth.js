// Access to the MCP endpoint (/api/mcp) over HTTP. MCP clients do not hold the owner key; they present the
// MCP key from data/mcp/.key. A request passes only when all of these hold:
//  - the socket peer is loopback (req.socket.remoteAddress, never req.ip or X-Forwarded-For), every
//    X-Forwarded-For hop is loopback, Host names this machine and an Origin, if sent, does too;
//  - MCP is enabled in data/mcp/config.json;
//  - Authorization is "Bearer <MCP key>" (constant-time compare).
// owner-gate.js sends /api/mcp here instead of to requireOwner, and routes/mcp.js checks again.
const { rateLimit } = require('express-rate-limit')
const { isLocalRequest } = require('./access')
const { extractToken } = require('./require-owner')
const defaultStore = require('../services/mcp/store')
const { sendRpcError: rpcError } = require('../services/mcp/server')

const RATE_WINDOW_MS = 60 * 1000
const RATE_LIMIT = 300

// null when the request may use MCP, else { status, error }.
const checkMcpAccess = (req, store = defaultStore) => {
  const local = isLocalRequest({
    address: req.socket?.remoteAddress,
    forwardedFor: req.headers?.['x-forwarded-for'],
    host: req.headers?.host,
    origin: req.headers?.origin
  })
  if (!local) return { status: 403, error: 'MCP over HTTP is only available from this machine' }
  if (!store.readConfigSync().enabled) return { status: 403, error: 'MCP is disabled; enable it in Settings › General › MCP' }
  if (!store.verifyKey(extractToken(req))) return { status: 401, error: 'MCP key required (Authorization: Bearer <key>)' }
  return null
}

const requireMcpAccess = (store = defaultStore) => (req, res, next) => {
  const denied = checkMcpAccess(req, store)
  if (!denied) return next()
  if (denied.status === 401) res.set('WWW-Authenticate', 'Bearer realm="void-server-mcp"')
  return rpcError(res, denied.status, denied.error)
}

// Rate limit (every attempt counts, failed ones included), then the access check. Only loopback callers can
// pass, so all of them share one bucket.
const createMcpGuard = ({ store = defaultStore, limit = RATE_LIMIT, windowMs = RATE_WINDOW_MS } = {}) => {
  const limiter = rateLimit({
    windowMs,
    limit,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: () => 'mcp',
    validate: { xForwardedForHeader: false },
    handler: (req, res) => rpcError(res, 429, 'Too many MCP requests; slow down')
  })
  const check = requireMcpAccess(store)
  return (req, res, next) => limiter(req, res, (err) => (err ? next(err) : check(req, res, next)))
}

module.exports = { checkMcpAccess, requireMcpAccess, createMcpGuard, mcpGuard: createMcpGuard() }
