// @clawedcode/federation-bootstrap: take part in the void federation's DHT from any Node.js server.
//
//   const { createFederationBootstrap } = require('@clawedcode/federation-bootstrap')
//   const federation = createFederationBootstrap({ dataDir: './data/federation', publicUrl: 'https://node.example' })
//   app.use('/api/federation', federation.routes)
//   federation.start()
'use strict'

const path = require('path')
const { EventEmitter } = require('events')
const identityLib = require('./identity')
const verification = require('./verification')
const endpoints = require('./endpoints')
const http = require('./http')
const relay = require('./relay')
const routing = require('./dht/routing')
const dhtLib = require('./dht/dht')
const protocol = require('./protocol')
const { createRoutes, createRateLimiter, MAX_BODY_BYTES } = require('./routes')
const { createBootstrapNodeList, endpointKey } = require('./bootstrap-nodes')
const { version: PACKAGE_VERSION } = require('../package.json')

const FEDERATION_PATH = '/api/federation'

/**
 * A federation participant: identity, DHT node and the routes other servers call.
 *
 * @param {object} options
 * @param {string} options.dataDir - Where identity.json (the signing key, owner-only), dht-state.json and
 *   bootstrap-nodes.json are kept. void-server keeps them in data/federation.
 * @param {string[]} [options.capabilities] - Advertised in the manifest, pings and announcements (default ['dht-bootstrap'])
 * @param {string|null} [options.publicUrl] - The origin other servers reach this one at. Without it the node
 *   answers requests and looks others up, but never announces itself
 * @param {string} [options.version] - Advertised in the manifest (default this package's version)
 * @param {string|null} [options.relayUrl] - The relay hub, the built-in bootstrap node (default the ClawedCode
 *   hub); null for none
 * @param {Array<{endpoint: string, name?: string}>} [options.bootstrapNodes] - More bootstrap nodes, in code
 * @param {boolean} [options.allowPrivateEndpoints] - Accept and contact loopback and private addresses (default false)
 * @param {string[]} [options.endpointAllowlist] - Private hosts or exact origins accepted anyway
 * @param {boolean} [options.requireSignedAnnouncements] - Refuse unsigned announcements (default true)
 * @param {{windowMs?: number, max?: number, maxEntries?: number}|false} [options.rateLimit] - Requests per client address on the routes
 * @param {{log?: Function, error?: Function}} [options.logger] - Silent by default; pass console to see what it does
 */
function createFederationBootstrap(options = {}) {
  const {
    dataDir,
    capabilities = ['dht-bootstrap'],
    publicUrl = null,
    version = PACKAGE_VERSION,
    relayUrl = relay.DEFAULT_RELAY_URL,
    bootstrapNodes = [],
    allowPrivateEndpoints = false,
    endpointAllowlist = [],
    requireSignedAnnouncements = true,
    rateLimit = {},
    logger = {}
  } = options
  if (!dataDir || typeof dataDir !== 'string') throw new TypeError('createFederationBootstrap: dataDir is required')

  const endpointOptions = { allowPrivate: allowPrivateEndpoints, allowlist: endpointAllowlist }
  let endpoint = null
  if (publicUrl) {
    const checked = endpoints.validateEndpoint(publicUrl, { allowPrivate: true })
    if (!checked.ok) throw new TypeError(`createFederationBootstrap: publicUrl ${checked.reason}`)
    endpoint = checked.origin
  }

  const { identity, created } = identityLib.loadOrCreateIdentity(path.join(dataDir, 'identity.json'))
  logger.log?.(`🌐 ${created ? 'Generated new' : 'Loaded'} server identity: ${identity.serverId}`)

  const list = createBootstrapNodeList({ file: path.join(dataDir, 'bootstrap-nodes.json'), relayUrl: () => relayUrl, logger })
  const allBootstrapNodes = () => {
    const known = list.getBootstrapNodes()
    const keys = new Set(known.map(n => endpointKey(n.endpoint)))
    const extra = []
    for (const node of bootstrapNodes) {
      const key = endpointKey(node?.endpoint)
      if (!key || keys.has(key)) continue
      keys.add(key)
      extra.push({ endpoint: node.endpoint, name: node.name || null })
    }
    return [...known, ...extra]
  }

  const events = new EventEmitter()
  const dht = new dhtLib.Dht({
    identity,
    capabilities,
    endpoint,
    endpointOptions,
    stateFile: path.join(dataDir, 'dht-state.json'),
    bootstrapNodes: allBootstrapNodes,
    onEvent: (event, data) => events.emit(event, data),
    onPeer: (peer) => events.emit('peer', peer),
    logger
  })
  dht.nodeId = routing.generateNodeId(identity.publicKey)
  dht.loadState()
  dht.loadBootstrapNodes()

  const manifest = () => protocol.buildManifest({ identity, version, capabilities })
  const routes = createRoutes({ dht, identity, manifest }, {
    rateLimit,
    requireSignedAnnouncements,
    onError: (err) => logger.error?.(err)
  })

  // A request listener for http.createServer: the routes under /api/federation, 404 for anything else
  const listener = (req, res) => {
    const notFound = () => {
      res.statusCode = 404
      res.setHeader('Content-Type', 'application/json; charset=utf-8')
      res.end(JSON.stringify({ success: false, error: 'Not found' }))
    }
    if (req.url !== FEDERATION_PATH && !req.url.startsWith(`${FEDERATION_PATH}/`)) return notFound()
    req.url = req.url.slice(FEDERATION_PATH.length) || '/'
    routes(req, res, notFound)
  }

  let started = false
  return Object.assign(events, {
    /** Public identity: never the secret key */
    identity: Object.freeze({ serverId: identity.serverId, publicKey: identity.publicKey, nodeId: dht.nodeId, createdAt: identity.createdAt }),
    dht,
    routes,
    listener,
    manifest,
    /** Sign a message with this server's key (base58 Ed25519 over JSON.stringify(message)) */
    sign: (message) => identityLib.signMessage(message, identity.secretKey),
    verify: identityLib.verifySignature,
    getBootstrapNodes: allBootstrapNodes,
    /** Persist a custom bootstrap node in bootstrap-nodes.json; false when it is known already or refused */
    addBootstrapNode(nodeEndpoint, name = null) {
      const checked = dht.checkEndpoint(nodeEndpoint)
      if (!checked.ok || !list.addBootstrapNode(checked.origin, name)) return false
      dht.loadBootstrapNodes()
      return true
    },
    bootstrap: () => dht.bootstrap(),
    lookup: (nodeId) => dht.lookupNode(nodeId),
    /** Bootstrap shortly, then refresh the routing table every hour. Timers never keep the process alive. */
    start() {
      if (!started) dht.startRefreshLoop()
      started = true
      return this
    },
    stop() {
      dht.stopRefreshLoop()
      started = false
      return this
    }
  })
}

module.exports = {
  createFederationBootstrap,
  FEDERATION_PATH,
  PACKAGE_VERSION,
  // Identity and signatures
  ...identityLib,
  // Peer verification
  ...verification,
  // Endpoint checks
  ...endpoints,
  // Outbound requests
  ...http,
  // Relay hub protocol
  ...relay,
  // DHT
  ...routing,
  ...dhtLib,
  // Request handlers and routes
  protocol,
  createRoutes,
  createRateLimiter,
  MAX_BODY_BYTES,
  createBootstrapNodeList,
  endpointKey
}
