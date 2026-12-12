// This server's identity and the peer list: manifest, identity, display name, add and remove peers

const express = require('express');
const { getFederationService } = require('../../services/federation/federation-service');
const { requireFederationRole } = require('../../middleware/federation-auth');
const { validateFederationEndpoint } = require('../../utils/endpoint-validation');
const { peerRequest } = require('../../services/federation/peer-http');
const audit = require('../../services/audit-log');
const { reconciledPeerService } = require('./shared');

const router = express.Router();

// GET /api/federation/manifest - Get this server's public manifest
router.get('/manifest', (req, res) => {

  const federation = getFederationService();
  const manifest = federation.getManifest();

  res.json({
    success: true,
    manifest
  });
});

// GET /api/federation/identity - Get server identity (public info only)
router.get('/identity', (req, res) => {

  const federation = getFederationService();

  res.json({
    success: true,
    serverId: federation.identity.serverId,
    publicKey: federation.identity.publicKey,
    customName: federation.identity.customName || null,
    createdAt: federation.identity.createdAt
  });
});

// PUT /api/federation/identity/name - Set custom server display name
router.put('/identity/name', requireFederationRole('admin'), (req, res) => {
  const { name } = req.body;

  const federation = getFederationService();
  const result = federation.setCustomName(name);

  if (!result.success) {
    return res.status(400).json(result);
  }

  res.json(result);
});

// GET /api/federation/peers - List all known peers
router.get('/peers', (req, res) => {

  const federation = getFederationService();
  const peers = federation.getAllPeers();

  res.json({
    success: true,
    count: peers.length,
    peers: peers.map(peer => ({
      serverId: peer.serverId,
      publicKey: peer.publicKey,
      endpoint: peer.endpoint,
      version: peer.version,
      capabilities: peer.capabilities,
      trustLevel: peer.trustLevel,
      healthScore: peer.healthScore,
      lastSeen: peer.lastSeen
    }))
  });
});

// POST /api/federation/peers - Add a new peer
router.post('/peers', requireFederationRole('admin'), async (req, res) => {
  const { endpoint } = req.body;

  if (!endpoint) {
    return res.status(400).json({ success: false, error: 'endpoint required' });
  }

  const endpointCheck = validateFederationEndpoint(endpoint);
  if (!endpointCheck.ok) {
    return res.status(400).json({ success: false, error: endpointCheck.reason });
  }

  // Fetch manifest from peer
  const response = await peerRequest(endpointCheck.origin, '/api/federation/manifest', { headers: { 'Accept': 'application/json' } });

  if (!response.ok) {
    console.log(`❌ Failed to fetch peer manifest: ${response.error}`);
    return res.status(400).json({
      success: false,
      error: `Could not reach peer at ${endpoint}`
    });
  }

  const data = response.data;

  if (!data?.success || typeof data.manifest?.serverId !== 'string' || !data.manifest.serverId) {
    return res.status(400).json({
      success: false,
      error: 'Invalid manifest response from peer'
    });
  }

  const federation = getFederationService();
  if (federation.hasKeyConflict(data.manifest)) {
    console.log(`❌ ${endpoint} answers as ${data.manifest.serverId} with a different public key than the one held`);
    return res.status(409).json({
      success: false,
      error: `Peer ${data.manifest.serverId} is already known with a different public key. Remove it first if you want to accept the key this endpoint reports.`
    });
  }
  // The owner named this endpoint and the server there answered: a known peer moves to it
  const peer = federation.addPeer(data.manifest, endpointCheck.origin, { byOwner: true, reached: true });

  console.log(`✅ Added peer: ${peer.serverId}`);
  audit.record(req, 'federation.peer.add', peer.serverId, { endpoint: peer.endpoint });

  res.json({
    success: true,
    peer: {
      serverId: peer.serverId,
      publicKey: peer.publicKey,
      endpoint: peer.endpoint,
      version: peer.version,
      capabilities: peer.capabilities,
      trustLevel: peer.trustLevel
    }
  });
});

// DELETE /api/federation/peers/:serverId - Remove a peer
router.delete('/peers/:serverId', requireFederationRole('admin'), async (req, res) => {
  const { serverId } = req.params;

  const removed = getFederationService().removePeer(serverId);
  await reconciledPeerService();

  if (!removed) {
    return res.status(404).json({ success: false, error: 'Peer not found' });
  }

  audit.record(req, 'federation.peer.remove', serverId);
  res.json({ success: true, message: `Peer ${serverId} removed` });
});

module.exports = router;
