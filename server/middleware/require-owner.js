// Owner guard: a request is the owner's when it carries the owner key (or ADMIN_TOKEN for scripts),
// or a device session token issued by owner-password login.
// Loopback alone is not enough: the dev proxy and Docker make the peer address unreliable.
const { verifyKey, safeEqual } = require('../services/owner-key-service')
const ownerPassword = require('../services/owner-password-service')
const { OWNER_ROOM } = require('../utils/broadcast')
const { isLoopbackClient, isLoopbackHost, parseTrustProxy } = require('./locality')

const extractToken = (req) => {
  const match = /^Bearer\s+(\S+)\s*$/i.exec(req.headers?.authorization || '')
  return match ? match[1] : null
}

// The bearer token is ADMIN_TOKEN (when set), compared in constant time.
const hasAdminToken = (req) => {
  const adminToken = process.env.ADMIN_TOKEN
  return Boolean(adminToken) && safeEqual(extractToken(req), adminToken)
}

// The root credentials: the owner key itself, or ADMIN_TOKEN. Only these may rotate the key.
const isKeyHolder = (req) => verifyKey(extractToken(req)) || hasAdminToken(req)

// The password-login session behind this request's bearer token, or null.
const ownerSession = (req) => ownerPassword.verifySession(extractToken(req))

const isOwner = (req) => isKeyHolder(req) || ownerSession(req) !== null

const requireOwner = (req, res, next) => {
  if (isOwner(req)) return next()
  res.status(401).json({ success: false, error: 'Owner key required' })
}

// socket.io middleware: sockets presenting the owner key or a device session join the owner room;
// others connect as guests. sessionId lets a revoked session's sockets be dropped.
const authenticateOwnerSocket = (socket, next) => {
  const credential = socket.handshake.auth?.key
  const session = verifyKey(credential) ? null : ownerPassword.verifySession(credential)
  if (verifyKey(credential) || session) {
    socket.data.owner = true
    socket.data.sessionId = session?.id ?? null
    socket.join(OWNER_ROOM)
  }
  next()
}

module.exports = {
  requireOwner,
  isOwner,
  isKeyHolder,
  ownerSession,
  hasAdminToken,
  extractToken,
  // Locality helpers live in ./locality; re-exported under their earlier names
  isLoopback: isLoopbackClient,
  isLoopbackHost,
  parseTrustProxy,
  authenticateOwnerSocket
}
