// Memory sync between peers: export, import, delta sync, bootstrap memories, signed publishing and the token-gated routes

const express = require('express');
const { getFederationService } = require('../../services/federation/federation-service');
const { requireFederationRole, requirePeerTrustLevel } = require('../../middleware/federation-auth');
const { getMemorySyncService } = require('../../services/federation/memory-sync-service');
const tokenGate = require('../../services/federation/token-gate-service');
const { memoryOperationRateLimiter } = require('./rate-limits');
const { connectedRelayClient } = require('./shared');

const router = express.Router();

/**
 * Ensure memory sync service is initialized
 */
function ensureMemorySyncServiceInitialized() {
  return getMemorySyncService();
}

// POST /api/federation/memories/export - Export memories with filters
// Requires verified or trusted peer for trust-gated operations
router.post('/memories/export',
  requireFederationRole('peer'),
  requirePeerTrustLevel(['verified', 'trusted']),
  async (req, res) => {
    const { category, stage, tags, minImportance, since, limit } = req.body;

    const syncService = ensureMemorySyncServiceInitialized();
    const exportData = await syncService.exportMemories({
      category,
      stage,
      tags,
      minImportance,
      since,
      limit
    });

    res.json({
      success: true,
      data: exportData
    });
  });

// POST /api/federation/memories/import - Import memories from a peer export
// Requires verified or trusted peer for trust-gated operations
// Applies stricter rate limiting for memory operations
router.post('/memories/import',
  memoryOperationRateLimiter,
  requireFederationRole('peer'),
  requirePeerTrustLevel(['verified', 'trusted']),
  async (req, res) => {
    const { exportData, skipDuplicates, dryRun } = req.body;

    if (!exportData || !exportData.manifest || !exportData.memories) {
      return res.status(400).json({ success: false, error: 'exportData with manifest and memories required' });
    }

    // A peer hands over its own export (req.federationPeer); the owner may import any known peer's
    const syncService = ensureMemorySyncServiceInitialized();
    const result = await syncService.importMemories(exportData, {
      skipDuplicates: skipDuplicates !== false,
      dryRun: dryRun || false,
      expectedSource: req.federationPeer?.serverId
    });

    res.json(result);
  });

// GET /api/federation/memories/sync/stats - Get memory sync statistics
router.get('/memories/sync/stats', requireFederationRole('peer'), async (req, res) => {

  const syncService = ensureMemorySyncServiceInitialized();
  const stats = await syncService.getStats();

  res.json({
    success: true,
    stats
  });
});

// GET /api/federation/memories/sync/states - Get all sync states
router.get('/memories/sync/states', requireFederationRole('peer'), async (req, res) => {

  const syncService = ensureMemorySyncServiceInitialized();
  const states = await syncService.getAllSyncStates();

  res.json({
    success: true,
    states
  });
});

// GET /api/federation/memories/sync/:peerId - Get sync state for a specific peer
router.get('/memories/sync/:peerId', requireFederationRole('peer'), async (req, res) => {
  const { peerId } = req.params;

  const syncService = ensureMemorySyncServiceInitialized();
  const state = await syncService.getSyncState(peerId);

  res.json({
    success: true,
    peerId,
    state
  });
});

// POST /api/federation/memories/sync/:peerId - Perform delta sync with a peer
// Owner action: this server pulls from the peer (peers serve /memories/export)
router.post('/memories/sync/:peerId',
  requireFederationRole('admin'),
  async (req, res) => {
    const { peerId } = req.params;

    const syncService = ensureMemorySyncServiceInitialized();
    const federation = getFederationService();
    const peer = federation.getPeer(peerId);

    if (!peer) {
      return res.status(404).json({ success: false, error: 'Peer not found' });
    }

    const result = await syncService.deltaSync(peerId);
    res.json(result);
  });

// POST /api/federation/memories/sync/:peerId/preview - Preview what would be imported
// Owner action, as the sync itself
router.post('/memories/sync/:peerId/preview',
  requireFederationRole('admin'),
  async (req, res) => {
    const { peerId } = req.params;
    const { category, stage, tags, minImportance } = req.body;

    const syncService = ensureMemorySyncServiceInitialized();
    const result = await syncService.previewImport(peerId, {
      category,
      stage,
      tags,
      minImportance
    });

    res.json(result);
  });

// ============ Bootstrap Memory Routes (void-mud) ============

// GET /api/federation/memories/bootstrap/status - Check bootstrap availability
router.get('/memories/bootstrap/status', async (req, res) => {

  const syncService = ensureMemorySyncServiceInitialized();
  const status = await syncService.checkBootstrapStatus();

  res.json(status);
});

// POST /api/federation/memories/bootstrap/push - Push memories to void-mud (treasury only)
router.post('/memories/bootstrap/push', requireFederationRole('admin'), async (req, res) => {
  const { category, stage, tags, minImportance, limit } = req.body;

  const syncService = ensureMemorySyncServiceInitialized();
  const result = await syncService.pushBootstrapMemories({
    category,
    stage,
    tags,
    minImportance,
    limit
  });

  if (!result.success) {
    return res.status(400).json(result);
  }

  res.json(result);
});

// POST /api/federation/memories/bootstrap/fetch - Fetch memories from void-mud
router.post('/memories/bootstrap/fetch', requireFederationRole('admin'), async (req, res) => {
  const { dryRun } = req.body;

  const syncService = ensureMemorySyncServiceInitialized();
  const result = await syncService.fetchBootstrapMemories({
    dryRun: dryRun || false
  });

  if (!result.success) {
    return res.status(400).json(result);
  }

  res.json(result);
});

// ============ Signed Memory Publishing ============

// POST /api/federation/memories/publish - Publish signed memories to void-mud relay
router.post('/memories/publish', requireFederationRole('admin'), async (req, res) => {
  const { limit } = req.body;

  const relayClient = connectedRelayClient(res);
  if (!relayClient) return;

  const result = await relayClient.publishSignedMemories({
    limit: limit || undefined
  });

  res.json(result);
});

// ============ Token-Gated Memory Routes ============
// These endpoints require $CLAWED token holdings for access, proven by a signed wallet challenge
// (POST /token-gate/challenge); the same applies to the gated audio routes in audio-sync.js.
// Holding tokens buys the read (export) only: the routes that write here or make this server sync are
// owner actions like their ungated twins, so they need the admin role first.

// POST /api/federation/gated/memories/export - Token-gated memory export
router.post('/gated/memories/export',
  tokenGate.requireTokens('federation:read_memories'),
  async (req, res) => {
    const { category, stage, tags, minImportance, since, limit } = req.body;

    const syncService = ensureMemorySyncServiceInitialized();
    const exportData = await syncService.exportMemories({
      category,
      stage,
      tags,
      minImportance,
      since,
      limit
    });

    res.json({
      success: true,
      tokenGate: req.tokenGate,
      data: exportData
    });
  }
);

// POST /api/federation/gated/memories/import - Token-gated memory import (owner action)
router.post('/gated/memories/import',
  requireFederationRole('admin'),
  tokenGate.requireTokens('federation:write_memories'),
  async (req, res) => {
    const { exportData, skipDuplicates, dryRun } = req.body;

    if (!exportData || !exportData.manifest || !exportData.memories) {
      return res.status(400).json({ success: false, error: 'exportData with manifest and memories required' });
    }

    const syncService = ensureMemorySyncServiceInitialized();
    const result = await syncService.importMemories(exportData, {
      skipDuplicates: skipDuplicates !== false,
      dryRun: dryRun || false
    });

    res.json({
      ...result,
      tokenGate: req.tokenGate
    });
  }
);

// POST /api/federation/gated/memories/sync/:peerId - Token-gated delta sync (owner action)
router.post('/gated/memories/sync/:peerId',
  requireFederationRole('admin'),
  tokenGate.requireTokens('federation:sync_peers'),
  async (req, res) => {
    const { peerId } = req.params;

    const syncService = ensureMemorySyncServiceInitialized();
    const federation = getFederationService();
    const peer = federation.getPeer(peerId);

    if (!peer) {
      return res.status(404).json({ success: false, error: 'Peer not found' });
    }

    const result = await syncService.deltaSync(peerId);
    res.json({
      ...result,
      tokenGate: req.tokenGate
    });
  }
);

module.exports = router;
