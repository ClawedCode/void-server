// Audio sync between peers: export, import, delta sync, signed publishing and the token-gated routes

const express = require('express');
const { getFederationService } = require('../../services/federation/federation-service');
const { requireFederationRole, requirePeerTrustLevel, isFederationAdmin } = require('../../middleware/federation-auth');
const tokenGate = require('../../services/federation/token-gate-service');
const audioSyncService = require('../../services/federation/audio-sync-service');
const { connectedRelayClient } = require('./shared');
const { audioSampleRateLimiter } = require('./rate-limits');

const router = express.Router();

// POST /api/federation/audio/export - Export audio tracks with filters (the owner's may carry the sample files)
// Requires verified or trusted peer, as the memory export does
router.post('/audio/export',
  requireFederationRole('peer'),
  requirePeerTrustLevel(['verified', 'trusted']),
  async (req, res) => {
    const { mood, since, limit } = req.body;
    // The files themselves only for the owner's own export (to hand to a peer that cannot fetch them);
    // a peer fetches them by hash
    const includeSampleFiles = req.body.includeSampleFiles === true && !req.federationPeer && isFederationAdmin(req);

    const exportData = await audioSyncService.exportTracks({ mood, since, limit }, { includeSampleFiles });

    res.json({
      success: true,
      data: exportData
    });
  });

// GET /api/federation/audio/samples/:sha256 - A sample file a track this server exports may share, by its hash
// Same peers as the export: the importer fetches the files the signed manifest lists (audio-sample-share.js)
router.get('/audio/samples/:sha256',
  requireFederationRole('peer'),
  requirePeerTrustLevel(['verified', 'trusted']),
  audioSampleRateLimiter,
  async (req, res) => {
    const sample = await audioSyncService.exportableSample(req.params.sha256);
    if (!sample) return res.status(404).json({ success: false, error: 'No such sample file' });
    res.set({ 'Content-Type': 'application/octet-stream', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' });
    res.send(sample.bytes);
  });

// POST /api/federation/audio/import - Import audio tracks from a peer export
router.post('/audio/import', requireFederationRole('admin'), async (req, res) => {
  const { exportData, skipDuplicates, dryRun } = req.body;

  if (!exportData || !exportData.manifest || !exportData.tracks) {
    return res.status(400).json({ success: false, error: 'exportData with manifest and tracks required' });
  }

  const result = await audioSyncService.importTracks(exportData, {
    skipDuplicates: skipDuplicates !== false,
    dryRun: dryRun || false
  });

  res.json(result);
});

// GET /api/federation/audio/sync/stats - Get audio sync statistics (owner only: which peers it synced with)
router.get('/audio/sync/stats', requireFederationRole('admin'), async (req, res) => {

  const stats = await audioSyncService.getStats();

  res.json({
    success: true,
    stats
  });
});

// POST /api/federation/audio/sync/:peerId - Delta sync with a peer
router.post('/audio/sync/:peerId', requireFederationRole('admin'), async (req, res) => {
  const { peerId } = req.params;

  const federation = getFederationService();
  const peer = federation.getPeer(peerId);

  if (!peer) {
    return res.status(404).json({ success: false, error: 'Peer not found' });
  }

  const result = await audioSyncService.deltaSync(peerId);
  res.json(result);
});

// POST /api/federation/audio/publish - Publish signed audio tracks via relay
router.post('/audio/publish', requireFederationRole('admin'), async (req, res) => {
  const { limit, mood } = req.body;

  const relayClient = connectedRelayClient(res);
  if (!relayClient) return;

  const result = await relayClient.publishSignedAudio({ limit, mood });
  res.json(result);
});

// The token-gated routes: a wallet above the threshold may read (export). Importing and syncing write to
// this server's library, so they are owner actions like /audio/import and /audio/sync/:peerId.

// POST /api/federation/gated/audio/export - Token-gated audio export
router.post('/gated/audio/export',
  tokenGate.requireTokens('federation:read_memories'),
  async (req, res) => {
    const { mood, since, limit } = req.body;
    // The files themselves only for the owner's own export (to hand to a peer that cannot fetch them);
    // a peer fetches them by hash
    const includeSampleFiles = req.body.includeSampleFiles === true && !req.federationPeer && isFederationAdmin(req);

    const exportData = await audioSyncService.exportTracks({ mood, since, limit }, { includeSampleFiles });

    res.json({
      success: true,
      tokenGate: req.tokenGate,
      data: exportData
    });
  }
);

// POST /api/federation/gated/audio/import - Token-gated audio import (owner action)
router.post('/gated/audio/import',
  requireFederationRole('admin'),
  tokenGate.requireTokens('federation:write_memories'),
  async (req, res) => {
    const { exportData, skipDuplicates, dryRun } = req.body;

    if (!exportData || !exportData.manifest || !exportData.tracks) {
      return res.status(400).json({ success: false, error: 'exportData with manifest and tracks required' });
    }

    const result = await audioSyncService.importTracks(exportData, {
      skipDuplicates: skipDuplicates !== false,
      dryRun: dryRun || false
    });

    res.json({
      ...result,
      tokenGate: req.tokenGate
    });
  }
);

// POST /api/federation/gated/audio/sync/:peerId - Token-gated audio sync (owner action)
router.post('/gated/audio/sync/:peerId',
  requireFederationRole('admin'),
  tokenGate.requireTokens('federation:sync_peers'),
  async (req, res) => {
    const { peerId } = req.params;

    const federation = getFederationService();
    const peer = federation.getPeer(peerId);

    if (!peer) {
      return res.status(404).json({ success: false, error: 'Peer not found' });
    }

    const result = await audioSyncService.deltaSync(peerId);
    res.json({
      ...result,
      tokenGate: req.tokenGate
    });
  }
);

module.exports = router;
