/**
 * Peer Service
 *
 * Keeps the Neo4j copy of the federation peers and runs their health checks.
 *
 * Peers, their trust and their health live in FederationService (data/federation/peers.json). That
 * store is authoritative: every trust check reads it and every change is made there first. The
 * FederationPeer nodes are a copy for graph queries (trust graph, stats, TRUSTS relationships),
 * written only by mirror() and reconcile() below. While Neo4j is unreachable the copy is marked
 * stale, and the next write, read or health-check run that finds Neo4j back reconciles it whole.
 */

const { getNeo4jService } = require('./neo4j-service');
const { getScheduler } = require('./scheduler');

// Health check constants
const HEALTH_CHECK_INTERVAL = 5 * 60 * 1000; // 5 minutes
const HEALTH_CHECK_JOB = 'peer-health';
const MAX_FAILED_CHECKS = 5;

class PeerService {
  constructor() {
    this.healthCheckJob = null;
    this.federationService = null;
    this.relayClient = null;
    // Copies to Neo4j run one at a time, in the order the changes were made
    this.mirrorQueue = Promise.resolve();
    // True until the copy has been reconciled with the authoritative store, and again after a failed write
    this.mirrorStale = true;
  }

  /**
   * Initialize with federation service reference
   */
  async initialize(federationService) {
    this.federationService = federationService;
    // Clean up duplicates FIRST, then add constraint
    await this.cleanupDuplicateServerIds();
    await this.ensureConstraints();
    await this.flush(federationService);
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
   * Clean up duplicate peers with same serverId (keep a blocked one, else the highest trust level)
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
           [x IN peers WHERE x.trustLevel = 'blocked'] AS blocked,
           [x IN peers WHERE x.trustLevel = 'trusted'] AS trusted,
           [x IN peers WHERE x.trustLevel = 'verified'] AS verified,
           [x IN peers WHERE x.trustLevel = 'seen'] AS seen,
           [x IN peers WHERE x.trustLevel = 'unknown'] AS unknown
      WITH sid,
           CASE
             WHEN size(blocked) > 0 THEN head(blocked)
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
   * True when `federation` is the loaded peer store and Neo4j can be reached
   */
  async canCopy(federation) {
    return Boolean(federation.peersLoaded) && await this.isNeo4jAvailable();
  }

  /**
   * Queue a job on the Neo4j copy. A failed job marks the copy stale; the returned promise never rejects.
   */
  enqueue(job) {
    this.mirrorQueue = this.mirrorQueue.then(job).catch(err => {
      this.mirrorStale = true;
      console.error(`🌐 Peer copy to Neo4j failed: ${err.message}`);
      return false;
    });
    return this.mirrorQueue;
  }

  /**
   * Copy one peer's current record from the authoritative store to Neo4j, or delete its node when
   * the store no longer has it. The record is read when the job runs, so the node ends up matching
   * the store whatever order changes were queued in. A stale copy is reconciled whole instead.
   */
  mirror(federation, serverId) {
    return this.enqueue(async () => {
      if (this.mirrorStale || !await this.canCopy(federation)) return this.reconcileNow(federation);

      const peer = federation.getPeer(serverId);
      await (peer ? this.writeNode(peer) : this.deleteNode(serverId));
      return true;
    });
  }

  /**
   * Reconcile the Neo4j copy if it is stale, after everything already queued. Resolves whether the
   * copy is up to date.
   */
  flush(federation) {
    return this.enqueue(async () => !this.mirrorStale || this.reconcileNow(federation));
  }

  /**
   * Reconcile the Neo4j copy, stale or not. Resolves false when Neo4j is unreachable.
   */
  reconcile(federation) {
    return this.enqueue(() => this.reconcileNow(federation));
  }

  /**
   * Make the FederationPeer nodes match the authoritative store: it first takes in what only Neo4j
   * holds from before the mirror (see FederationService.absorbMirror), then deletes the nodes of
   * removed peers and rewrites every peer's node. Without Neo4j the copy is left stale.
   */
  async reconcileNow(federation) {
    this.mirrorStale = true;
    if (!await this.canCopy(federation)) return false;

    const removed = federation.absorbMirror(await this.readNodes());
    for (const serverId of removed) await this.deleteNode(serverId);

    const peers = federation.getAllPeers();
    for (const peer of peers) await this.writeNode(peer);

    this.mirrorStale = false;
    console.log(`🌐 Reconciled ${peers.length} peers to Neo4j`);
    return true;
  }

  /**
   * Every FederationPeer node, with whether the mirror wrote it
   */
  async readNodes() {
    const result = await getNeo4jService().read('MATCH (p:FederationPeer) RETURN p');
    return result.map(r => ({ ...this.formatPeer(r.p), mirrored: (r.p.properties || r.p).mirrored === true }));
  }

  /**
   * Write a peer's node exactly as the authoritative store has it
   */
  async writeNode(peer) {
    const cypher = `
      MERGE (p:FederationPeer {serverId: $serverId})
      SET p.publicKey = $publicKey,
          p.endpoint = $endpoint,
          p.version = $version,
          p.capabilities = $capabilities,
          p.plugins = $plugins,
          p.trustLevel = $trustLevel,
          p.isProtected = $isProtected,
          p.customName = $customName,
          p.healthScore = $healthScore,
          p.failedChecks = $failedChecks,
          p.lastResponseTime = $lastResponseTime,
          p.lastSeen = datetime($lastSeen),
          p.addedAt = datetime($addedAt),
          p.verifiedAt = CASE WHEN $verifiedAt IS NULL THEN null ELSE datetime($verifiedAt) END,
          p.blockedAt = CASE WHEN $blockedAt IS NULL THEN null ELSE datetime($blockedAt) END,
          p.blockReason = $blockReason,
          p.mirrored = true,
          p.updatedAt = datetime()
    `;

    await getNeo4jService().write(cypher, {
      serverId: peer.serverId,
      publicKey: peer.publicKey || '',
      endpoint: peer.endpoint || null,
      version: peer.version || null,
      capabilities: peer.capabilities || [],
      plugins: JSON.stringify(peer.plugins || []),
      trustLevel: peer.trustLevel || 'unknown',
      isProtected: peer.isProtected || false,
      customName: peer.customName || null,
      healthScore: peer.healthScore ?? 1.0,
      failedChecks: peer.failedChecks || 0,
      lastResponseTime: peer.lastResponseTime ?? null,
      lastSeen: peer.lastSeen || new Date().toISOString(),
      addedAt: peer.addedAt || new Date().toISOString(),
      verifiedAt: peer.verifiedAt || null,
      blockedAt: peer.blockedAt || null,
      blockReason: peer.blockReason || null
    });
  }

  /**
   * Delete a peer's node
   */
  async deleteNode(serverId) {
    await getNeo4jService().write('MATCH (p:FederationPeer {serverId: $serverId}) DETACH DELETE p', { serverId });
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
      blockedAt: props.blockedAt?.toString() || null,
      blockReason: props.blockReason || null,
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
   * Run health checks on all peers that are not blocked. The scores go to the authoritative store
   * (FederationService.updatePeerHealth), which copies them here.
   */
  async runHealthChecks() {
    const federation = this.federationService;
    if (!federation) return;

    // Catches the Neo4j copy up after an outage even when no peer changes
    await this.flush(federation);

    const peers = federation.listPeers();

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
      federation.updatePeerHealth(peer.serverId, isHealthy, isHealthy ? responseTime : null);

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

    await this.mirrorQueue;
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
  stop
};
