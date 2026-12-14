// The federation routes a bootstrap node serves, as one connect-style handler (req, res, next) with no
// framework dependency. Mount it at /api/federation: other servers call these paths there.
//
//   GET  /manifest             public manifest
//   GET  /identity             server ID, public key, display name
//   POST /ping                 who answers (with the public key a node ID is derived from)
//   POST /verify/respond       sign a verifying server's challenge
//   GET  /peers                the nodes this node knows (what a relay-mode void-server reads)
//   GET  /dht/status           routing table summary
//   GET  /dht/nodes            the routing table
//   GET  /dht/bootstrap-nodes  the bootstrap list
//   POST /dht/announce         a node's signed announcement of itself
//   POST /dht/peer-push        a signed announcement passed on by another node
//   POST /dht/find-node        the closest nodes to a target ID
'use strict'

const protocol = require('./protocol')

const MAX_BODY_BYTES = 64 * 1024

const sendJson = (res, status, body) => {
  const text = JSON.stringify(body)
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Content-Length', Buffer.byteLength(text))
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.end(text)
}

class BodyError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

// The JSON body: req.body when a framework parsed it already, otherwise read here (at most 64 KiB)
async function readBody(req) {
  if (req.body !== undefined && req.body !== null && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) return req.body
  if (Number(req.headers['content-length']) > MAX_BODY_BYTES) throw new BodyError(413, 'Request body too large')
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_BODY_BYTES) throw new BodyError(413, 'Request body too large')
    chunks.push(chunk)
  }
  const text = Buffer.concat(chunks).toString('utf8').trim()
  if (!text) return {}
  try {
    const value = JSON.parse(text)
    if (value && typeof value === 'object' && !Array.isArray(value)) return value
  } catch {
    // answered below
  }
  throw new BodyError(400, 'Request body must be a JSON object')
}

/**
 * A fixed-window limit per client address: { allow(address) => boolean, size }. Every window is as
 * long as the next, so the table, kept in the order windows began, has the expired ones at its front:
 * each call drops those (each entry is dropped once, so no call scans the table). At most `maxEntries`
 * addresses are tracked; a new one past that takes the place of the oldest.
 */
function createRateLimiter({ windowMs = 60000, max = 120, maxEntries = 10000 } = {}) {
  const hits = new Map() // address -> { count, resetAt }, oldest window first
  return {
    allow(address) {
      const now = Date.now()
      for (const [key, entry] of hits) {
        if (entry.resetAt > now) break
        hits.delete(key)
      }
      const entry = hits.get(address)
      if (entry?.resetAt > now) return ++entry.count <= max
      hits.delete(address) // an expired window left behind by a clock that stepped back
      if (hits.size >= maxEntries) hits.delete(hits.keys().next().value)
      hits.set(address, { count: 1, resetAt: now + windowMs })
      return true
    },
    get size() { return hits.size }
  }
}

/**
 * @param {object} federation - What createFederationBootstrap builds: { dht, identity (with the secret key), manifest() }
 * @param {object} [options]
 * @param {{windowMs?: number, max?: number, maxEntries?: number}|false} [options.rateLimit] - Per client address; false for none
 * @param {boolean} [options.requireSignedAnnouncements] - Default true
 * @param {(err: Error) => void} [options.onError] - A route failed unexpectedly (it answered 500)
 */
function createRoutes(federation, { rateLimit = {}, requireSignedAnnouncements = true, onError = () => {} } = {}) {
  const limiter = rateLimit === false ? null : createRateLimiter(rateLimit)
  const { dht } = federation
  const self = () => ({ identity: federation.identity, capabilities: dht.getCapabilities() })

  const routes = {
    'GET /manifest': () => ({ status: 200, body: { success: true, manifest: federation.manifest() } }),
    'GET /identity': () => protocol.identityResponse(self()),
    'POST /ping': () => protocol.pingResponse(self()),
    'POST /verify/respond': (body) => protocol.verifyRespond(self(), body),
    'GET /peers': () => {
      const peers = dht.getNodes().map(({ serverId, publicKey, endpoint, lastSeen }) => ({ serverId, publicKey, endpoint, lastSeen }))
      return { status: 200, body: { success: true, count: peers.length, peers } }
    },
    'GET /dht/status': () => ({ status: 200, body: { success: true, enabled: true, mode: 'dht', ...dht.getStatus() } }),
    'GET /dht/nodes': () => {
      const nodes = dht.getNodes()
      return { status: 200, body: { success: true, enabled: true, count: nodes.length, nodes } }
    },
    'GET /dht/bootstrap-nodes': () => ({ status: 200, body: { success: true, bootstrapNodes: dht.readBootstrapNodes() } }),
    'POST /dht/announce': (body) => protocol.announce(dht, body, { requireSigned: requireSignedAnnouncements }),
    'POST /dht/peer-push': (body) => protocol.peerPush(dht, body, { requireSigned: requireSignedAnnouncements }),
    'POST /dht/find-node': (body) => protocol.findNode(dht, body)
  }

  async function handle(req, res, next) {
    const pathname = new URL(req.url, 'http://localhost').pathname.replace(/\/+$/, '') || '/'
    const route = routes[`${req.method} ${pathname}`]
    if (!route) {
      if (typeof next === 'function') return next()
      return sendJson(res, 404, { success: false, error: 'Not found' })
    }

    // req.ip is Express's client address (it honours the app's trust proxy setting); else the socket's
    if (limiter && !limiter.allow(req.ip || req.socket?.remoteAddress || 'unknown')) {
      return sendJson(res, 429, { success: false, error: 'Too many requests' })
    }

    const body = req.method === 'POST' ? await readBody(req).catch(err => err) : undefined
    if (body instanceof BodyError) return sendJson(res, body.status, { success: false, error: body.message })
    if (body instanceof Error) return sendJson(res, 400, { success: false, error: 'Could not read the request body' })

    const { status, body: answer } = route(body)
    sendJson(res, status, answer)
  }

  return function federationRoutes(req, res, next) {
    handle(req, res, next).catch(err => {
      onError(err)
      if (!res.headersSent) sendJson(res, 500, { success: false, error: 'Internal error' })
    })
  }
}

module.exports = { createRoutes, createRateLimiter, MAX_BODY_BYTES }
