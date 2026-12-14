// The answers to the federation requests every participant serves, as { status, body } for any HTTP
// framework: the package's own routes and void-server's Express routes both call these, so the wire
// format has one definition. Paths are under /api/federation.
'use strict'

const { NODE_ID, generateNodeId } = require('./dht/routing')
const { VERIFY_PROTOCOL, isChallengeField, answerChallenge } = require('./verification')

const ok = (body) => ({ status: 200, body: { success: true, ...body } })
const fail = (status, error) => ({ status, body: { success: false, error } })

const nodeIdMatches = (nodeId, publicKey) =>
  typeof nodeId === 'string' && typeof publicKey === 'string' && generateNodeId(publicKey) === nodeId.toLowerCase()

/**
 * The public manifest (GET /manifest answers { success, manifest }).
 * @param {object} fields
 * @param {{serverId: string, publicKey: string, customName?: string}} fields.identity
 */
function buildManifest({ identity, version, capabilities = [], plugins = [], uptime = process.uptime() }) {
  const manifest = {
    serverId: identity.serverId,
    publicKey: identity.publicKey,
    version,
    capabilities,
    plugins,
    uptime,
    timestamp: new Date().toISOString()
  }
  if (identity.customName) manifest.customName = identity.customName
  return manifest
}

/** POST /ping: who answers, with the public key a DHT node ID is derived from. Records nothing. */
const pingResponse = ({ identity, capabilities = [] }) => ok({
  serverId: identity.serverId,
  publicKey: identity.publicKey,
  capabilities,
  timestamp: new Date().toISOString(),
  uptime: process.uptime()
})

/** GET /identity: public identity only */
const identityResponse = ({ identity }) => ok({
  serverId: identity.serverId,
  publicKey: identity.publicKey,
  customName: identity.customName || null,
  createdAt: identity.createdAt
})

/**
 * POST /verify/respond: prove this server's key to a server verifying it, by signing its challenge
 * together with both server IDs. Changes no trust.
 * @param {{identity: object, answer?: (challenge: string, verifierId: string) => string}|(() => object)} self -
 *   or a function returning it, called only for a request that passed the checks
 */
function verifyRespond(self, body) {
  const { challenge, serverId } = body || {}
  if (!isChallengeField(challenge) || !isChallengeField(serverId)) {
    return fail(400, 'challenge and serverId (the verifying server) required')
  }
  const { identity, answer = (c, verifierId) => answerChallenge(identity, c, verifierId) } = typeof self === 'function' ? self() : self
  return ok({
    protocol: VERIFY_PROTOCOL,
    response: answer(challenge, serverId),
    serverId: identity.serverId,
    publicKey: identity.publicKey
  })
}

// The DHT handlers take the Dht, or a function returning it that is called only once the request has
// passed the checks that need no Dht (a host that starts its DHT on first use starts it only then).
// `checkEndpoint` defaults to the Dht's own check.
const resolver = (dhtOrGetter) => {
  let dht = typeof dhtOrGetter === 'function' ? null : dhtOrGetter
  return () => (dht ||= dhtOrGetter())
}
const endpointChecker = (getDht, checkEndpoint) => checkEndpoint || ((endpoint) => getDht().checkEndpoint(endpoint))

// Checks shared by announce and peer-push once the required fields are there
function checkAnnouncement(getDht, body, { requireSigned, label, checkEndpoint }) {
  const endpointCheck = endpointChecker(getDht, checkEndpoint)(body.endpoint)
  if (!endpointCheck.ok) return fail(400, endpointCheck.reason)

  if (!nodeIdMatches(body.nodeId, body.publicKey)) return fail(400, 'nodeId does not match publicKey')

  if (body.signature || requireSigned) {
    if (!body.signature) return fail(400, 'Signed announcement required')
    const dht = getDht()
    const verification = dht.verifySignedAnnouncement(body)
    if (!verification.valid) {
      dht.log(`❌ DHT ${label} rejected: ${verification.error}`)
      return fail(400, verification.error)
    }
  }
  return null
}

/**
 * POST /dht/announce with a body: a node's announcement of itself. Signed unless `requireSigned` is
 * false; a valid one enters the routing table and is pushed on to the other known nodes.
 * @param {import('./dht/dht').Dht|(() => import('./dht/dht').Dht)} dht
 * @param {object} body
 * @param {{requireSigned?: boolean, checkEndpoint?: Function}} [options]
 */
function announce(dht, body, { requireSigned = true, checkEndpoint } = {}) {
  const { nodeId, endpoint, publicKey } = body || {}
  if (!nodeId) return fail(400, 'nodeId required')
  if (!endpoint || !publicKey) return fail(400, 'endpoint and publicKey required')

  const getDht = resolver(dht)
  const refused = checkAnnouncement(getDht, body, { requireSigned, label: 'announce', checkEndpoint })
  if (refused) return refused

  return ok({ added: getDht().handleAnnounce(body, { signed: Boolean(body.signature) }), nodeId: getDht().nodeId })
}

/** POST /dht/peer-push: another node passing on a node's announcement. Arguments as for announce(). */
function peerPush(dht, body, { requireSigned = true, checkEndpoint } = {}) {
  const { nodeId, endpoint, publicKey, serverId } = body || {}
  if (!nodeId || !endpoint || !publicKey || !serverId) {
    return fail(400, 'nodeId, endpoint, publicKey, and serverId required')
  }

  const getDht = resolver(dht)
  const refused = checkAnnouncement(getDht, body, { requireSigned, label: 'peer-push', checkEndpoint })
  if (refused) return refused

  return ok({ added: getDht().handlePeerPush(body, { signed: Boolean(body.signature) }) })
}

/** POST /dht/find-node: the K closest nodes to a target ID. The requester may name itself (unsigned). */
function findNode(dht, body, { checkEndpoint } = {}) {
  const { targetId, fromNodeId, fromEndpoint, fromPublicKey, fromServerId } = body || {}

  if (!targetId) return fail(400, 'targetId required')
  if (typeof targetId !== 'string' || !NODE_ID.test(targetId)) return fail(400, 'targetId must be a 64-character hex node ID')

  const getDht = resolver(dht)
  if (fromEndpoint) {
    const endpointCheck = endpointChecker(getDht, checkEndpoint)(fromEndpoint)
    if (!endpointCheck.ok) return fail(400, endpointCheck.reason)
  }

  if (fromNodeId && fromPublicKey && !nodeIdMatches(fromNodeId, fromPublicKey)) {
    return fail(400, 'fromNodeId does not match fromPublicKey')
  }

  return ok({ nodes: getDht().handleFindNode(targetId.toLowerCase(), fromNodeId, fromEndpoint, fromPublicKey, fromServerId) })
}

module.exports = {
  buildManifest,
  pingResponse,
  identityResponse,
  verifyRespond,
  announce,
  peerPush,
  findNode
}
