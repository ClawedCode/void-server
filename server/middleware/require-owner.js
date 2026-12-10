// Owner guard: a request is the owner's when it carries the owner key (or ADMIN_TOKEN for scripts).
// Loopback alone is not enough: the dev proxy and Docker make the peer address unreliable.
const { verifyKey, safeEqual } = require('../services/owner-key-service')
const { OWNER_ROOM } = require('../utils/broadcast')

const LOOPBACK = /^(127(\.\d{1,3}){3}|::1|::ffff:127(\.\d{1,3}){3})$/

// Only trust req.ip (which Express derives from X-Forwarded-For) when TRUST_PROXY opts in.
const isLoopback = (req) => {
  const addr = process.env.TRUST_PROXY ? req.ip : req.socket?.remoteAddress
  return LOOPBACK.test(addr || '')
}

const extractToken = (req) => {
  const match = /^Bearer\s+(\S+)\s*$/i.exec(req.headers?.authorization || '')
  return match ? match[1] : null
}

const isOwner = (req) => {
  const token = extractToken(req)
  const adminToken = process.env.ADMIN_TOKEN
  return verifyKey(token) || (Boolean(adminToken) && safeEqual(token, adminToken))
}

const requireOwner = (req, res, next) => {
  if (isOwner(req)) return next()
  res.status(401).json({ success: false, error: 'Owner key required' })
}

// socket.io middleware: sockets presenting the owner key join the owner room; others connect as guests.
const authenticateOwnerSocket = (socket, next) => {
  if (verifyKey(socket.handshake.auth?.key)) {
    socket.data.owner = true
    socket.join(OWNER_ROOM)
  }
  next()
}

module.exports = { requireOwner, isOwner, isLoopback, extractToken, authenticateOwnerSocket }
