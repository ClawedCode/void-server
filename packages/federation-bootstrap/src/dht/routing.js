// Kademlia routing: 256-bit node IDs (SHA-256 of the public key), XOR distance, k-buckets and the
// routing table. Pure data structures: nothing here talks to the network or the disk.
'use strict'

const crypto = require('crypto')

// DHT Constants
const K = 20 // K-bucket size (max peers per bucket)
const ALPHA = 3 // Parallel lookups
const ID_BITS = 256 // Node ID bit length
const REFRESH_INTERVAL = 60 * 60 * 1000 // 1 hour
const NODE_TIMEOUT = 15 * 60 * 1000 // 15 minutes without response = stale
// Query rounds in one lookup. Each answer may name nodes never seen before, so without a bound a
// lookup could go on for as long as other servers keep inventing them.
const MAX_LOOKUP_ROUNDS = 8

/**
 * Generate node ID from public key
 */
function generateNodeId(publicKey) {
  return crypto.createHash('sha256').update(publicKey).digest('hex')
}

const NODE_ID = /^[0-9a-f]{64}$/i

/**
 * Calculate XOR distance between two node IDs
 */
function xorDistance(id1, id2) {
  const buf1 = Buffer.from(id1, 'hex')
  const buf2 = Buffer.from(id2, 'hex')
  const result = Buffer.alloc(32)

  for (let i = 0; i < 32; i++) {
    result[i] = buf1[i] ^ buf2[i]
  }

  return result.toString('hex')
}

/**
 * Get the bucket index for a given distance
 * Returns the index of the most significant bit
 */
function getBucketIndex(distance) {
  const buf = Buffer.from(distance, 'hex')

  for (let i = 0; i < 32; i++) {
    if (buf[i] !== 0) {
      // Find the most significant bit in this byte
      for (let j = 7; j >= 0; j--) {
        if ((buf[i] >> j) & 1) {
          return (i * 8) + (7 - j)
        }
      }
    }
  }

  return ID_BITS - 1 // Same node (distance = 0)
}

/**
 * Compare two distances (for sorting)
 */
function compareDistance(d1, d2) {
  const buf1 = Buffer.from(d1, 'hex')
  const buf2 = Buffer.from(d2, 'hex')

  for (let i = 0; i < 32; i++) {
    if (buf1[i] < buf2[i]) return -1
    if (buf1[i] > buf2[i]) return 1
  }

  return 0
}

/**
 * Node entry in the routing table
 */
class DHTNode {
  constructor(nodeId, endpoint, publicKey, serverId) {
    this.nodeId = nodeId
    this.endpoint = endpoint
    this.publicKey = publicKey
    this.serverId = serverId
    this.lastSeen = Date.now()
    this.failedPings = 0
  }

  touch() {
    this.lastSeen = Date.now()
    this.failedPings = 0
  }

  isStale() {
    return Date.now() - this.lastSeen > NODE_TIMEOUT
  }

  toJSON() {
    return {
      nodeId: this.nodeId,
      endpoint: this.endpoint,
      publicKey: this.publicKey,
      serverId: this.serverId,
      lastSeen: this.lastSeen,
      failedPings: this.failedPings
    }
  }

  static fromJSON(data) {
    const node = new DHTNode(data.nodeId, data.endpoint, data.publicKey, data.serverId)
    node.lastSeen = data.lastSeen || Date.now()
    node.failedPings = data.failedPings || 0
    return node
  }
}

/**
 * K-Bucket: stores up to K nodes at a specific distance range
 */
class KBucket {
  constructor(index) {
    this.index = index
    this.nodes = []
    this.lastRefresh = Date.now()
  }

  /**
   * Add or update a node in the bucket
   */
  addNode(node) {
    // Check if node already exists
    const existingIndex = this.nodes.findIndex(n => n.nodeId === node.nodeId)

    if (existingIndex >= 0) {
      // Move to end (most recently seen)
      this.nodes.splice(existingIndex, 1)
      this.nodes.push(node)
      return true
    }

    // Bucket not full, add node
    if (this.nodes.length < K) {
      this.nodes.push(node)
      return true
    }

    // Bucket full - check if oldest node is stale
    const oldest = this.nodes[0]
    if (oldest.isStale()) {
      this.nodes.shift()
      this.nodes.push(node)
      return true
    }

    // Bucket full with active nodes, reject
    return false
  }

  /**
   * Remove a node from the bucket
   */
  removeNode(nodeId) {
    const index = this.nodes.findIndex(n => n.nodeId === nodeId)
    if (index >= 0) {
      this.nodes.splice(index, 1)
      return true
    }
    return false
  }

  /**
   * Get a node by ID
   */
  getNode(nodeId) {
    return this.nodes.find(n => n.nodeId === nodeId)
  }

  /**
   * Check if bucket needs refresh
   */
  needsRefresh() {
    return Date.now() - this.lastRefresh > REFRESH_INTERVAL
  }

  toJSON() {
    return {
      index: this.index,
      nodes: this.nodes.map(n => n.toJSON()),
      lastRefresh: this.lastRefresh
    }
  }

  static fromJSON(data) {
    const bucket = new KBucket(data.index)
    bucket.nodes = (data.nodes || []).map(n => DHTNode.fromJSON(n))
    bucket.lastRefresh = data.lastRefresh || Date.now()
    return bucket
  }
}

/**
 * DHT Routing Table
 */
class RoutingTable {
  constructor(localNodeId) {
    this.localNodeId = localNodeId
    this.buckets = []

    // Initialize all buckets
    for (let i = 0; i < ID_BITS; i++) {
      this.buckets.push(new KBucket(i))
    }
  }

  /**
   * Add a node to the routing table, or replace the entry with the same ID. Nodes that share its
   * endpoint stay: an endpoint is only a node's claim, and a node that is gone drops out when it
   * stops answering (see refresh()). What another server describes goes through
   * Dht.learnNode(), which decides whether it may be added or replaced.
   */
  addNode(node) {
    if (node.nodeId === this.localNodeId) {
      return false // Don't add self
    }

    const distance = xorDistance(this.localNodeId, node.nodeId)
    const bucketIndex = getBucketIndex(distance)
    return this.buckets[bucketIndex].addNode(node)
  }

  /**
   * Remove a node from the routing table
   */
  removeNode(nodeId) {
    const distance = xorDistance(this.localNodeId, nodeId)
    const bucketIndex = getBucketIndex(distance)
    return this.buckets[bucketIndex].removeNode(nodeId)
  }

  /**
   * Get a node by ID
   */
  getNode(nodeId) {
    const distance = xorDistance(this.localNodeId, nodeId)
    const bucketIndex = getBucketIndex(distance)
    return this.buckets[bucketIndex].getNode(nodeId)
  }

  /**
   * Find the K closest nodes to a target ID
   */
  findClosest(targetId, count = K) {
    const allNodes = this.getAllNodes()

    // Sort by XOR distance to target
    allNodes.sort((a, b) => {
      const distA = xorDistance(a.nodeId, targetId)
      const distB = xorDistance(b.nodeId, targetId)
      return compareDistance(distA, distB)
    })

    return allNodes.slice(0, count)
  }

  /**
   * Get all nodes in the routing table
   */
  getAllNodes() {
    const nodes = []
    for (const bucket of this.buckets) {
      nodes.push(...bucket.nodes)
    }
    return nodes
  }

  /**
   * Get count of all nodes
   */
  getNodeCount() {
    return this.buckets.reduce((sum, b) => sum + b.nodes.length, 0)
  }

  /**
   * Get buckets that need refresh
   */
  getBucketsNeedingRefresh() {
    return this.buckets.filter(b => b.needsRefresh() && b.nodes.length > 0)
  }

  toJSON() {
    return {
      localNodeId: this.localNodeId,
      buckets: this.buckets.map(b => b.toJSON())
    }
  }

  static fromJSON(data) {
    const table = new RoutingTable(data.localNodeId)
    if (data.buckets) {
      for (let i = 0; i < data.buckets.length && i < ID_BITS; i++) {
        table.buckets[i] = KBucket.fromJSON(data.buckets[i])
      }
    }
    return table
  }
}

module.exports = {
  K,
  ALPHA,
  ID_BITS,
  REFRESH_INTERVAL,
  NODE_TIMEOUT,
  MAX_LOOKUP_ROUNDS,
  NODE_ID,
  generateNodeId,
  xorDistance,
  getBucketIndex,
  compareDistance,
  DHTNode,
  KBucket,
  RoutingTable
}
