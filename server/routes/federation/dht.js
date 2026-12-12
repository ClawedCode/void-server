// DHT routes: status, nodes, bootstrap, announcements, lookups and connecting to a peer by node ID

const express = require('express');
const { getFederationService } = require('../../services/federation/federation-service');
const { getDHTService, generateNodeId } = require('../../services/federation/dht-service');
const { getBootstrapNodes, addBootstrapNode, getFederationMode } = require('../../services/federation/bootstrap-nodes');
const { requireFederationRole } = require('../../middleware/federation-auth');
const { validateFederationEndpoint } = require('../../utils/endpoint-validation');
const { reconciledPeerService } = require('./shared');

const router = express.Router();

const isDHTMode = () => getFederationMode() === 'dht';

/**
 * The DHT service, started on first use (initialize() does nothing once it has run). Only call this
 * in DHT mode: in relay mode the DHT stays off (no bootstrap, no refresh job, no routing table on disk).
 */
const ensureDHTInitialized = () => getDHTService().initialize(getFederationService());

// Refuses DHT routes that act on the network or the routing table unless the mode is dht.
function requireDHTMode(req, res, next) {
  if (isDHTMode()) return next();
  res.status(409).json({
    success: false,
    enabled: false,
    mode: getFederationMode(),
    error: 'DHT is disabled (federation mode is not dht)'
  });
}
requireDHTMode.dhtModeOnly = true; // read by scripts/federation-access-table.js

// GET /api/federation/dht/status - Get DHT status (a disabled status outside DHT mode)
router.get('/dht/status', (req, res) => {

  if (!isDHTMode()) {
    return res.json({
      success: true,
      enabled: false,
      mode: getFederationMode(),
      nodeId: null,
      nodeCount: 0,
      bootstrapNodes: getBootstrapNodes().length,
      isBootstrapped: false,
      bucketStats: []
    });
  }

  const status = ensureDHTInitialized().getStatus();

  res.json({
    success: true,
    enabled: true,
    mode: 'dht',
    ...status
  });
});

// GET /api/federation/dht/nodes - Get all DHT nodes
router.get('/dht/nodes', (req, res) => {

  const nodes = isDHTMode() ? ensureDHTInitialized().getNodes() : [];

  res.json({
    success: true,
    enabled: isDHTMode(),
    count: nodes.length,
    nodes
  });
});

// POST /api/federation/dht/bootstrap - Bootstrap the DHT
router.post('/dht/bootstrap', requireFederationRole('admin'), requireDHTMode, async (req, res) => {

  const dht = ensureDHTInitialized();
  const result = await dht.bootstrap();

  res.json(result);
});

// POST /api/federation/dht/announce - Announce this node to the network
// Without a body it announces this node (owner action); with one it is a peer's signed announcement.
const adminUnlessPeerAnnouncement = (req, res, next) =>
  (req.body?.nodeId ? next() : requireFederationRole('admin')(req, res, next));
adminUnlessPeerAnnouncement.adminUnlessBodyField = 'nodeId'; // read by scripts/federation-access-table.js

router.post('/dht/announce', adminUnlessPeerAnnouncement, requireDHTMode, async (req, res) => {
  const { nodeId, endpoint, publicKey, signature } = req.body;

  // If called without body, announce ourselves
  if (!nodeId) {
    const dht = ensureDHTInitialized();
    const result = await dht.announce();
    return res.json(result);
  }

  // Otherwise, handle incoming announcement from peer

  if (!endpoint || !publicKey) {
    return res.status(400).json({ success: false, error: 'endpoint and publicKey required' });
  }

  const endpointCheck = validateFederationEndpoint(endpoint);
  if (!endpointCheck.ok) {
    return res.status(400).json({ success: false, error: endpointCheck.reason });
  }

  if (nodeId && generateNodeId(publicKey) !== nodeId.toLowerCase()) {
    return res.status(400).json({ success: false, error: 'nodeId does not match publicKey' });
  }

  const dht = ensureDHTInitialized();

  // Verify signed announcement if signature is present
  const requireSignedAnnouncements = process.env.DHT_REQUIRE_SIGNED_ANNOUNCEMENTS !== 'false';
  if (signature || requireSignedAnnouncements) {
    if (!signature) {
      return res.status(400).json({ success: false, error: 'Signed announcement required' });
    }
    const verification = dht.verifySignedAnnouncement(req.body);
    if (!verification.valid) {
      console.log(`❌ DHT announce rejected: ${verification.error}`);
      return res.status(400).json({ success: false, error: verification.error });
    }
  }

  const added = dht.handleAnnounce(req.body, { signed: Boolean(signature) });

  res.json({
    success: true,
    added,
    nodeId: dht.nodeId
  });
});

// POST /api/federation/dht/peer-push - Receive push notification of new peer
router.post('/dht/peer-push', requireDHTMode, (req, res) => {
  const { nodeId, endpoint, publicKey, serverId, signature } = req.body;

  if (!nodeId || !endpoint || !publicKey || !serverId) {
    return res.status(400).json({ success: false, error: 'nodeId, endpoint, publicKey, and serverId required' });
  }

  const endpointCheck = validateFederationEndpoint(endpoint);
  if (!endpointCheck.ok) {
    return res.status(400).json({ success: false, error: endpointCheck.reason });
  }

  if (generateNodeId(publicKey) !== nodeId.toLowerCase()) {
    return res.status(400).json({ success: false, error: 'nodeId does not match publicKey' });
  }

  const dht = ensureDHTInitialized();

  // Verify signed announcement if signature is present
  const requireSignedAnnouncements = process.env.DHT_REQUIRE_SIGNED_ANNOUNCEMENTS !== 'false';
  if (signature || requireSignedAnnouncements) {
    if (!signature) {
      return res.status(400).json({ success: false, error: 'Signed announcement required' });
    }
    const verification = dht.verifySignedAnnouncement(req.body);
    if (!verification.valid) {
      console.log(`❌ DHT peer-push rejected: ${verification.error}`);
      return res.status(400).json({ success: false, error: verification.error });
    }
  }

  const added = dht.handlePeerPush(req.body, { signed: Boolean(signature) });

  res.json({
    success: true,
    added
  });
});

// POST /api/federation/dht/find-node - Find nodes close to a target ID
router.post('/dht/find-node', requireDHTMode, (req, res) => {
  const { targetId, fromNodeId, fromEndpoint, fromPublicKey, fromServerId } = req.body;

  if (!targetId) {
    return res.status(400).json({ success: false, error: 'targetId required' });
  }

  if (fromEndpoint) {
    const endpointCheck = validateFederationEndpoint(fromEndpoint);
    if (!endpointCheck.ok) {
      return res.status(400).json({ success: false, error: endpointCheck.reason });
    }
  }

  if (fromNodeId && fromPublicKey && generateNodeId(fromPublicKey) !== fromNodeId.toLowerCase()) {
    return res.status(400).json({ success: false, error: 'fromNodeId does not match fromPublicKey' });
  }

  const dht = ensureDHTInitialized();
  const nodes = dht.handleFindNode(targetId, fromNodeId, fromEndpoint, fromPublicKey, fromServerId);

  res.json({
    success: true,
    nodes
  });
});

// POST /api/federation/dht/bootstrap-nodes - Add a bootstrap node
router.post('/dht/bootstrap-nodes', requireFederationRole('admin'), (req, res) => {
  const { endpoint, name } = req.body;

  if (!endpoint) {
    return res.status(400).json({ success: false, error: 'endpoint required' });
  }

  const endpointCheck = validateFederationEndpoint(endpoint);
  if (!endpointCheck.ok) {
    return res.status(400).json({ success: false, error: endpointCheck.reason });
  }

  addBootstrapNode(endpointCheck.origin, name);
  // A running DHT picks the new node up; in relay mode peer discovery reads the list each cycle
  if (isDHTMode()) ensureDHTInitialized().loadBootstrapNodes();

  res.json({
    success: true,
    bootstrapNodes: getBootstrapNodes()
  });
});

// GET /api/federation/dht/bootstrap-nodes - Get bootstrap nodes
router.get('/dht/bootstrap-nodes', (req, res) => {

  res.json({
    success: true,
    bootstrapNodes: getBootstrapNodes()
  });
});

// GET /api/federation/dht/lookup/:nodeId - Look up a node by ID
router.get('/dht/lookup/:nodeId', requireFederationRole('admin'), requireDHTMode, async (req, res) => {
  const { nodeId } = req.params;
  const allowPartial = req.query.partial !== 'false';

  const dht = ensureDHTInitialized();
  const result = await dht.lookupNode(nodeId, allowPartial);

  res.json({
    success: result.found,
    ...result
  });
});

// POST /api/federation/peers/connect-by-id - Connect to a peer by node ID
router.post('/peers/connect-by-id', requireFederationRole('admin'), requireDHTMode, async (req, res) => {
  const { nodeId } = req.body;

  if (!nodeId) {
    return res.status(400).json({ success: false, error: 'nodeId required' });
  }

  const dht = ensureDHTInitialized();
  const result = await dht.connectByNodeId(nodeId);

  if (!result.success) {
    return res.status(404).json(result);
  }

  // The peer answered, so it is at least 'seen'
  getFederationService().raiseTrust(result.peer.serverId, 'seen');
  await reconciledPeerService();

  res.json(result);
});

module.exports = router;
