// Owner guard: a request is the owner's when it carries the owner key (or ADMIN_TOKEN for scripts),
// or a device session token issued by owner-password login.
// Loopback alone is not enough: the dev proxy and Docker make the peer address unreliable.
const { verifyKey, safeEqual } = require('../services/owner-key-service')
const ownerPassword = require('../services/owner-password-service')
const { OWNER_ROOM } = require('../utils/broadcast')

const LOOPBACK = /^(127(\.\d{1,3}){3}|::1|::ffff:127(\.\d{1,3}){3})$/
const LOOPBACK_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?$/i

// Bare address in 127.0.0.0/8, ::1 or IPv4-mapped 127.0.0.0/8.
const isLoopbackAddress = (ip) => typeof ip === 'string' && LOOPBACK.test(ip)

// TRUST_PROXY -> Express 'trust proxy' setting, or false when proxies are not trusted.
// Safe values: an address list such as "loopback" (trusts only a proxy on this machine).
// A hop count ("1") is only safe when the port is reachable solely through that proxy.
// "true" is refused: it trusts the left-most, client-controlled X-Forwarded-For entry.
const parseTrustProxy = (value) => {
  const raw = (value ?? '').trim()
  if (raw === '' || /^(false|0)$/i.test(raw)) return false
  if (/^true$/i.test(raw)) {
    throw new Error('TRUST_PROXY=true is unsafe (client-controlled X-Forwarded-For); use "loopback", an address list, or a hop count')
  }
  return /^\d+$/.test(raw) ? Number(raw) : raw
}

// Bare IP from a forwarding-header entry: strips quotes, [v6] brackets and :port.
const normalizeAddress = (entry) => {
  const value = entry.trim().replace(/^"|"$/g, '')
  const bracketed = /^\[([^\]]+)\]/.exec(value)
  if (bracketed) return bracketed[1]
  return /^\d{1,3}(\.\d{1,3}){3}:\d+$/.test(value) ? value.split(':')[0] : value
}

// Every client address a proxy reported via X-Forwarded-For, Forwarded (for=) or X-Real-IP.
const forwardedAddresses = (headers = {}) => {
  const list = (name) => [].concat(headers[name] ?? []).join(',')
  const xff = list('x-forwarded-for').split(',')
  const forwarded = [...list('forwarded').matchAll(/for=("[^"]*"|[^;,\s]+)/gi)].map(m => m[1])
  const realIp = list('x-real-ip').split(',')
  return [...xff, ...forwarded, ...realIp].filter(a => a.trim()).map(normalizeAddress)
}

// With TRUST_PROXY, Express derives req.ip from the trusted proxy chain. Without it, the peer
// must be loopback and any proxy-reported client must be loopback too: a same-host proxy
// (Vite dev server, nginx) otherwise makes every LAN client look local.
const isLoopback = (req) => {
  if (parseTrustProxy(process.env.TRUST_PROXY) !== false) return isLoopbackAddress(req.ip)
  if (!isLoopbackAddress(req.socket?.remoteAddress)) return false
  return forwardedAddresses(req.headers).every(isLoopbackAddress)
}

// Host must name this machine; blocks DNS-rebinding pages that reach 127.0.0.1 same-origin.
// Reads the raw header: req.hostname would honor X-Forwarded-Host under trust proxy.
const isLoopbackHost = (req) => LOOPBACK_HOST.test(req.headers?.host || '')

const extractToken = (req) => {
  const match = /^Bearer\s+(\S+)\s*$/i.exec(req.headers?.authorization || '')
  return match ? match[1] : null
}

// The root credentials: the owner key itself, or ADMIN_TOKEN. Only these may rotate the key.
const isKeyHolder = (req) => {
  const token = extractToken(req)
  const adminToken = process.env.ADMIN_TOKEN
  return verifyKey(token) || (Boolean(adminToken) && safeEqual(token, adminToken))
}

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
  isLoopback,
  isLoopbackAddress,
  isLoopbackHost,
  extractToken,
  parseTrustProxy,
  authenticateOwnerSocket
}
