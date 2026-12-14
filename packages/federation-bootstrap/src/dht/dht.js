// The DHT node: routing table, bootstrap, iterative lookups, signed announcements and the answers to
// other nodes' find-node, announce and peer-push requests.
//
// Everything that touches the world goes through a hook method: identity and signing, the endpoint
// check, outbound requests, state on disk, the bootstrap list, events, logs and what happens when a
// node becomes known. Each hook has a default built from the constructor options; a host that keeps
// these elsewhere (void-server keeps its peers, scheduler and logs) subclasses Dht and overrides them.
'use strict'

const crypto = require('crypto')
const { signMessage, verifySignature } = require('../identity')
const { validateEndpoint, sameEndpoint } = require('../endpoints')
const { requestChecked } = require('../http')
const { isRelayOnly } = require('../relay')
const { readJsonFile, writeJsonFile } = require('../json-file')
const {
  K, ALPHA, REFRESH_INTERVAL, MAX_LOOKUP_ROUNDS, NODE_ID,
  generateNodeId, xorDistance, compareDistance, DHTNode, RoutingTable
} = require('./routing')

// A signed announcement is accepted for this long after it was made, and up to a minute ahead
const ANNOUNCEMENT_TTL_MS = 5 * 60 * 1000
const ANNOUNCEMENT_MAX_SKEW_MS = 60 * 1000
const BOOTSTRAP_DELAY_MS = 5000

/**
 * A node as another server describes it, checked before it may enter the routing table: its ID is the
 * hash of its public key and its endpoint passes `checkEndpoint` (stored as an origin).
 * Returns a DHTNode, or null when the description fails either check.
 */
function describedNode({ nodeId, endpoint, publicKey, serverId } = {}, checkEndpoint) {
  if (typeof nodeId !== 'string' || !NODE_ID.test(nodeId)) return null
  if (typeof publicKey !== 'string' || generateNodeId(publicKey) !== nodeId.toLowerCase()) return null

  const checked = checkEndpoint(endpoint)
  if (!checked.ok) return null

  return new DHTNode(nodeId.toLowerCase(), checked.origin, publicKey, typeof serverId === 'string' ? serverId : undefined)
}

/** The payload a node signs to announce itself, in the key order the signature covers. */
const announcementPayload = ({ nodeId, endpoint, publicKey, serverId, capabilities, timestamp }) =>
  ({ nodeId, endpoint, publicKey, serverId, capabilities, timestamp })

/**
 * Whether `announcement` is its node's own, fresh, signed word: { valid: true } or { valid: false, error }.
 * The node ID must be the hash of the signing key. `verify(payload, signature, publicKey)` defaults to
 * the Ed25519 check.
 */
function verifyAnnouncement(announcement, { now = Date.now(), verify = verifySignature } = {}) {
  const { nodeId, endpoint, publicKey, timestamp, signature } = announcement || {}

  if (!nodeId || !endpoint || !publicKey || !timestamp || !signature) {
    return { valid: false, error: 'Missing required fields for signed announcement' }
  }
  if (typeof nodeId !== 'string' || typeof publicKey !== 'string' || generateNodeId(publicKey) !== nodeId.toLowerCase()) {
    return { valid: false, error: 'nodeId does not match publicKey' }
  }

  const age = now - timestamp
  if (age > ANNOUNCEMENT_TTL_MS) {
    return { valid: false, error: `Announcement expired (age: ${Math.round(age / 1000)}s)` }
  }
  if (age < -ANNOUNCEMENT_MAX_SKEW_MS) {
    return { valid: false, error: 'Announcement timestamp is in the future' }
  }

  if (!verify(announcementPayload(announcement), signature, publicKey)) {
    return { valid: false, error: 'Invalid signature' }
  }
  return { valid: true }
}

const publicNode = (n) => ({ nodeId: n.nodeId, endpoint: n.endpoint, publicKey: n.publicKey, serverId: n.serverId })
const byDistanceTo = (targetId) => (a, b) => compareDistance(xorDistance(a.nodeId, targetId), xorDistance(b.nodeId, targetId))

class Dht {
  /**
   * @param {object} [options] - Defaults for the hooks below
   * @param {{serverId: string, publicKey: string, secretKey: string}} [options.identity]
   * @param {string[]|(() => string[])} [options.capabilities]
   * @param {string|null} [options.endpoint] - This node's public origin; without one it never announces itself
   * @param {{allowPrivate?: boolean, allowlist?: string[]}} [options.endpointOptions] - See validateEndpoint
   * @param {string} [options.stateFile] - Where the routing table is kept (dht-state.json); in memory without one
   * @param {() => Array<{endpoint: string, name?: string}>} [options.bootstrapNodes]
   * @param {(event: string, data: object) => void} [options.onEvent] - 'bootstrap' progress
   * @param {(peer: object) => void} [options.onPeer] - A node became known through bootstrap or an announcement
   * @param {{log?: Function, error?: Function}} [options.logger]
   */
  constructor(options = {}) {
    this.options = options
    this.nodeId = null
    this.routingTable = null
    this.bootstrapNodes = []
    this.refreshTimer = null
    this.bootstrapTimer = null
    this.isBootstrapped = false
  }

  // --- hooks ---------------------------------------------------------------------------------------

  /** { serverId, publicKey, secretKey } of this node */
  getIdentity() { return this.options.identity }

  getCapabilities() {
    const { capabilities = [] } = this.options
    return typeof capabilities === 'function' ? capabilities() : capabilities
  }

  /** This node's public origin, which it announces; null when it has none */
  getLocalEndpoint() { return this.options.endpoint || null }

  sign(payload) { return signMessage(payload, this.getIdentity().secretKey) }

  verify(payload, signature, publicKey) { return verifySignature(payload, signature, publicKey) }

  /** { ok, origin } or { ok: false, reason } for an endpoint another server named (see validateEndpoint) */
  checkEndpoint(endpoint) { return validateEndpoint(endpoint, this.options.endpointOptions) }

  /** One request to another node; resolves { ok, status, data } or { ok: false, error }, never rejects */
  request(endpoint, path, options) {
    if (isRelayOnly(endpoint)) return Promise.resolve({ ok: false, status: 0, error: 'This peer is reachable only through the relay' })
    return requestChecked(this.checkEndpoint(endpoint), path, options)
  }

  readState() { return this.options.stateFile ? readJsonFile(this.options.stateFile) : null }

  writeState(data) { if (this.options.stateFile) writeJsonFile(this.options.stateFile, data) }

  readBootstrapNodes() { return this.options.bootstrapNodes?.() || [] }

  notify(event, data) { this.options.onEvent?.(event, data) }

  log(message) { this.options.logger?.log?.(message) }

  logError(error) { this.options.logger?.error?.(error) }

  /** A bootstrap node of this node's configuration answered with `info` ({ serverId, publicKey, capabilities }) */
  onBootstrapPeer(info, bootstrapNode) {
    this.options.onPeer?.({ ...info, endpoint: bootstrapNode.endpoint, source: 'bootstrap' })
  }

  /** A node announced itself (or was pushed by another), and entered the routing table at `endpoint` */
  onAnnouncedPeer(info, endpoint, { signed }) {
    this.options.onPeer?.({ ...info, endpoint, source: 'announce', signed })
  }

  /** Start the initial bootstrap and the periodic refresh (timers that do not keep the process alive) */
  startRefreshLoop() {
    this.scheduleBootstrap()
    clearInterval(this.refreshTimer)
    this.refreshTimer = setInterval(() => this.refresh().catch(err => this.logError(err)), REFRESH_INTERVAL)
    this.refreshTimer.unref?.()
  }

  /** Stop the refresh loop and any pending initial bootstrap */
  stopRefreshLoop() {
    clearTimeout(this.bootstrapTimer)
    this.bootstrapTimer = null
    clearInterval(this.refreshTimer)
    this.refreshTimer = null
  }

  // --- the node ------------------------------------------------------------------------------------

  /**
   * Derive the node ID from the public key, load the routing table and the bootstrap list and start
   * the refresh loop. Only the first call does anything.
   */
  initialize() {
    if (this.nodeId) return this
    this.nodeId = generateNodeId(this.getIdentity().publicKey)
    this.loadState()
    this.loadBootstrapNodes()
    this.log(`🌐 DHT initialized with node ID: ${this.nodeId.slice(0, 16)}...`)
    this.startRefreshLoop()
    return this
  }

  loadState() {
    const data = this.readState()
    if (data) {
      this.routingTable = RoutingTable.fromJSON(data)
      this.log(`🌐 Loaded DHT state: ${this.routingTable.getNodeCount()} nodes`)
    } else {
      this.routingTable = new RoutingTable(this.nodeId)
    }
  }

  saveState() {
    this.writeState(this.routingTable.toJSON())
  }

  loadBootstrapNodes() {
    this.bootstrapNodes = this.readBootstrapNodes()
    this.log(`🌐 Loaded ${this.bootstrapNodes.length} bootstrap nodes`)
  }

  /** A description another server gave, as a checked DHTNode or null (see describedNode) */
  describeNode(description) {
    return describedNode(description, endpoint => this.checkEndpoint(endpoint))
  }

  /**
   * The one way a node enters the routing table. `description` is what another server said about the
   * node ({nodeId, endpoint, publicKey, serverId}); it must pass describeNode().
   *
   * A node that is not in the table yet is added. A node that is already there is replaced, and so may
   * move to another endpoint, only when `signed`: the description is the node's own announcement and
   * its signature was checked (the node ID is the hash of the signing key, so that is the key on
   * record for the node). An unsigned description of a known node, such as a find-node answer or a
   * requester naming itself, changes nothing.
   * Returns the DHTNode that entered the table, or null.
   */
  learnNode(description, { signed = false } = {}) {
    const node = this.describeNode(description)
    if (!node || node.nodeId === this.nodeId) return null
    if (!signed && this.routingTable.getNode(node.nodeId)) return null
    return this.routingTable.addNode(node) ? node : null
  }

  /** Contact every bootstrap node, look up nodes near this one, then announce this node */
  async bootstrap() {
    if (this.bootstrapNodes.length === 0) {
      this.log('🌐 No bootstrap nodes configured')
      this.notify('bootstrap', { status: 'skipped', message: 'No bootstrap nodes configured' })
      return { success: true, contacted: 0, added: 0 }
    }

    this.log(`🌐 Bootstrapping DHT with ${this.bootstrapNodes.length} nodes...`)
    this.notify('bootstrap', {
      status: 'started',
      message: `Connecting to ${this.bootstrapNodes.length} bootstrap node(s)...`,
      total: this.bootstrapNodes.length
    })

    let contacted = 0
    let added = 0

    for (const bootstrap of this.bootstrapNodes) {
      this.notify('bootstrap', {
        status: 'connecting',
        message: `Connecting to ${bootstrap.name || bootstrap.endpoint}...`,
        current: contacted + 1,
        total: this.bootstrapNodes.length
      })

      const result = await this.pingNode(bootstrap.endpoint).catch(() => null)

      if (result) {
        contacted++

        // The endpoint is this node's configuration and it just answered, so the node's entry is
        // renewed; a node known at another endpoint is not moved here on the answer's word for which
        // key it holds.
        const node = typeof result.publicKey === 'string' && this.describeNode({
          nodeId: generateNodeId(result.publicKey),
          endpoint: bootstrap.endpoint,
          publicKey: result.publicKey,
          serverId: result.serverId
        })
        const known = node && this.routingTable.getNode(node.nodeId)

        if (node && (!known || sameEndpoint(known.endpoint, node.endpoint)) && this.routingTable.addNode(node)) {
          added++

          this.onBootstrapPeer({
            serverId: result.serverId,
            publicKey: result.publicKey,
            capabilities: result.capabilities || ['dht-bootstrap']
          }, bootstrap)

          this.notify('bootstrap', {
            status: 'connected',
            message: `Connected to ${result.serverId}`,
            serverId: result.serverId,
            endpoint: bootstrap.endpoint
          })
        }

        // Find nodes near this one for better connectivity
        await this.findNode(this.nodeId).catch(() => null)
      } else {
        this.notify('bootstrap', {
          status: 'failed',
          message: `Failed to reach ${bootstrap.name || bootstrap.endpoint}`,
          endpoint: bootstrap.endpoint
        })
      }
    }

    this.isBootstrapped = contacted > 0
    this.saveState()

    this.log(`🌐 Bootstrap complete: contacted ${contacted}, added ${added} nodes`)
    this.notify('bootstrap', {
      status: 'complete',
      message: `Bootstrap complete: ${contacted} contacted, ${added} added`,
      contacted,
      added,
      isBootstrapped: this.isBootstrapped
    })

    // Announce this node so bootstrap nodes can push it to other peers
    if (this.isBootstrapped) {
      await this.announce().catch(() => null)
    }

    return { success: true, contacted, added }
  }

  /** Ping a node: resolves its answer ({ serverId, publicKey, capabilities, ... }), rejects when it fails */
  async pingNode(endpoint) {
    const response = await this.request(endpoint, '/api/federation/ping', {
      body: { fromServerId: this.getIdentity().serverId }
    })

    if (!response.ok) {
      throw new Error(`Ping failed: ${response.error}`)
    }

    const data = response.data || {}

    // Renew the node in the routing table if it is the one known at this endpoint
    const node = this.routingTable.getNode(generateNodeId(typeof data.publicKey === 'string' ? data.publicKey : ''))
    if (node && sameEndpoint(node.endpoint, endpoint)) {
      node.touch()
    }

    return data
  }

  /** Iterative lookup: the K nodes closest to `targetId` this node can find, in at most MAX_LOOKUP_ROUNDS rounds */
  async findNode(targetId) {
    const closest = this.routingTable.findClosest(targetId, ALPHA)
    if (closest.length === 0) return []

    const queried = new Set()
    const results = new Map()
    for (const node of closest) results.set(node.nodeId, node)

    let improved = true
    for (let round = 0; improved && round < MAX_LOOKUP_ROUNDS; round++) {
      improved = false

      // The ALPHA closest nodes not asked yet
      const unqueried = Array.from(results.values())
        .filter(n => !queried.has(n.nodeId))
        .sort(byDistanceTo(targetId))
        .slice(0, ALPHA)

      if (unqueried.length === 0) break

      const queries = unqueried.map(async node => {
        queried.add(node.nodeId)

        const response = await this.request(node.endpoint, '/api/federation/dht/find-node', {
          body: {
            targetId,
            fromNodeId: this.nodeId,
            fromServerId: this.getIdentity().serverId
          }
        })

        if (response.ok) {
          node.touch()
          // No more than a full bucket from one answer
          return Array.isArray(response.data?.nodes) ? response.data.nodes.slice(0, K) : []
        }

        node.failedPings++
        return []
      })

      const allResults = await Promise.all(queries)

      // An answer is the answering node's word for other nodes: unsigned, so it can add a node this
      // node does not know (if it passes the checks in describeNode) and never changes a known one
      for (const nodes of allResults) {
        for (const nodeData of nodes) {
          const described = this.describeNode(nodeData || {})
          if (!described || results.has(described.nodeId) || described.nodeId === this.nodeId) continue

          // Queried in this lookup either way; kept in the table when its bucket has room
          results.set(described.nodeId, this.routingTable.getNode(described.nodeId) || this.learnNode(described) || described)
          improved = true
        }
      }
    }

    this.saveState()

    return Array.from(results.values()).sort(byDistanceTo(targetId)).slice(0, K)
  }

  /** This node's announcement, signed: { nodeId, endpoint, publicKey, serverId, capabilities, timestamp, signature } */
  createSignedAnnouncement() {
    const { publicKey, serverId } = this.getIdentity()
    const payload = announcementPayload({
      nodeId: this.nodeId,
      endpoint: this.getLocalEndpoint(),
      publicKey,
      serverId,
      capabilities: this.getCapabilities(),
      timestamp: Date.now()
    })
    return { ...payload, signature: this.sign(payload) }
  }

  /** @returns {{valid: boolean, error?: string}} */
  verifySignedAnnouncement(announcement) {
    return verifyAnnouncement(announcement, { verify: (payload, signature, publicKey) => this.verify(payload, signature, publicKey) })
  }

  /** Announce this node to every node in the routing table (not without a public endpoint) */
  async announce() {
    const nodes = this.routingTable.getAllNodes()

    if (nodes.length === 0) {
      this.log('🌐 No nodes to announce to')
      return { success: true, announced: 0 }
    }
    if (!this.getLocalEndpoint()) {
      this.log('🌐 No public endpoint: not announcing this node')
      return { success: true, announced: 0 }
    }

    this.log(`🌐 Announcing to ${nodes.length} nodes...`)

    const signedAnnouncement = this.createSignedAnnouncement()
    const results = await Promise.all(nodes.map(async node => {
      const response = await this.request(node.endpoint, '/api/federation/dht/announce', { body: signedAnnouncement, json: false })
      if (response.ok) {
        node.touch()
        return true
      }
      node.failedPings++
      return false
    }))
    const announced = results.filter(Boolean).length

    this.saveState()
    this.log(`🌐 Announced to ${announced}/${nodes.length} nodes`)

    return { success: true, announced }
  }

  /** Answer a find-node request: the K closest nodes to `targetId` this node knows */
  handleFindNode(targetId, fromNodeId, fromEndpoint, fromPublicKey, fromServerId) {
    // The requester names itself, unsigned: it is added if it is not known yet, and an entry this node
    // already has for that node ID is left alone
    this.learnNode({ nodeId: fromNodeId, endpoint: fromEndpoint, publicKey: fromPublicKey, serverId: fromServerId })
    return this.routingTable.findClosest(targetId, K).map(publicNode)
  }

  /**
   * Take a node's announcement into the routing table and report it (onAnnouncedPeer).
   * @param {boolean} signed - The caller checked the announcement's signature (verifySignedAnnouncement)
   * @returns {DHTNode|null} The node that entered the routing table
   */
  recordAnnouncement(announcement, signed) {
    const node = this.learnNode(announcement, { signed })
    if (!node) return null

    node.capabilities = announcement.capabilities
    this.saveState()

    // A signed announcement is the node's own word for its endpoint
    this.onAnnouncedPeer({
      serverId: announcement.serverId,
      publicKey: announcement.publicKey,
      capabilities: announcement.capabilities
    }, node.endpoint, { signed })

    return node
  }

  /**
   * Take an announcement a node sent about itself, and push it on to the other known nodes.
   * @returns {boolean} Whether the node was added
   */
  handleAnnounce(announcement, { signed = false } = {}) {
    const node = this.recordAnnouncement(announcement, signed)
    if (node) this.pushPeerToNetwork(node, signed ? announcement : null)
    return Boolean(node)
  }

  /**
   * Push a new node's announcement to every other known node, and this node's own to the new one.
   * The original signed announcement is relayed as it came.
   */
  async pushPeerToNetwork(newNode, originalAnnouncement = null) {
    const otherNodes = this.routingTable.getAllNodes().filter(n => n.nodeId !== newNode.nodeId)
    if (otherNodes.length === 0) return

    this.log(`🌐 Pushing new peer ${newNode.serverId} to ${otherNodes.length} nodes...`)

    // Without the node's signature the push is unsigned (DHT_REQUIRE_SIGNED_ANNOUNCEMENTS=false on void-server)
    const pushPayload = originalAnnouncement || {
      nodeId: newNode.nodeId,
      endpoint: newNode.endpoint,
      publicKey: newNode.publicKey,
      serverId: newNode.serverId,
      capabilities: newNode.capabilities || [],
      timestamp: Date.now()
    }

    const push = (node, announcement) =>
      this.request(node.endpoint, '/api/federation/dht/peer-push', { body: announcement, timeout: 5000, json: false })
    const pushes = otherNodes.map(node => push(node, pushPayload))

    // Bidirectional discovery: the new node learns this one
    if (this.getLocalEndpoint()) pushes.push(push(newNode, this.createSignedAnnouncement()))
    await Promise.all(pushes)
  }

  /**
   * Take an announcement another node pushed about a third one.
   * @returns {boolean} Whether the node was added
   */
  handlePeerPush(announcement, { signed = false } = {}) {
    // A node this node already has at that endpoint: nothing to record, and only its own signed
    // announcement shows it is still there
    const { nodeId } = announcement
    const existing = typeof nodeId === 'string' && NODE_ID.test(nodeId) && this.routingTable.getNode(nodeId.toLowerCase())
    if (existing && (!signed || sameEndpoint(existing.endpoint, announcement.endpoint))) {
      if (signed) existing.touch()
      return false
    }

    const node = this.recordAnnouncement(announcement, signed)
    if (node) this.log(`🌐 Discovered new peer via push: ${node.serverId}`)
    return Boolean(node)
  }

  /** The initial bootstrap, after a short delay */
  scheduleBootstrap() {
    clearTimeout(this.bootstrapTimer)
    this.bootstrapTimer = setTimeout(() => {
      this.bootstrapTimer = null
      this.bootstrap().catch(err => this.logError(err))
    }, this.options.bootstrapDelayMs ?? BOOTSTRAP_DELAY_MS)
    this.bootstrapTimer.unref?.()
  }

  /** Refresh stale buckets, announce again and drop nodes that failed three times */
  async refresh() {
    this.log('🌐 Refreshing DHT...')

    for (const bucket of this.routingTable.getBucketsNeedingRefresh()) {
      await this.findNode(crypto.randomBytes(32).toString('hex')).catch(() => null)
      bucket.lastRefresh = Date.now()
    }

    await this.announce().catch(() => null)

    for (const node of this.routingTable.getAllNodes()) {
      if (node.failedPings >= 3) this.routingTable.removeNode(node.nodeId)
    }

    this.saveState()
    this.log(`🌐 DHT refresh complete: ${this.routingTable.getNodeCount()} nodes`)
  }

  /**
   * Look a node up by ID: in the routing table (a partial ID matches by prefix when `allowPartial`),
   * else through the network for a full 64-character ID.
   */
  async lookupNode(nodeId, allowPartial = true) {
    const searchId = nodeId.toLowerCase()

    let localNode = this.routingTable.getNode(searchId)
    if (!localNode && allowPartial && searchId.length < 64) {
      localNode = this.routingTable.getAllNodes().find(n => n.nodeId.startsWith(searchId))
    }

    if (localNode) {
      return { found: true, source: 'local', node: { ...publicNode(localNode), lastSeen: localNode.lastSeen } }
    }

    // A partial ID cannot be routed: XOR routing needs the full ID
    if (searchId.length < 64) {
      return {
        found: false,
        source: 'local',
        error: 'Node not found locally. Full 64-character node ID required for DHT lookup.'
      }
    }

    this.log(`🌐 DHT lookup for node: ${searchId.slice(0, 16)}...`)
    const closest = await this.findNode(searchId)
    const exactMatch = closest.find(n => n.nodeId === searchId)

    if (exactMatch) {
      return { found: true, source: 'dht', node: { ...publicNode(exactMatch), lastSeen: exactMatch.lastSeen } }
    }

    return {
      found: false,
      source: 'dht',
      error: 'Exact node not found in DHT',
      closestNodes: closest.slice(0, 5).map(n => ({
        nodeId: n.nodeId,
        serverId: n.serverId,
        distance: xorDistance(n.nodeId, searchId).slice(0, 16)
      }))
    }
  }

  getStatus() {
    return {
      nodeId: this.nodeId,
      nodeCount: this.routingTable.getNodeCount(),
      bootstrapNodes: this.bootstrapNodes.length,
      isBootstrapped: this.isBootstrapped,
      bucketStats: this.routingTable.buckets
        .map((b, i) => ({ index: i, count: b.nodes.length }))
        .filter(b => b.count > 0)
    }
  }

  getNodes() {
    return this.routingTable.getAllNodes().map(n => ({
      ...publicNode(n),
      lastSeen: n.lastSeen,
      isStale: n.isStale()
    }))
  }
}

module.exports = {
  Dht,
  ANNOUNCEMENT_TTL_MS,
  describedNode,
  announcementPayload,
  verifyAnnouncement
}
