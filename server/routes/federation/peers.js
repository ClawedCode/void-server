// Peer management under /peers/neo4j
// The /peers/neo4j paths are historical: peers, trust and blocks live in the federation service
// (data/federation/peers.json), which copies each change to Neo4j (see peer-service.js). Every
// route here reads and writes that one store and waits for the copy.

const express = require('express');
const { getFederationService, TRUST_LEVELS } = require('../../services/federation-service');
const { requireFederationRole } = require('../../middleware/federation-auth');
const { validateFederationEndpoint } = require('../../utils/endpoint-validation');
const audit = require('../../services/audit-log');
const { ensurePeerServiceInitialized, reconciledPeerService } = require('./shared');

const router = express.Router();

// POST /api/federation/peers/neo4j - Add/update a peer
// trustLevel can raise an existing peer's trust or block it; PUT .../trust lowers it, .../unblock unblocks
router.post('/peers/neo4j', requireFederationRole('admin'), async (req, res) => {
  const { serverId, publicKey, endpoint, version, capabilities, plugins, trustLevel = 'unknown' } = req.body;

  if (!serverId || !publicKey || !endpoint) {
    return res.status(400).json({ success: false, error: 'serverId, publicKey, and endpoint required' });
  }

  if (!TRUST_LEVELS.includes(trustLevel)) {
    return res.status(400).json({ success: false, error: `trustLevel must be one of: ${TRUST_LEVELS.join(', ')}` });
  }

  const endpointCheck = validateFederationEndpoint(endpoint);
  if (!endpointCheck.ok) {
    return res.status(400).json({ success: false, error: endpointCheck.reason });
  }

  const federation = getFederationService();
  // The owner entered this key: it replaces the one held for a known peer, whose trust starts again at trustLevel
  federation.addPeer({ serverId, publicKey, version, capabilities, plugins }, endpoint, { trustLevel, acceptKey: true });
  const peer = trustLevel === 'blocked' ? federation.blockPeer(serverId) : federation.getPeer(serverId);
  await reconciledPeerService();
  audit.record(req, 'federation.peer.add', serverId, { endpoint, trustLevel });

  res.json({
    success: true,
    peer
  });
});

// DELETE /api/federation/peers/neo4j/:serverId - Delete a peer
router.delete('/peers/neo4j/:serverId', requireFederationRole('admin'), async (req, res) => {
  const { serverId } = req.params;

  const deleted = getFederationService().removePeer(serverId);
  await reconciledPeerService();

  if (!deleted) {
    return res.status(404).json({ success: false, error: 'Peer not found' });
  }

  audit.record(req, 'federation.peer.remove', serverId);
  res.json({
    success: true,
    message: `Peer ${serverId} deleted`
  });
});

// GET /api/federation/peers/neo4j - Get all peers
router.get('/peers/neo4j', async (req, res) => {

  await reconciledPeerService();
  const peers = getFederationService().listPeers({
    includeBlocked: req.query.includeBlocked === 'true'
  });

  res.json({
    success: true,
    count: peers.length,
    peers
  });
});

// GET /api/federation/peers/neo4j/healthy - Get healthy peers
router.get('/peers/neo4j/healthy', async (req, res) => {

  const minHealth = Math.max(0, Math.min(1, parseFloat(req.query.minHealth) || 0.5));
  await reconciledPeerService();
  const peers = getFederationService().listPeers({ minHealthScore: minHealth });

  res.json({
    success: true,
    count: peers.length,
    peers
  });
});

// GET /api/federation/peers/neo4j/trusted - Get trusted peers
router.get('/peers/neo4j/trusted', async (req, res) => {

  await reconciledPeerService();
  const peers = getFederationService().listPeers({ trustLevel: 'trusted' });

  res.json({
    success: true,
    count: peers.length,
    peers
  });
});

// GET /api/federation/peers/neo4j/stats - Get peer statistics
router.get('/peers/neo4j/stats', async (req, res) => {

  const peerService = await reconciledPeerService();
  const stats = await peerService.getStats();

  res.json({
    success: true,
    stats
  });
});

// GET /api/federation/peers/neo4j/graph - Get trust graph for visualization
router.get('/peers/neo4j/graph', async (req, res) => {

  const peerService = await reconciledPeerService();
  const graph = await peerService.getTrustGraph();

  res.json({
    success: true,
    ...graph
  });
});

// GET /api/federation/peers/neo4j/:serverId - Get a specific peer
router.get('/peers/neo4j/:serverId', async (req, res) => {
  const { serverId } = req.params;

  await reconciledPeerService();
  const peer = getFederationService().getPeer(serverId);

  if (!peer) {
    return res.status(404).json({ success: false, error: 'Peer not found' });
  }

  res.json({
    success: true,
    peer
  });
});

// GET /api/federation/peers/neo4j/:serverId/trust-score - Get peer trust score
router.get('/peers/neo4j/:serverId/trust-score', async (req, res) => {
  const { serverId } = req.params;

  const peerService = await reconciledPeerService();
  const trustScore = await peerService.calculateTrustScore(serverId);

  res.json({
    success: true,
    serverId,
    trustScore
  });
});

// PUT /api/federation/peers/neo4j/:serverId/trust - Update peer trust level
router.put('/peers/neo4j/:serverId/trust', requireFederationRole('admin'), async (req, res) => {
  const { serverId } = req.params;
  const { trustLevel } = req.body;

  if (!trustLevel) {
    return res.status(400).json({ success: false, error: 'trustLevel required' });
  }

  const federation = getFederationService();

  if (trustLevel !== 'blocked' && federation.getPeer(serverId)?.trustLevel === 'blocked') {
    return res.status(409).json({ success: false, error: 'Peer is blocked: unblock it first' });
  }

  const peer = federation.setTrustLevel(serverId, trustLevel);

  if (!peer) {
    return res.status(404).json({ success: false, error: 'Peer not found or invalid trust level' });
  }

  await reconciledPeerService();
  audit.record(req, 'federation.peer.trust', serverId, { trustLevel });

  res.json({
    success: true,
    peer
  });
});

// POST /api/federation/peers/neo4j/:serverId/block - Block a peer
router.post('/peers/neo4j/:serverId/block', requireFederationRole('admin'), async (req, res) => {
  const { serverId } = req.params;
  const { reason } = req.body || {};

  const federation = getFederationService();
  const peer = federation.blockPeer(serverId, reason);

  if (!peer) {
    return res.status(404).json({ success: false, error: 'Peer not found' });
  }
  await reconciledPeerService();
  audit.record(req, 'federation.peer.block', serverId, { reason });

  res.json({
    success: true,
    peer
  });
});

// POST /api/federation/peers/neo4j/:serverId/unblock - Unblock a peer
router.post('/peers/neo4j/:serverId/unblock', requireFederationRole('admin'), async (req, res) => {
  const { serverId } = req.params;

  const federation = getFederationService();
  const peer = federation.unblockPeer(serverId);

  if (!peer) {
    return res.status(404).json({ success: false, error: 'Peer not found' });
  }
  await reconciledPeerService();
  audit.record(req, 'federation.peer.unblock', serverId);

  res.json({
    success: true,
    peer
  });
});

// POST /api/federation/peers/neo4j/:serverId/trust-relationship - Create trust relationship
router.post('/peers/neo4j/:serverId/trust-relationship', requireFederationRole('admin'), async (req, res) => {
  const { serverId } = req.params;
  const { targetServerId } = req.body;

  if (!targetServerId) {
    return res.status(400).json({ success: false, error: 'targetServerId required' });
  }

  const peerService = ensurePeerServiceInitialized();
  const created = await peerService.createTrustRelationship(serverId, targetServerId);
  if (created) audit.record(req, 'federation.peer.trust-relationship', serverId, { targetServerId });

  res.json({
    success: created,
    from: serverId,
    to: targetServerId
  });
});

// POST /api/federation/peers/neo4j/sync - Reconcile the Neo4j copy of the peers with the peer store
router.post('/peers/neo4j/sync', requireFederationRole('admin'), async (req, res) => {

  const federation = getFederationService();
  const reconciled = await ensurePeerServiceInitialized().reconcile(federation);

  if (!reconciled) {
    return res.status(503).json({ success: false, error: 'Neo4j is not reachable: the peers are copied to it once it is' });
  }

  res.json({
    success: true,
    synced: federation.getAllPeers().length
  });
});

// POST /api/federation/peers/neo4j/health-check - Run health checks
router.post('/peers/neo4j/health-check', requireFederationRole('admin'), async (req, res) => {

  const peerService = ensurePeerServiceInitialized();
  await peerService.runHealthChecks();

  const stats = await peerService.getStats();

  res.json({
    success: true,
    stats
  });
});

// POST /api/federation/peers/neo4j/cleanup - Clean up duplicate peers
router.post('/peers/neo4j/cleanup', requireFederationRole('admin'), async (req, res) => {

  const federation = getFederationService();
  const peerService = ensurePeerServiceInitialized();
  await peerService.cleanupDuplicateServerIds();
  await peerService.reconcile(federation);

  res.json({
    success: true,
    message: 'Cleanup complete',
    count: federation.getAllPeers().length
  });
});

module.exports = router;
