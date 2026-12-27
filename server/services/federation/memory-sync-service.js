/**
 * Memory Sync Service
 *
 * Handles cross-instance memory sharing for federation:
 * - Standardized memory schema for compatibility
 * - Content hashing for deduplication
 * - Selective export by category, stage, or tag
 * - Delta sync support (only new/modified memories)
 * - Import with collision detection
 *
 * Only this server's own shared memories are exported: scoped memories never leave the server (see
 * memory-scope.js), and a memory from someone else (source federation, marketplace or record, withdrawn or not;
 * memory-record-state.isUntrustedSource) is never passed on as this server's own. Imported memories are held in
 * the review inbox (memory-inbox.js) until the owner approves them.
 *
 * Supersession travels with the memories (ADR 0021): an export's signed manifest lists the live supersessions from
 * the memories it carries to older shared memories of this server (`supersessions`, [{ newer, older }] in the
 * sender's ids; all of them unless the list is full, and left out only when the lookup failed). The receiver takes
 * those whose newer memory is one the export carries (new, already pending or already imported), as its own ids, and
 * asks the owner in Graph review once both memories are in its graph as that peer's imports (memory-graph-review.js).
 * A peer can only name its own memories, so its supersession never reaches the receiver's own. A pair a later export
 * no longer lists, for a memory it carries, was revoked by the sender: see restate in memory-graph-review.js.
 * Entities and the other links do not travel: each server links what it receives to its own entities by name.
 */

const crypto = require('crypto');
const { getNeo4jService } = require('../neo4j-service');
const { getFederationService } = require('./federation-service');
const memoryService = require('../memory-service');
const walletService = require('../wallet/wallet-service');
const memorySigningService = require('./memory-signing-service');
const { isHash, itemDigest, sinceFilter, limitFilter, definedFilters, manifestBinding, itemMismatch } = require('./export-integrity');
const { isShared, SHARED } = require('../memory-scope');
const { isUntrustedSource } = require('../memory-record-state');
const { getMemoryInbox, registerApprovalHook } = require('../memory-inbox');
const { getMemoryLinks, isMemoryId, MAX_EXPORTED: MAX_SUPERSESSIONS } = require('../memory-links');

const { peerRequest, relayRequest } = require('./peer-http');
const { FEDERATION_MAX_MEMORY_IMPORT_SIZE } = require('../../middleware/body-parser');

// Sync metadata stored in Neo4j
const SYNC_NODE_LABEL = 'MemorySyncState';

// A memory's text: its content may be an object with a `text` or the text itself
function textOf(memory) {
  const text = memory.content?.text ?? memory.content;
  return typeof text === 'string' ? text : '';
}

/**
 * Generate content hash for deduplication
 * Uses SHA-256 of normalized content
 */
function generateContentHash(memory) {
  const content = {
    text: textOf(memory).trim().toLowerCase(),
    category: memory.category,
    tags: [...(memory.tags || [])].sort()
  };
  return crypto.createHash('sha256').update(JSON.stringify(content)).digest('hex');
}

/**
 * Digest of every field of an exported memory that an importer keeps (see export-integrity.js):
 * listed in the signed manifest and signed by the wallet, recomputed by the importer.
 */
function memoryDigest(memory, sourceServerId) {
  const { content } = memory;
  return itemDigest('memory', [
    sourceServerId, memory.id,
    textOf(memory), content?.context, content?.impact, content?.significance,
    memory.category, memory.stage, memory.importance, memory.tags, memory.type, memory.timestamp,
    memory.federation?.contentHash
  ]);
}

const MAX_MEMORY_ID_LENGTH = 200;
const MAX_FILTER_TAGS = 50;

// The id a peer's memory gets here (the inbox item writes it under this id)
const localIdOf = (sourceServerId, originalId) =>
  `fed_${sourceServerId.replace('void-', '')}_${originalId.replace('mem_', '')}`;

/**
 * The supersessions of a signed manifest this server takes in: well-formed pairs of the sender's ids whose newer
 * memory is one of `carried` (in this export and checked against its manifest), at most MAX_SUPERSESSIONS, as this
 * server's ids.
 */
function receivedSupersessions(listed, carried, sourceServerId) {
  if (!Array.isArray(listed)) return [];
  return listed
    .slice(0, MAX_SUPERSESSIONS)
    .filter(s => s && isMemoryId(s.newer) && isMemoryId(s.older) && s.newer !== s.older && carried.has(s.newer))
    .map(s => ({ newer: localIdOf(sourceServerId, s.newer), older: localIdOf(sourceServerId, s.older) }));
}

const SERVER_ID = /^void-[A-Za-z0-9_-]{1,64}$/;

// The review inbox proposal for a memory prepared by prepareForImport
const inboxProposal = (local, reason) => ({
  kind: 'federation',
  reason,
  source: {
    sourceServerId: local.provenance.sourceServerId,
    originalId: local.provenance.originalId,
    contentHash: local.provenance.contentHash
  },
  proposed: {
    id: local.id,
    text: local.content?.text || (typeof local.content === 'string' ? local.content : ''),
    context: local.content?.context || '',
    category: local.category,
    importance: local.importance,
    tags: local.tags,
    stage: local.stage,
    type: local.type,
    timestamp: local.timestamp,
    scope: SHARED
  }
});

// Why a memory from another server cannot be taken in, or null. Checked before anything is computed from it.
function memoryProblem(memory) {
  if (!memory || typeof memory !== 'object') return 'Not a memory';
  if (typeof memory.id !== 'string' || !memory.id || memory.id.length > MAX_MEMORY_ID_LENGTH) return 'Invalid memory id';
  if (typeof (memory.content?.text ?? memory.content) !== 'string') return 'Memory has no text';
  if (memory.tags != null && !(Array.isArray(memory.tags) && memory.tags.every(tag => typeof tag === 'string'))) return 'Invalid tags';
  if (!isHash(memory.federation?.contentHash)) return 'Invalid content hash';
  return null;
}

/**
 * The filters of a memory export, from a request body or a peer's message: the documented fields
 * with the documented types and nothing else. Whether and with which wallet an export is signed is
 * never among them.
 */
function memoryExportFilters(input) {
  const { category, stage, tags, minImportance, since, limit } = input && typeof input === 'object' ? input : {};
  return definedFilters({
    category: typeof category === 'string' && category ? category : undefined,
    stage: Number.isFinite(stage) ? stage : undefined,
    tags: Array.isArray(tags) && tags.length ? tags.filter(tag => typeof tag === 'string').slice(0, MAX_FILTER_TAGS) : undefined,
    minImportance: Number.isFinite(minImportance) ? minImportance : undefined,
    since: sinceFilter(since),
    limit: limitFilter(limit)
  });
}

/**
 * Normalize memory to federation schema
 * Strips internal fields and adds federation metadata
 */
function normalizeForExport(memory, sourceServerId) {
  return {
    // Core content
    id: memory.id,
    content: {
      text: textOf(memory),
      context: memory.content?.context || '',
      impact: memory.content?.impact || '',
      significance: memory.content?.significance || 'normal'
    },
    category: memory.category,
    stage: memory.stage,
    importance: memory.importance,
    tags: memory.tags || [],
    type: memory.type || 'observation',
    timestamp: memory.timestamp,

    // Federation metadata
    federation: {
      sourceServerId,
      contentHash: generateContentHash(memory),
      exportedAt: new Date().toISOString(),
      version: '1.0'
    }
  };
}

/**
 * Prepare memory for import
 * Adds provenance tracking and checks for collisions
 */
function prepareForImport(federatedMemory, importedBy) {
  const localId = localIdOf(federatedMemory.federation.sourceServerId, federatedMemory.id);

  return {
    id: localId,
    content: federatedMemory.content,
    category: federatedMemory.category,
    stage: federatedMemory.stage,
    importance: federatedMemory.importance,
    tags: [...(federatedMemory.tags || []), 'federated'],
    type: federatedMemory.type,
    timestamp: federatedMemory.timestamp,
    source: 'federation',
    relatedUsers: [],
    metrics: {
      relevance: 0.5,
      interactions: 0,
      views: 0,
      lastAccessed: new Date().toISOString()
    },
    // Provenance tracking
    provenance: {
      sourceServerId: federatedMemory.federation.sourceServerId,
      originalId: federatedMemory.id,
      contentHash: federatedMemory.federation.contentHash,
      importedAt: new Date().toISOString(),
      importedBy
    }
  };
}

class MemorySyncService {
  /**
   * @param {Object} [deps] - { federation, memories, inbox, links, review, log } injectable for tests
   */
  constructor(deps = {}) {
    this.syncInProgress = false;
    this.deps = deps;
  }

  federationService() {
    return this.deps.federation || getFederationService();
  }

  memories() {
    return this.deps.memories || memoryService;
  }

  inbox() {
    return this.deps.inbox || getMemoryInbox();
  }

  links() {
    return this.deps.links || getMemoryLinks();
  }

  // Graph review, required here: it pulls in the entity and link services
  review() {
    return this.deps.review || require('../memory-graph-review').getGraphReview();
  }

  log(...args) {
    (this.deps.log || console.log)(...args);
  }

  /**
   * Export memories for federation sharing
   * @param {Object} filters - What to export; may come straight from a peer (see memoryExportFilters)
   * @param {string} filters.category - Filter by category
   * @param {number} filters.stage - Filter by stage
   * @param {string[]} filters.tags - Filter by tags (any match)
   * @param {number} filters.minImportance - Minimum importance threshold
   * @param {string} filters.since - ISO timestamp for delta sync
   * @param {number} filters.limit - Max memories to export
   * @param {Object} [signing] - This server's own choice, never taken from a request
   * @param {boolean} [signing.sign] - Sign each memory with the default wallet (default: true)
   */
  async exportMemories(filters = {}, { sign = true } = {}) {
    const options = memoryExportFilters(filters);
    const federation = this.federationService();
    const sourceServerId = federation.identity.serverId;

    // The filters are in the query, before its limit, so the newest memories that do not match (scoped ones,
    // memories from someone else, other categories) never take the place of ones that do. Only `since` is
    // checked here (timestamps may be stored as datetimes or strings): with it the query reads every match (up
    // to 10000) and the limit is applied after.
    const limit = options.limit || 1000;
    const { memories: matching } = await this.memories().listMemories({
      scope: SHARED,
      ownOnly: true,
      ...(options.category && { category: options.category }),
      ...(options.stage && { stage: options.stage }),
      ...(options.tags?.length && { anyTag: options.tags }),
      ...(options.minImportance !== undefined && { minImportance: options.minImportance })
    }, { limit: options.since ? 0 : limit });

    // The same filters again on what came back: scoped memories and memories from someone else are never exported
    let memories = (matching || []).filter(m => isShared(m) && !isUntrustedSource(m.source));
    if (options.category) {
      memories = memories.filter(m => m.category === options.category);
    }

    if (options.stage) {
      memories = memories.filter(m => m.stage === options.stage);
    }

    if (options.tags?.length) {
      memories = memories.filter(m =>
        (m.tags || []).some(t => options.tags.includes(t))
      );
    }

    if (options.minImportance !== undefined) {
      memories = memories.filter(m => m.importance >= options.minImportance);
    }

    // Delta sync - only memories modified since timestamp
    if (options.since) {
      const sinceDate = new Date(options.since);
      memories = memories.filter(m =>
        new Date(m.timestamp) > sinceDate ||
        (m.metrics?.lastAccessed && new Date(m.metrics.lastAccessed) > sinceDate)
      );
    }

    // Normalize for export
    let exportedMemories = memories.slice(0, limit).map(m => normalizeForExport(m, sourceServerId));

    // Sign memories with the default wallet, if there is one
    const signingWallet = sign ? memorySigningService.defaultSigningWallet() : null;
    const digestOf = (memory) => memoryDigest(memory, sourceServerId);
    let signingErrors = [];

    if (signingWallet) {
      const signResult = memorySigningService.signMemoriesForExport(exportedMemories, signingWallet, digestOf);
      exportedMemories = signResult.signed;
      signingErrors = signResult.errors;

      if (signResult.errors.length > 0) {
        console.log(`Memory export: ${signResult.errors.length} signing errors`);
      }
    }

    // The supersessions between what goes out and this server's other shared memories. An export without them is
    // still a correct export, so a failed lookup leaves the list out (the receiver then takes it as saying nothing)
    // instead of failing it
    const supersessions = await this.links().exportable(exportedMemories.map(m => m.id)).catch(err => {
      this.log(`⚠️ Memory export: supersessions left out: ${err.message}`);
      return null;
    });

    // Create export manifest
    const manifest = {
      version: '1.1', // Updated for signed memories
      sourceServerId,
      sourcePublicKey: federation.identity.publicKey,
      signingWallet,
      signed: !!signingWallet,
      exportedAt: new Date().toISOString(),
      filters: options,
      count: exportedMemories.length,
      contentHashes: exportedMemories.map(m => m.federation.contentHash),
      itemHashes: exportedMemories.map(digestOf),
      // An empty list too: it says the memories carried supersede nothing any more (older releases ignore the field)
      ...(supersessions && { supersessions })
    };

    // Sign the manifest
    const signature = federation.sign(manifest);

    return {
      manifest,
      signature,
      memories: exportedMemories,
      signingErrors: signingErrors.length > 0 ? signingErrors : undefined
    };
  }

  /**
   * Import memories from another server. The manifest must be signed by a known peer that is not
   * blocked (or by this server). Each memory must be one the manifest lists: its content hash and its
   * digest are recomputed here and looked up in the manifest, and its wallet signature must cover that
   * digest. Nothing a memory says about itself is taken on trust.
   * @param {Object} exportData - Data from exportMemories
   * @param {Object} options - Import options
   * @param {boolean} options.skipDuplicates - Skip memories with matching content hash
   * @param {boolean} options.dryRun - Don't actually import, just check
   * @param {boolean} options.requireSignatures - Require valid signatures (default: true)
   * @param {string} options.expectedSource - The peer the export was asked from or arrived from: its
   *   manifest must name that server
   */
  async importMemories(exportData, options = {}) {
    const federation = this.federationService();
    const { manifest, signature, memories } = exportData || {};
    if (typeof manifest?.sourceServerId !== 'string' || !Array.isArray(memories)) {
      return { success: false, error: 'exportData needs a manifest and a list of memories' };
    }
    const sourceServerId = manifest.sourceServerId;
    if (options.expectedSource && sourceServerId !== options.expectedSource) {
      return { success: false, error: `This export was made by ${sourceServerId}, not by ${options.expectedSource}, the peer it came from` };
    }
    // Default to requiring signatures for security; disable only if explicitly set to 'false'
    const requireSignatures = options.requireSignatures ?? (process.env.FEDERATION_REQUIRE_SIGNATURES !== 'false');
    const requireVerifiedPeers = process.env.FEDERATION_REQUIRE_VERIFIED_PEERS === 'true';

    // Allow self-import (for testing and local memory backup/restore)
    const isSelfImport = sourceServerId === federation.identity.serverId;
    // The key the manifest is checked with below
    const senderKey = isSelfImport ? federation.identity.publicKey : federation.getPeer(sourceServerId)?.publicKey;

    if (!isSelfImport) {
      // Verify signature from source server
      const peer = federation.getPeer(sourceServerId);
      if (!peer) {
        return {
          success: false,
          error: `Unknown source server: ${sourceServerId}. Add as peer first.`
        };
      }

      if (peer.trustLevel === 'blocked') {
        return { success: false, error: `Peer ${sourceServerId} is blocked` };
      }

      if (requireVerifiedPeers && !['verified', 'trusted'].includes(peer.trustLevel)) {
        return {
          success: false,
          error: `Peer ${sourceServerId} is not verified or trusted`
        };
      }

      const isValid = federation.verify(manifest, signature, peer.publicKey);
      if (!isValid) {
        return {
          success: false,
          error: 'Invalid signature - manifest may have been tampered with'
        };
      }
    } else {
      // For self-import, verify our own signature
      const isValid = federation.verify(manifest, signature, federation.identity.publicKey);
      if (!isValid) {
        return {
          success: false,
          error: 'Invalid signature on self-import'
        };
      }
    }

    const binding = manifestBinding(manifest);
    if (binding.error) return { success: false, error: binding.error };

    // Check for duplicates
    const existingHashes = await this.getExistingContentHashes();
    const toHold = [];
    // The sender's ids of the memories that match the signed manifest, whether held now, pending or here already
    const carried = new Set();
    const results = {
      imported: 0,
      held: 0,
      skipped: 0,
      duplicates: [],
      errors: [],
      signatureErrors: []
    };

    for (const memory of memories) {
      const problem = memoryProblem(memory);
      if (problem) {
        // Reported as text, clipped: the id may be anything
        results.errors.push({ id: String(memory?.id).slice(0, 80), error: problem });
        continue;
      }

      // Worked out here from the content; the memory's own claims only have to agree
      const contentHash = generateContentHash(memory);
      const digest = memoryDigest(memory, sourceServerId);
      const mismatch = itemMismatch(binding, memory, { sourceServerId, contentHash, digest });
      if (mismatch) {
        results.errors.push({ id: memory.id, error: mismatch });
        continue;
      }
      carried.add(memory.id);

      // Check for duplicate
      if (existingHashes.has(contentHash)) {
        results.skipped++;
        results.duplicates.push({
          id: memory.id,
          contentHash,
          reason: 'Content already exists'
        });
        continue;
      }

      // An unsigned memory is only an error while signatures are required
      const verdict = memorySigningService.isSigned(memory)
        ? memorySigningService.verifyMemorySignature(memory, {
          contentHash,
          digest: binding.itemHashes && digest,
          signingWallet: manifest.signingWallet
        })
        : { valid: !requireSignatures, error: 'Memory not signed' };
      if (!verdict.valid) {
        results.signatureErrors.push({ id: memory.id, error: verdict.error || 'Invalid signature' });
        if (requireSignatures) continue;
      }

      if (options.dryRun) {
        results.imported++;
        continue;
      }

      // Held for review: approving writes it and records the content hash mapping (memory-inbox.js)
      toHold.push(prepareForImport(memory, federation.identity.serverId));
      existingHashes.add(contentHash);
    }

    if (toHold.length > 0) {
      const { held, skipped } = await this.inbox().propose(toHold.map(local => inboxProposal(local, `Imported from peer ${sourceServerId}`)));
      results.held = held.length;
      // Not held: already pending, recently approved or dismissed, or the inbox is full
      results.notHeld = skipped.map(({ index, reason }) => ({ id: toHold[index].provenance.originalId, reason }));
      results.skipped += skipped.length;
      console.log(`📥 Held ${held.length} memories from ${sourceServerId} for review in the memory inbox`);
    }

    // What the peer says about the supersessions of the memories it carried (memory-graph-review restate). A list
    // that is missing (an older release, a failed lookup) or full says nothing about what it no longer lists
    const listed = manifest.supersessions;
    const stated = receivedSupersessions(listed, carried, sourceServerId);
    const complete = Array.isArray(listed) && listed.length < MAX_SUPERSESSIONS;
    if (!options.dryRun && (stated.length > 0 || complete)) {
      results.supersessions = await this.review().restate({
        peer: sourceServerId,
        key: senderKey,
        stated,
        covered: complete ? [...carried].map(id => localIdOf(sourceServerId, id)) : []
      });
    }

    // Update sync state
    if (!options.dryRun && results.held > 0) {
      await this.updateSyncState(sourceServerId, {
        lastSync: new Date().toISOString(),
        memoriesImported: results.held,
        lastManifest: manifest
      });
    }

    return {
      success: true,
      dryRun: options.dryRun || false,
      source: sourceServerId,
      ...results,
      signatureErrors: results.signatureErrors.length > 0 ? results.signatureErrors : undefined
    };
  }

  /**
   * Take in a page of published memories (published-memory-reader.js). There is no manifest, so each record must
   * carry `signer`'s signature over the digest of every field kept here (contentSignature), with the content hash
   * recomputed from its content. What passes is held in the review inbox like any import; nothing is approved.
   * @param {Object[]} memories - The records as the hub sent them
   * @param {Object} options
   * @param {string} options.signer - The only wallet whose signature counts
   * @param {Set<string>} options.known - Content hashes already here; what is held is added
   * @returns {Promise<{held: number, stored: string[], rejected: Array<{id: string, error: string}>, full: boolean}>}
   *   `stored` are the content hashes now durably dealt with; `full` when the inbox could not take all of them
   */
  async receivePublished(memories, { signer, known }) {
    const federation = this.federationService();
    const ownId = federation.identity.serverId;
    const rejected = [];
    const toHold = [];
    const queued = new Set();

    for (const memory of memories) {
      const reject = (error) => rejected.push({ id: typeof memory?.id === 'string' ? memory.id.slice(0, 80) : '<invalid id>', error });
      const problem = memoryProblem(memory);
      if (problem) {
        reject(problem);
        continue;
      }
      const { sourceServerId } = memory.federation;
      if (typeof sourceServerId !== 'string' || !SERVER_ID.test(sourceServerId)) {
        reject('Invalid source server');
        continue;
      }
      const contentHash = generateContentHash(memory);
      if (memory.federation.contentHash !== contentHash) {
        reject('Content hash does not match the content');
        continue;
      }
      const verdict = memorySigningService.verifyMemorySignature(memory, {
        contentHash,
        digest: memoryDigest(memory, sourceServerId),
        signingWallet: signer
      });
      if (!verdict.valid) {
        reject(verdict.error);
        continue;
      }
      if (sourceServerId === ownId || known.has(contentHash) || queued.has(contentHash)) continue;
      if (federation.getPeer(sourceServerId)?.trustLevel === 'blocked') {
        reject(`Peer ${sourceServerId} is blocked`);
        continue;
      }
      queued.add(contentHash);
      toHold.push(prepareForImport(memory, ownId));
    }

    const { held, skipped } = toHold.length
      ? await this.inbox().propose(toHold.map(local => inboxProposal(local, `Published memory from ${local.provenance.sourceServerId}`)))
      : { held: [], skipped: [] };
    const unfit = new Set(skipped.filter(s => s.reason === 'inbox-full').map(s => s.index));
    const stored = toHold.filter((_, index) => !unfit.has(index)).map(local => local.provenance.contentHash);
    for (const hash of stored) known.add(hash);

    return { held: held.length, stored, rejected, full: unfit.size > 0 };
  }

  /**
   * Get content hashes of all local memories for deduplication
   */
  async getExistingContentHashes() {
    const neo4j = getNeo4jService();
    const hashes = new Set();

    if (!await neo4j.isAvailable()) {
      // Fallback: compute from memories
      const data = await memoryService.getAllMemories(0);
      for (const memory of data.memories || []) {
        hashes.add(generateContentHash(memory));
      }
      return hashes;
    }

    // Get stored hashes from Neo4j
    const result = await neo4j.read(`
      MATCH (m:Memory)
      WHERE m.contentHash IS NOT NULL
      RETURN m.contentHash as hash
    `);

    for (const row of result) {
      if (row.hash) hashes.add(row.hash);
    }

    // Also compute for memories without stored hash
    const unhashed = await neo4j.read(`
      MATCH (m:Memory)
      WHERE m.contentHash IS NULL
      RETURN m
    `);

    for (const row of unhashed) {
      if (row.m) {
        const memory = memoryService.formatMemoryFromNeo4j
          ? memoryService.formatMemoryFromNeo4j(row.m)
          : row.m.properties;
        if (memory) {
          hashes.add(generateContentHash(memory));
        }
      }
    }

    return hashes;
  }

  /**
   * Store content hash to local ID mapping for tracking provenance
   */
  async storeContentHashMapping(contentHash, localId, sourceServerId, sourceKey = null) {
    const neo4j = getNeo4jService();
    if (!await neo4j.isAvailable()) return;

    await neo4j.write(`
      MATCH (m:Memory {id: $localId})
      SET m.contentHash = $contentHash,
          m.federationSource = $sourceServerId,
          m.federationKey = $sourceKey
    `, { localId, contentHash, sourceServerId, sourceKey });
  }

  /**
   * Get sync state for a peer
   */
  async getSyncState(peerId) {
    const neo4j = getNeo4jService();
    if (!await neo4j.isAvailable()) return null;

    const result = await neo4j.read(`
      MATCH (s:${SYNC_NODE_LABEL} {peerId: $peerId})
      RETURN s
    `, { peerId });

    return result[0]?.s?.properties || null;
  }

  /**
   * Update sync state for a peer
   */
  async updateSyncState(peerId, state) {
    const neo4j = getNeo4jService();
    if (!await neo4j.isAvailable()) return;

    await neo4j.write(`
      MERGE (s:${SYNC_NODE_LABEL} {peerId: $peerId})
      SET s.lastSync = $lastSync,
          s.memoriesImported = COALESCE(s.memoriesImported, 0) + $memoriesImported,
          s.updatedAt = datetime()
    `, {
      peerId,
      lastSync: state.lastSync,
      memoriesImported: state.memoriesImported
    });
  }

  /**
   * Get all sync states
   */
  async getAllSyncStates() {
    const neo4j = getNeo4jService();
    if (!await neo4j.isAvailable()) return [];

    const result = await neo4j.read(`
      MATCH (s:${SYNC_NODE_LABEL})
      RETURN s
      ORDER BY s.lastSync DESC
    `);

    return result.map(r => r.s?.properties || null).filter(Boolean);
  }

  /**
   * Ask a peer for an export of its shared memories, with signed identity proof.
   * Resolves { success: true, data } with the export, or { success: false, error }.
   */
  async requestExport(peer, filters) {
    const federation = getFederationService();
    const response = await peerRequest(peer.endpoint, '/api/federation/memories/export', {
      body: { ...filters, requesterId: federation.identity.serverId },
      signedBy: federation,
      audience: peer.serverId,
      timeout: 60000,
      maxBytes: FEDERATION_MAX_MEMORY_IMPORT_SIZE // as large as an export this server accepts on /memories/import
    });

    if (!response.ok) {
      return { success: false, error: response.error || 'Failed to fetch from peer' };
    }
    if (!response.data?.success) {
      return { success: false, error: response.data?.error };
    }
    return { success: true, data: response.data.data };
  }

  /**
   * Perform delta sync with a peer
   * Only fetches memories modified since last sync
   */
  async deltaSync(peerId) {
    const { peer, error } = getFederationService().syncSource(peerId);
    if (error) return { success: false, error };

    // Get last sync timestamp
    const syncState = await this.getSyncState(peerId);
    const since = syncState?.lastSync || null;

    const exported = await this.requestExport(peer, { since });
    if (!exported.success) return exported;

    // Import the memories: the export must be the one this peer made
    return this.importMemories(exported.data, { skipDuplicates: true, expectedSource: peerId });
  }

  /**
   * Get sync statistics
   */
  async getStats() {
    const neo4j = getNeo4jService();

    const stats = {
      totalFederated: 0,
      bySource: {},
      syncStates: []
    };

    if (!await neo4j.isAvailable()) return stats;

    // Count federated memories
    const countResult = await neo4j.read(`
      MATCH (m:Memory)
      WHERE m.federationSource IS NOT NULL
      RETURN m.federationSource as source, count(m) as count
    `);

    for (const row of countResult) {
      if (row.source) {
        stats.bySource[row.source] = typeof row.count === 'object' ? row.count.toNumber() : row.count;
        stats.totalFederated += stats.bySource[row.source];
      }
    }

    // Get sync states
    stats.syncStates = await this.getAllSyncStates();

    return stats;
  }

  /**
   * Check what would be imported from a peer (dry run)
   */
  async previewImport(peerId, options = {}) {
    const { peer, error } = getFederationService().syncSource(peerId);
    if (error) return { success: false, error };

    const exported = await this.requestExport(peer, options);
    if (!exported.success) return exported;

    // Dry run import
    return this.importMemories(exported.data, { dryRun: true, expectedSource: peerId });
  }

  // ============================================
  // Bootstrap Methods (for void-mud federation)
  // ============================================

  /**
   * Get auth token for void-mud API calls
   * Signs a message with wallet and exchanges for session token
   */
  async getBootstrapAuthToken() {
    const federation = getFederationService();

    // Get primary wallet
    const groups = walletService.getWalletGroups();
    if (!groups?.length || !groups[0].addresses?.length) {
      return { success: false, error: 'No wallet configured' };
    }

    const primaryWallet = groups[0].addresses[0];
    const publicKey = primaryWallet.publicKey;

    // Create auth message
    const message = JSON.stringify({
      action: 'federation:auth',
      timestamp: Date.now(),
      serverId: federation.identity.serverId
    });

    // Sign the message
    const signResult = walletService.signMessage(publicKey, message);
    if (!signResult.success) {
      return { success: false, error: `Failed to sign: ${signResult.error}` };
    }

    // Exchange for session token via HTTP
    const response = await relayRequest('/api/federation/auth', {
      body: { publicKey, signature: signResult.signature, message },
      timeout: 30000
    });

    if (!response.ok) {
      // The hub's own error text, when it answered
      return { success: false, error: response.text || 'Request failed' };
    }

    const data = response.data;
    if (!data?.success) {
      return { success: false, error: data?.error };
    }

    return {
      success: true,
      sessionToken: data.sessionToken,
      expiresAt: data.expiresAt
    };
  }

  /**
   * Push bootstrap memories to void-mud
   * Only callable by treasury wallet
   *
   * @param {Object} options - Export options (passed to exportMemories)
   */
  async pushBootstrapMemories(options = {}) {
    // Get auth token
    const authResult = await this.getBootstrapAuthToken();
    if (!authResult.success) {
      return { success: false, error: `Auth failed: ${authResult.error}` };
    }

    // Export memories
    const exportData = await this.exportMemories(options);

    // Push to void-mud
    const response = await relayRequest('/api/federation/memories/bootstrap', {
      headers: { 'Authorization': `Bearer ${authResult.sessionToken}` },
      body: {
        memories: exportData.memories,
        metadata: {
          manifest: exportData.manifest,
          signature: exportData.signature,
          options
        }
      },
      timeout: 120000
    });

    if (!response.ok) {
      return { success: false, error: response.text || 'Push failed' };
    }

    const result = response.data || {};
    return {
      success: result.success,
      pushedAt: result.pushedAt,
      memoryCount: exportData.memories.length,
      error: result.error
    };
  }

  /**
   * Fetch bootstrap memories from void-mud
   * @param {Object} options - Import options
   * @param {boolean} options.dryRun - Don't actually import, just preview
   */
  async fetchBootstrapMemories(options = {}) {
    // Get auth token
    const authResult = await this.getBootstrapAuthToken();
    if (!authResult.success) {
      return { success: false, error: `Auth failed: ${authResult.error}` };
    }

    // Fetch from void-mud
    const response = await relayRequest('/api/federation/memories/bootstrap', {
      headers: { 'Authorization': `Bearer ${authResult.sessionToken}` },
      timeout: 120000,
      maxBytes: FEDERATION_MAX_MEMORY_IMPORT_SIZE
    });

    if (!response.ok) {
      return { success: false, error: response.text || 'Fetch failed' };
    }

    const data = response.data || {};

    if (!data.available) {
      return {
        success: true,
        available: false,
        message: data.message || 'No bootstrap memories available'
      };
    }

    // Reconstruct export format for import
    const exportData = {
      manifest: data.metadata?.manifest,
      signature: data.metadata?.signature,
      memories: data.memories
    };

    // Import the memories
    const importResult = await this.importMemories(exportData, {
      skipDuplicates: true,
      dryRun: options.dryRun
    });

    return {
      success: true,
      available: true,
      pushedAt: data.pushedAt,
      ...importResult
    };
  }

  /**
   * Check bootstrap memory availability (no auth required)
   */
  async checkBootstrapStatus() {
    const response = await relayRequest('/api/federation/memories/bootstrap/status');

    if (!response.ok) {
      return { success: false, error: 'Failed to check bootstrap status' };
    }

    return response.data;
  }
}

// Singleton instance
let instance = null;

function getMemorySyncService() {
  if (!instance) {
    instance = new MemorySyncService();
  }
  return instance;
}

// An approved federation item records which peer memory it came from (dedupe on later syncs) and the key that peer is
// held with, then asks the owner about the peer's supersessions it completes
// Graph review checks a peer's supersessions against the key the peer is held with now
require('../memory-graph-review').usePeerKeys((serverId) => getFederationService().heldKey(serverId));

registerApprovalHook('federation', async (item, memory) => {
  const sync = getMemorySyncService();
  const { sourceServerId, contentHash } = item.source;
  await sync.storeContentHashMapping(contentHash, memory.id, sourceServerId, sync.federationService().heldKey(sourceServerId));
  // Asking is not part of the approval: a failure here is logged and leaves the memory written
  await sync.review().settle(memory.id).catch(err => sync.log(`⚠️ Peer supersessions for ${memory.id} not checked: ${err.message}`));
});

module.exports = {
  MemorySyncService,
  getMemorySyncService,
  generateContentHash,
  memoryDigest
};
