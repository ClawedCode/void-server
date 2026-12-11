/**
 * Peer Service
 *
 * Manages federation peers using Neo4j for persistent storage and trust graph relationships.
 * Provides health checking, trust level management, and peer scoring.
 */

const { getNeo4jService } = require('./neo4j-service');
const { getScheduler } = require('./scheduler');

// Trust levels in order of increasing trust
const TRUST_LEVELS = ['unknown', 'seen', 'verified', 'trusted', 'blocked'];

// Health check constants
const HEALTH_CHECK_INTERVAL = 5 * 60 * 1000; // 5 minutes
const HEALTH_CHECK_JOB = 'peer-health';
const MAX_FAILED_CHECKS = 5;
const HEALTH_DECAY_RATE = 0.1;
const HEALTH_RECOVERY_RATE = 0.05;

class PeerService {
  constructor() {
    this.healthCheckJob = null;
    this.federationService = null;
    this.relayClient = null;
  }

  /**
   * Initialize with federation service reference
   */
  async initialize(federationService) {
    this.federationService = federationService;
    // Clean up duplicates FIRST, then add constraint
    await this.cleanupDuplicateServerIds();
    await this.ensureConstraints();
    this.startHealthChecks();
    console.log('🌐 Peer service initialized with Neo4j backend');
  }

  /**
   * Ensure unique constraint on serverId exists
   */
  async ensureConstraints() {
    if (!await this.isNeo4jAvailable()) return;

    const neo4j = getNeo4jService();

    // Create unique constraint if it doesn't exist
    const cypher = `
      CREATE CONSTRAINT federation_peer_server_id IF NOT EXISTS
      FOR (p:FederationPeer) REQUIRE p.serverId IS UNIQUE
    `;

    await neo4j.write(cypher).catch(() => {
      // Constraint might already exist or syntax differs by Neo4j version
      console.log('🌐 FederationPeer constraint already exists or not supported');
    });
  }

  /**
   * Clean up duplicate peers with same serverId (keep highest trust level)
   */
  async cleanupDuplicateServerIds() {
    if (!await this.isNeo4jAvailable()) return;

    const neo4j = getNeo4jService();

    // Find and remove duplicates, keeping the one with highest trust level
    const cypher = `
      MATCH (p:FederationPeer)
      WITH p.serverId AS sid, collect(p) AS peers
      WHERE size(peers) > 1
      WITH sid, peers,
           [x IN peers WHERE x.trustLevel = 'trusted'] AS trusted,
           [x IN peers WHERE x.trustLevel = 'verified'] AS verified,
           [x IN peers WHERE x.trustLevel = 'seen'] AS seen,
           [x IN peers WHERE x.trustLevel = 'unknown'] AS unknown
      WITH sid,
           CASE
             WHEN size(trusted) > 0 THEN head(trusted)
             WHEN size(verified) > 0 THEN head(verified)
             WHEN size(seen) > 0 THEN head(seen)
             ELSE head(unknown)
           END AS keep,
           peers
      UNWIND peers AS p
      WITH p, keep WHERE p <> keep
      DETACH DELETE p
      RETURN count(p) AS deleted
    `;

    const result = await neo4j.write(cypher);
    const deleted = result[0]?.deleted || 0;
    if (deleted > 0) {
      console.log(`🌐 Cleaned up ${deleted} duplicate peer entries`);
    }
  }

  /**
   * Set relay client reference for relay-based health checks
   */
  setRelayClient(relayClient) {
    this.relayClient = relayClient;
  }

  /**
   * Check if a peer is connected via relay
   */
  isPeerOnRelay(serverId) {
    return this.relayClient?.isPeerConnected(serverId) || false;
  }

  /**
   * Check if Neo4j is available
   */
  async isNeo4jAvailable() {
    const neo4j = getNeo4jService();
    return neo4j.connected || await neo4j.isAvailable();
  }

  /**
   * Create or update a peer in Neo4j
   * Also cleans up stale peers with same endpoint but different serverId
   */
  async upsertPeer(peer) {
    if (!await this.isNeo4jAvailable()) {
      console.log('⚠️ Neo4j not available, peer not persisted');
      return null;
    }

    const neo4j = getNeo4jService();

    // Clean up any peers with same endpoint but different serverId (identity changed)
    await this.cleanupDuplicateEndpoints(peer.endpoint, peer.serverId);

    // Use MERGE with ON CREATE/ON MATCH to preserve trust level progression
    const cypher = `
      MERGE (p:FederationPeer {serverId: $serverId})
      ON CREATE SET
          p.publicKey = $publicKey,
          p.nodeId = $nodeId,
          p.endpoint = $endpoint,
          p.version = $version,
          p.capabilities = $capabilities,
          p.plugins = $plugins,
          p.trustLevel = $trustLevel,
          p.isProtected = $isProtected,
          p.customName = $customName,
          p.healthScore = $healthScore,
          p.failedChecks = $failedChecks,
          p.lastSeen = datetime($lastSeen),
          p.addedAt = datetime($addedAt),
          p.updatedAt = datetime()
      ON MATCH SET
          p.publicKey = $publicKey,
          p.nodeId = COALESCE($nodeId, p.nodeId),
          p.endpoint = $endpoint,
          p.version = COALESCE($version, p.version),
          p.capabilities = CASE WHEN size($capabilities) > 0 THEN $capabilities ELSE p.capabilities END,
          p.plugins = CASE WHEN $plugins <> '[]' THEN $plugins ELSE p.plugins END,
          p.trustLevel = CASE
            WHEN p.trustLevel IN ['trusted', 'verified'] AND $trustLevel IN ['unknown', 'seen'] THEN p.trustLevel
            WHEN p.trustLevel = 'verified' AND $trustLevel = 'seen' THEN p.trustLevel
            ELSE $trustLevel
          END,
          p.isProtected = COALESCE(p.isProtected, $isProtected),
          p.customName = COALESCE($customName, p.customName),
          p.healthScore = $healthScore,
          p.failedChecks = $failedChecks,
          p.lastSeen = datetime($lastSeen),
          p.verifiedAt = CASE WHEN $verifiedAt IS NOT NULL THEN datetime($verifiedAt) ELSE p.verifiedAt END,
          p.updatedAt = datetime()
      RETURN p
    `;

    const params = {
      serverId: peer.serverId,
      publicKey: peer.publicKey,
      nodeId: peer.nodeId || null,
      endpoint: peer.endpoint,
      version: peer.version || null,
      capabilities: peer.capabilities || [],
      plugins: JSON.stringify(peer.plugins || []),
      trustLevel: peer.trustLevel || 'unknown',
      isProtected: peer.isProtected || false,
      customName: peer.customName || null,
      healthScore: peer.healthScore ?? 1.0,
      failedChecks: peer.failedChecks || 0,
      lastSeen: peer.lastSeen || new Date().toISOString(),
      addedAt: peer.addedAt || new Date().toISOString(),
      verifiedAt: peer.verifiedAt || null
    };

    const result = await neo4j.write(cypher, params);
    return result[0]?.p;
  }

  /**
   * Get a peer by server ID
   */
  async getPeer(serverId) {
    if (!await this.isNeo4jAvailable()) {
      return null;
    }

    const neo4j = getNeo4jService();

    const cypher = `
      MATCH (p:FederationPeer {serverId: $serverId})
      RETURN p
    `;

    const result = await neo4j.read(cypher, { serverId });
    return result[0]?.p ? this.formatPeer(result[0].p) : null;
  }

  /**
   * Get all peers with optional filters
   */
  async getAllPeers(filters = {}) {
    if (!await this.isNeo4jAvailable()) {
      return [];
    }

    const neo4j = getNeo4jService();

    let cypher = 'MATCH (p:FederationPeer)';
    const conditions = [];
    const params = {};

    if (filters.trustLevel) {
      conditions.push('p.trustLevel = $trustLevel');
      params.trustLevel = filters.trustLevel;
    }

    if (filters.minHealthScore !== undefined) {
      conditions.push('p.healthScore >= $minHealthScore');
      params.minHealthScore = filters.minHealthScore;
    }

    if (filters.hasCapability) {
      conditions.push('$capability IN p.capabilities');
      params.capability = filters.hasCapability;
    }

    if (filters.excludeBlocked) {
      conditions.push("p.trustLevel <> 'blocked'");
    }

    if (conditions.length > 0) {
      cypher += ' WHERE ' + conditions.join(' AND ');
    }

    cypher += ' RETURN p ORDER BY p.healthScore DESC, p.lastSeen DESC';

    if (filters.limit) {
      cypher += ' LIMIT $limit';
      params.limit = neo4j.driver ? require('neo4j-driver').int(filters.limit) : filters.limit;
    }

    const result = await neo4j.read(cypher, params);
    return result.map(r => this.formatPeer(r.p));
  }

  /**
   * Get healthy peers (for memory sharing)
   */
  async getHealthyPeers(minHealthScore = 0.5) {
    return this.getAllPeers({
      minHealthScore,
      excludeBlocked: true
    });
  }

  /**
   * Get trusted peers
   */
  async getTrustedPeers() {
    return this.getAllPeers({
      trustLevel: 'trusted',
      excludeBlocked: true
    });
  }

  /**
   * Get verified peers (verified or trusted)
   */
  async getVerifiedPeers() {
    if (!await this.isNeo4jAvailable()) {
      return [];
    }

    const neo4j = getNeo4jService();

    const cypher = `
      MATCH (p:FederationPeer)
      WHERE p.trustLevel IN ['verified', 'trusted']
      RETURN p
      ORDER BY p.healthScore DESC
    `;

    const result = await neo4j.read(cypher);
    return result.map(r => this.formatPeer(r.p));
  }

  /**
   * Clean up peers with same endpoint but different serverId
   * This handles the case where a server's identity changes (e.g., after redeploy)
   */
  async cleanupDuplicateEndpoints(endpoint, currentServerId) {
    if (!endpoint || !currentServerId) return;

    const neo4j = getNeo4jService();

    // Find and delete peers with same endpoint but different serverId
    const cypher = `
      MATCH (p:FederationPeer)
      WHERE p.endpoint = $endpoint AND p.serverId <> $currentServerId
      WITH p, p.serverId as oldServerId
      DETACH DELETE p
      RETURN oldServerId
    `;

    const result = await neo4j.write(cypher, { endpoint, currentServerId });

    if (result.length > 0) {
      const deletedIds = result.map(r => r.oldServerId).join(', ');
      console.log(`🌐 Cleaned up stale peer(s) for endpoint ${endpoint}: ${deletedIds}`);
    }
  }

  /**
   * Delete a peer
   */
  async deletePeer(serverId) {
    if (!await this.isNeo4jAvailable()) {
      return false;
    }

    const neo4j = getNeo4jService();

    const cypher = `
      MATCH (p:FederationPeer {serverId: $serverId})
      DETACH DELETE p
      RETURN count(p) as deleted
    `;

    const result = await neo4j.write(cypher, { serverId });
    return result[0]?.deleted > 0;
  }

  /**
   * Update peer trust level
   */
  async setTrustLevel(serverId, trustLevel) {
    if (!TRUST_LEVELS.includes(trustLevel)) {
      console.log(`❌ Invalid trust level: ${trustLevel}`);
      return null;
    }

    if (!await this.isNeo4jAvailable()) {
      return null;
    }

    const neo4j = getNeo4jService();

    const cypher = `
      MATCH (p:FederationPeer {serverId: $serverId})
      SET p.trustLevel = $trustLevel,
          p.verifiedAt = CASE WHEN $trustLevel IN ['verified', 'trusted'] THEN datetime() ELSE p.verifiedAt END,
          p.updatedAt = datetime()
      RETURN p
    `;

    const result = await neo4j.write(cypher, { serverId, trustLevel });

    if (result[0]?.p) {
      console.log(`🌐 Set trust level for ${serverId}: ${trustLevel}`);
      return this.formatPeer(result[0].p);
    }
    return null;
  }

  /**
   * Block a peer
   */
  async blockPeer(serverId, reason = null) {
    if (!await this.isNeo4jAvailable()) {
      return null;
    }

    const neo4j = getNeo4jService();

    const cypher = `
      MATCH (p:FederationPeer {serverId: $serverId})
      SET p.trustLevel = 'blocked',
          p.blockedAt = datetime(),
          p.blockReason = $reason,
          p.updatedAt = datetime()
      RETURN p
    `;

    const result = await neo4j.write(cypher, { serverId, reason });

    if (result[0]?.p) {
      console.log(`🚫 Blocked peer ${serverId}: ${reason || 'no reason given'}`);
      return this.formatPeer(result[0].p);
    }
    return null;
  }

  /**
   * Unblock a peer
   */
  async unblockPeer(serverId) {
    return this.setTrustLevel(serverId, 'unknown');
  }

  /**
   * Update peer health after check
   */
  async updateHealth(serverId, isHealthy, responseTimeMs = null) {
    if (!await this.isNeo4jAvailable()) {
      return null;
    }

    const neo4j = getNeo4jService();

    // Get current peer state
    const peer = await this.getPeer(serverId);
    if (!peer) return null;

    let newHealthScore = peer.healthScore;
    let newFailedChecks = peer.failedChecks;

    if (isHealthy) {
      newFailedChecks = 0;
      newHealthScore = Math.min(1.0, newHealthScore + HEALTH_RECOVERY_RATE);
    } else {
      newFailedChecks = (peer.failedChecks || 0) + 1;
      newHealthScore = Math.max(0, newHealthScore - HEALTH_DECAY_RATE);
    }

    const cypher = `
      MATCH (p:FederationPeer {serverId: $serverId})
      SET p.healthScore = $healthScore,
          p.failedChecks = $failedChecks,
          p.lastSeen = CASE WHEN $isHealthy THEN datetime() ELSE p.lastSeen END,
          p.lastResponseTime = $responseTime,
          p.lastChecked = datetime(),
          p.updatedAt = datetime()
      RETURN p
    `;

    const result = await neo4j.write(cypher, {
      serverId,
      healthScore: newHealthScore,
      failedChecks: newFailedChecks,
      isHealthy,
      responseTime: responseTimeMs
    });

    return result[0]?.p ? this.formatPeer(result[0].p) : null;
  }

  /**
   * Create a trust relationship between peers
   */
  async createTrustRelationship(fromServerId, toServerId, trustType = 'TRUSTS') {
    const VALID_TRUST_TYPES = ['TRUSTS', 'VERIFIED', 'BLOCKED'];
    if (!VALID_TRUST_TYPES.includes(trustType)) {
      console.log(`⚠️ Invalid trust type: ${trustType}, defaulting to TRUSTS`);
      trustType = 'TRUSTS';
    }

    if (!await this.isNeo4jAvailable()) {
      return false;
    }

    const neo4j = getNeo4jService();

    const cypher = `
      MATCH (from:FederationPeer {serverId: $fromServerId})
      MATCH (to:FederationPeer {serverId: $toServerId})
      MERGE (from)-[r:${trustType}]->(to)
      SET r.createdAt = COALESCE(r.createdAt, datetime()),
          r.updatedAt = datetime()
      RETURN from, to, r
    `;

    const result = await neo4j.write(cypher, { fromServerId, toServerId });
    return result.length > 0;
  }

  /**
   * Get peers that trust a given peer (incoming trust)
   */
  async getPeersThatTrust(serverId) {
    if (!await this.isNeo4jAvailable()) {
      return [];
    }

    const neo4j = getNeo4jService();

    const cypher = `
      MATCH (p:FederationPeer)-[:TRUSTS]->(target:FederationPeer {serverId: $serverId})
      RETURN p
    `;

    const result = await neo4j.read(cypher, { serverId });
    return result.map(r => this.formatPeer(r.p));
  }

  /**
   * Get peers trusted by a given peer (outgoing trust)
   */
  async getPeersTrustedBy(serverId) {
    if (!await this.isNeo4jAvailable()) {
      return [];
    }

    const neo4j = getNeo4jService();

    const cypher = `
      MATCH (source:FederationPeer {serverId: $serverId})-[:TRUSTS]->(p:FederationPeer)
      RETURN p
    `;

    const result = await neo4j.read(cypher, { serverId });
    return result.map(r => this.formatPeer(r.p));
  }

  /**
   * Calculate trust score based on network position
   * Uses PageRank-style algorithm on trust graph
   */
  async calculateTrustScore(serverId) {
    if (!await this.isNeo4jAvailable()) {
      return 0;
    }

    const neo4j = getNeo4jService();

    // Simple trust score: (trusters count * 0.3) + (health * 0.4) + (verified bonus * 0.3)
    const cypher = `
      MATCH (p:FederationPeer {serverId: $serverId})
      OPTIONAL MATCH (truster:FederationPeer)-[:TRUSTS]->(p)
      WITH p, count(truster) as trustersCount
      RETURN p.healthScore as health,
             p.trustLevel as trustLevel,
             trustersCount,
             (trustersCount * 0.3 + p.healthScore * 0.4 +
              CASE p.trustLevel
                WHEN 'trusted' THEN 0.3
                WHEN 'verified' THEN 0.2
                ELSE 0
              END) as trustScore
    `;

    const result = await neo4j.read(cypher, { serverId });
    return result[0]?.trustScore || 0;
  }

  /**
   * Get peer statistics
   */
  async getStats() {
    if (!await this.isNeo4jAvailable()) {
      return { total: 0, byTrustLevel: {}, avgHealth: 0 };
    }

    const neo4j = getNeo4jService();

    const cypher = `
      MATCH (p:FederationPeer)
      WITH p.trustLevel as level, count(*) as count, avg(p.healthScore) as avgHealth
      RETURN collect({level: level, count: count, avgHealth: avgHealth}) as stats
    `;

    const result = await neo4j.read(cypher);
    const stats = result[0]?.stats || [];

    const byTrustLevel = {};
    let total = 0;
    let totalHealth = 0;

    for (const s of stats) {
      const count = typeof s.count === 'bigint'
        ? Number(s.count)
        : typeof s.count?.toNumber === 'function'
          ? s.count.toNumber()
          : Number(s.count || 0);
      const avgHealth = typeof s.avgHealth === 'bigint'
        ? Number(s.avgHealth)
        : typeof s.avgHealth?.toNumber === 'function'
          ? s.avgHealth.toNumber()
          : Number(s.avgHealth || 0);

      byTrustLevel[s.level] = { count, avgHealth };
      total += count;
      totalHealth += avgHealth * count;
    }

    return {
      total,
      byTrustLevel,
      avgHealth: total > 0 ? totalHealth / total : 0
    };
  }

  /**
   * Get trust graph for visualization
   */
  async getTrustGraph() {
    if (!await this.isNeo4jAvailable()) {
      return { nodes: [], edges: [] };
    }

    const neo4j = getNeo4jService();

    const cypher = `
      MATCH (p:FederationPeer)
      OPTIONAL MATCH (p)-[r:TRUSTS]->(target:FederationPeer)
      RETURN p, collect({target: target.serverId, type: type(r)}) as relationships
    `;

    const result = await neo4j.read(cypher);

    const nodes = [];
    const edges = [];

    for (const row of result) {
      const peer = this.formatPeer(row.p);
      nodes.push({
        id: peer.serverId,
        label: peer.customName || peer.serverId,
        trustLevel: peer.trustLevel,
        healthScore: peer.healthScore
      });

      for (const rel of row.relationships) {
        if (rel.target) {
          edges.push({
            from: peer.serverId,
            to: rel.target,
            type: rel.type
          });
        }
      }
    }

    return { nodes, edges };
  }

  /**
   * Format Neo4j peer node to plain object
   */
  formatPeer(node) {
    if (!node) return null;

    const props = node.properties || node;

    return {
      serverId: props.serverId,
      publicKey: props.publicKey,
      nodeId: props.nodeId,
      endpoint: props.endpoint,
      version: props.version,
      capabilities: props.capabilities || [],
      plugins: props.plugins ? JSON.parse(props.plugins) : [],
      trustLevel: props.trustLevel || 'unknown',
      isProtected: props.isProtected || false,
      customName: props.customName || null,
      healthScore: typeof props.healthScore === 'number' ? props.healthScore : 1.0,
      failedChecks: props.failedChecks || 0,
      lastSeen: props.lastSeen?.toString() || null,
      addedAt: props.addedAt?.toString() || null,
      verifiedAt: props.verifiedAt?.toString() || null,
      lastResponseTime: props.lastResponseTime || null
    };
  }

  /**
   * Start periodic health checks (a scheduler job, so they show up and can be paused under Jobs)
   */
  startHealthChecks() {
    if (this.healthCheckJob) return;

    this.healthCheckJob = getScheduler().register({
      id: HEALTH_CHECK_JOB,
      name: 'Peer health checks',
      owner: 'core',
      feature: 'federation',
      schedule: { type: 'interval', everyMs: HEALTH_CHECK_INTERVAL },
      run: () => this.runHealthChecks()
    }).id;

    console.log('🌐 Peer health checks started');
  }

  /**
   * Stop health checks
   */
  stopHealthChecks() {
    if (this.healthCheckJob) {
      getScheduler().unregister(this.healthCheckJob);
      this.healthCheckJob = null;
    }
  }

  /**
   * Run health checks on all peers
   */
  async runHealthChecks() {
    const peers = await this.getAllPeers({ excludeBlocked: true });

    if (peers.length === 0) return;

    console.log(`🌐 Running health checks on ${peers.length} peers...`);

    let healthy = 0;
    let unhealthy = 0;

    for (const peer of peers) {
      const startTime = Date.now();

      // Check relay presence first (for NAT-friendly peers)
      let isHealthy = false;
      if (this.isPeerOnRelay(peer.serverId)) {
        isHealthy = true;
      } else if (peer.endpoint && !peer.endpoint.startsWith('relay://')) {
        // Fall back to HTTP ping for direct-URL peers
        isHealthy = await this.pingPeer(peer.endpoint).catch(() => false);
      }

      const responseTime = Date.now() - startTime;
      await this.updateHealth(peer.serverId, isHealthy, isHealthy ? responseTime : null);

      if (isHealthy) {
        healthy++;
      } else {
        unhealthy++;

        // Check if peer should be marked as down
        if (peer.failedChecks >= MAX_FAILED_CHECKS) {
          console.log(`⚠️ Peer ${peer.serverId} has failed ${MAX_FAILED_CHECKS} checks`);
        }
      }
    }

    console.log(`🌐 Health checks complete: ${healthy} healthy, ${unhealthy} unhealthy`);
  }

  /**
   * Ping a peer to check health (for direct-URL peers only)
   */
  async pingPeer(endpoint) {
    if (!endpoint || endpoint.startsWith('relay://')) {
      return false; // Can't HTTP ping relay peers
    }

    const url = `${endpoint.replace(/\/$/, '')}/api/federation/ping`;

    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fromServerId: this.federationService?.identity?.serverId
      }),
      signal: AbortSignal.timeout(10000)
    });

    return response.ok;
  }

  /**
   * Handle relay peer presence update (called by relay client)
   */
  async handleRelayPeerJoined(serverId, manifest) {
    const peer = {
      serverId,
      publicKey: manifest.publicKey,
      endpoint: `relay://${serverId}`,
      version: manifest.version,
      capabilities: manifest.capabilities || [],
      trustLevel: 'seen',
      healthScore: 1.0,
      failedChecks: 0,
      lastSeen: new Date().toISOString()
    };

    await this.upsertPeer(peer);
    console.log(`🌐 Relay peer joined: ${serverId}`);
  }

  /**
   * Handle relay peer disconnect
   */
  async handleRelayPeerLeft(serverId) {
    await this.updateHealth(serverId, false);
    console.log(`🌐 Relay peer left: ${serverId}`);
  }

  /**
   * Sync peers from federation service to Neo4j
   */
  async syncFromFederationService() {
    if (!this.federationService) return;

    const memoryPeers = this.federationService.getAllPeers();

    for (const peer of memoryPeers) {
      await this.upsertPeer(peer);
    }

    console.log(`🌐 Synced ${memoryPeers.length} peers to Neo4j`);
  }
}

// Singleton instance
let instance = null;

function getPeerService() {
  if (!instance) {
    instance = new PeerService();
  }
  return instance;
}

// Shutdown hook: stops health checks without creating the service.
const stop = () => instance?.stopHealthChecks();

module.exports = {
  PeerService,
  getPeerService,
  stop,
  TRUST_LEVELS
};
