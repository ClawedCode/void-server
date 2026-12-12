/**
 * Federation API Routes
 *
 * Provides REST endpoints for server-to-server federation:
 * - Server manifest/discovery
 * - Peer management
 * - Challenge-response verification
 * - Secure messaging
 */

const express = require('express');
const rateLimit = require('express-rate-limit');
const router = express.Router();
const { getFederationService, TRUST_LEVELS } = require('../services/federation-service');
const { getDHTService, generateNodeId } = require('../services/dht-service');
const { getBootstrapNodes, addBootstrapNode, getFederationMode } = require('../services/federation/bootstrap-nodes');
const { getPeerService } = require('../services/peer-service');
const { getNeo4jService } = require('../services/neo4j-service');
const { requireFederationAuth, requireFederationRole, requirePeerTrustLevel } = require('../middleware/federation-auth');
const { validateFederationEndpoint } = require('../utils/endpoint-validation');
const { peerRequest } = require('../services/federation/peer-http');
const audit = require('../services/audit-log');

// Rate limiting configuration (can be overridden via environment variables)
// Bounded env var parser to prevent DoS via misconfiguration
function boundedInt(envVar, defaultVal, min, max) {
  const val = parseInt(process.env[envVar], 10);
  if (isNaN(val)) return defaultVal;
  return Math.max(min, Math.min(max, val));
}

const RATE_LIMIT_WINDOW_MS = boundedInt('FEDERATION_RATE_LIMIT_WINDOW_MS', 60000, 1000, 3600000); // 1 minute
const RATE_LIMIT_MAX = boundedInt('FEDERATION_RATE_LIMIT_MAX', 60, 1, 1000); // 60 requests per window
const RATE_LIMIT_MEMORY_MAX = boundedInt('FEDERATION_RATE_LIMIT_MEMORY_MAX', 10, 1, 100); // 10 memory ops per window

// Body size limits (FEDERATION_MAX_BODY_SIZE, FEDERATION_MAX_MEMORY_IMPORT_SIZE) are enforced by the
// app-wide JSON parser, which reads the body before this router runs: middleware/body-parser.js

// General rate limiter for federation routes
// Uses default IP-based key generator which handles IPv6 properly
const federationRateLimiter = rateLimit({
  windowMs: RATE_LIMIT_WINDOW_MS,
  max: RATE_LIMIT_MAX,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res) => {
    console.log(`⚠️ Federation rate limit exceeded for ${req.ip}`);
    res.status(429).json({
      success: false,
      error: 'Too many requests. Please slow down.',
      retryAfter: Math.ceil(RATE_LIMIT_WINDOW_MS / 1000)
    });
  }
});

// Stricter rate limiter for memory operations
const memoryOperationRateLimiter = rateLimit({
  windowMs: RATE_LIMIT_WINDOW_MS,
  max: RATE_LIMIT_MEMORY_MAX,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res) => {
    console.log(`⚠️ Memory operation rate limit exceeded for ${req.ip}`);
    res.status(429).json({
      success: false,
      error: 'Too many memory operations. Please slow down.',
      retryAfter: Math.ceil(RATE_LIMIT_WINDOW_MS / 1000)
    });
  }
});

const FEDERATION_PUBLIC_PATHS = new Set(['/manifest', '/identity', '/ping']);

// Apply rate limiting and auth middleware to all routes
router.use(federationRateLimiter);
router.use(requireFederationAuth({ allowPaths: FEDERATION_PUBLIC_PATHS }));

// GET /api/federation/manifest - Get this server's public manifest
router.get('/manifest', (req, res) => {
  console.log(`🌐 GET /api/federation/manifest`);

  const federation = getFederationService();
  const manifest = federation.getManifest();

  res.json({
    success: true,
    manifest
  });
});

// GET /api/federation/identity - Get server identity (public info only)
router.get('/identity', (req, res) => {
  console.log(`🌐 GET /api/federation/identity`);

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
  console.log(`🌐 PUT /api/federation/identity/name name=${name || '(clear)'}`);

  const federation = getFederationService();
  const result = federation.setCustomName(name);

  if (!result.success) {
    return res.status(400).json(result);
  }

  res.json(result);
});

// GET /api/federation/peers - List all known peers
router.get('/peers', (req, res) => {
  console.log(`🌐 GET /api/federation/peers`);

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
  console.log(`🌐 POST /api/federation/peers endpoint=${endpoint}`);

  if (!endpoint) {
    return res.status(400).json({ success: false, error: 'endpoint required' });
  }

  const endpointCheck = validateFederationEndpoint(endpoint);
  if (!endpointCheck.ok) {
    return res.status(400).json({ success: false, error: endpointCheck.reason });
  }

  // Fetch manifest from peer
  const response = await peerRequest(endpoint, '/api/federation/manifest', { headers: { 'Accept': 'application/json' } });

  if (!response.ok) {
    console.log(`❌ Failed to fetch peer manifest: ${response.error}`);
    return res.status(400).json({
      success: false,
      error: `Could not reach peer at ${endpoint}`
    });
  }

  const data = response.data;

  if (!data?.success || !data.manifest) {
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
  const peer = federation.addPeer(data.manifest, endpoint);

  console.log(`✅ Added peer: ${peer.serverId}`);
  audit.record(req, 'federation.peer.add', peer.serverId, { endpoint });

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
  console.log(`🌐 DELETE /api/federation/peers/${serverId}`);

  const removed = getFederationService().removePeer(serverId);
  await reconciledPeerService();

  if (!removed) {
    return res.status(404).json({ success: false, error: 'Peer not found' });
  }

  audit.record(req, 'federation.peer.remove', serverId);
  res.json({ success: true, message: `Peer ${serverId} removed` });
});

// POST /api/federation/verify/challenge - Generate a challenge for a peer
router.post('/verify/challenge', (req, res) => {
  console.log(`🌐 POST /api/federation/verify/challenge`);

  const federation = getFederationService();
  const { serverId } = req.body || {};
  const challenge = federation.createChallenge(serverId);

  res.json({
    success: true,
    challenge,
    serverId: federation.identity.serverId,
    publicKey: federation.identity.publicKey
  });
});

// POST /api/federation/verify/respond - Respond to a challenge from another server
router.post('/verify/respond', (req, res) => {
  const { challenge } = req.body;
  console.log(`🌐 POST /api/federation/verify/respond`);

  if (!challenge) {
    return res.status(400).json({ success: false, error: 'challenge required' });
  }

  const federation = getFederationService();
  const response = federation.answerChallenge(challenge);

  res.json({
    success: true,
    response,
    serverId: federation.identity.serverId,
    publicKey: federation.identity.publicKey
  });
});

// POST /api/federation/verify/complete - Verify a peer's challenge response
router.post('/verify/complete', (req, res) => {
  const { serverId, challenge, response } = req.body;
  console.log(`🌐 POST /api/federation/verify/complete serverId=${serverId}`);

  if (!serverId || !challenge || !response) {
    return res.status(400).json({ success: false, error: 'serverId, challenge, and response required' });
  }

  const federation = getFederationService();
  const peer = federation.getPeer(serverId);

  if (!peer) {
    return res.status(404).json({ success: false, error: 'Peer not found' });
  }

  // Proving a key does not lift a block: only the owner unblocks
  if (peer.trustLevel === 'blocked') {
    console.log(`❌ Peer ${serverId} verification refused: blocked`);
    return res.status(403).json({ success: false, verified: false, trustLevel: 'blocked', error: 'Peer is blocked' });
  }

  const isValid = federation.verifyChallenge(challenge, response, peer.publicKey, serverId);

  if (isValid) {
    federation.raiseTrust(serverId, 'verified');
    console.log(`✅ Peer ${serverId} verified`);
  } else {
    console.log(`❌ Peer ${serverId} verification failed`);
  }

  res.json({
    success: isValid,
    verified: isValid,
    trustLevel: peer.trustLevel
  });
});

// POST /api/federation/message - Receive an encrypted message from a peer
router.post('/message', async (req, res) => {
  const { fromServerId, encrypted, signature } = req.body;
  console.log(`🌐 POST /api/federation/message from=${fromServerId}`);

  if (!fromServerId || !encrypted || !signature) {
    return res.status(400).json({ success: false, error: 'fromServerId, encrypted, and signature required' });
  }

  const federation = getFederationService();
  const peer = federation.getPeer(fromServerId);

  if (!peer) {
    return res.status(404).json({ success: false, error: 'Unknown peer' });
  }

  // Verify signature
  if (!federation.verify(encrypted, signature, peer.publicKey)) {
    console.log(`❌ Invalid signature from ${fromServerId}`);
    return res.status(401).json({ success: false, error: 'Invalid signature' });
  }

  if (peer.trustLevel === 'blocked') {
    console.log(`❌ Message from ${fromServerId} refused: blocked`);
    return res.status(403).json({ success: false, error: 'Peer is blocked' });
  }

  // Decrypt message
  const message = federation.decrypt(encrypted, peer.publicKey);

  if (!message) {
    console.log(`❌ Failed to decrypt message from ${fromServerId}`);
    return res.status(400).json({ success: false, error: 'Decryption failed' });
  }

  console.log(`✅ Received message from ${fromServerId}: ${message.type || 'unknown type'}`);

  // Handle different message types
  const response = await handleFederationMessage(message, peer, federation);

  res.json({
    success: true,
    response
  });
});

// POST /api/federation/ping - Simple health check from a peer
router.post('/ping', (req, res) => {
  const { fromServerId } = req.body;
  console.log(`🌐 POST /api/federation/ping from=${fromServerId || 'unknown'}`);

  const federation = getFederationService();

  if (fromServerId) {
    federation.updatePeerHealth(fromServerId, true);
  }

  res.json({
    success: true,
    serverId: federation.identity.serverId,
    timestamp: new Date().toISOString(),
    uptime: process.uptime()
  });
});

// POST /api/federation/secure-message - Send a secure message to a peer
router.post('/secure-message', requireFederationRole('admin'), async (req, res) => {
  const { serverId, message } = req.body;
  console.log(`🌐 POST /api/federation/secure-message to=${serverId}`);

  if (!serverId || !message) {
    return res.status(400).json({ success: false, error: 'serverId and message required' });
  }

  const federation = getFederationService();
  const result = await federation.sendSecureMessage(serverId, message);

  if (!result.success) {
    return res.status(400).json(result);
  }

  res.json(result);
});

// POST /api/federation/verify-peer - Perform mutual verification with a peer
router.post('/verify-peer', requireFederationRole('admin'), async (req, res) => {
  const { serverId } = req.body;
  console.log(`🌐 POST /api/federation/verify-peer serverId=${serverId}`);

  if (!serverId) {
    return res.status(400).json({ success: false, error: 'serverId required' });
  }

  const federation = getFederationService();
  const result = await federation.verifyPeer(serverId);

  if (!result.success) {
    return res.status(400).json(result);
  }

  res.json(result);
});

// POST /api/federation/test-crypto - Test encryption/decryption (for debugging)
router.post('/test-crypto', requireFederationRole('admin'), (req, res) => {
  console.log(`🌐 POST /api/federation/test-crypto`);

  const federation = getFederationService();

  // Test self-encryption/decryption
  const testMessage = {
    type: 'test',
    data: 'Hello, secure world!',
    timestamp: Date.now()
  };

  // Encrypt for ourselves (using our own public key)
  const encrypted = federation.encrypt(testMessage, federation.identity.publicKey);
  if (!encrypted) {
    return res.status(500).json({ success: false, error: 'Encryption failed' });
  }

  // Decrypt
  const decrypted = federation.decrypt(encrypted, federation.identity.publicKey);
  if (!decrypted) {
    return res.status(500).json({ success: false, error: 'Decryption failed' });
  }

  // Verify the message matches
  const matches = JSON.stringify(testMessage) === JSON.stringify(decrypted);

  // Test signing
  const signature = federation.sign(testMessage);
  const verified = federation.verify(testMessage, signature, federation.identity.publicKey);

  res.json({
    success: true,
    encryption: {
      original: testMessage,
      encrypted: { nonce: encrypted.nonce.slice(0, 16) + '...', ciphertext: encrypted.ciphertext.slice(0, 16) + '...' },
      decrypted,
      matches
    },
    signing: {
      signature: signature.slice(0, 16) + '...',
      verified
    }
  });
});

// ============ DHT Routes ============

const isDHTMode = () => getFederationMode() === 'dht';

/**
 * The DHT service, started on first use. Only call this in DHT mode: in relay mode the DHT stays
 * off (no bootstrap, no refresh job, no routing table on disk).
 */
function ensureDHTInitialized() {
  const dht = getDHTService();
  if (!dht.nodeId) {
    dht.initialize(getFederationService());
  }
  return dht;
}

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

// GET /api/federation/dht/status - Get DHT status (a disabled status outside DHT mode)
router.get('/dht/status', (req, res) => {
  console.log(`🌐 GET /api/federation/dht/status`);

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
  console.log(`🌐 GET /api/federation/dht/nodes`);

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
  console.log(`🌐 POST /api/federation/dht/bootstrap`);

  const dht = ensureDHTInitialized();
  const result = await dht.bootstrap();

  res.json(result);
});

// POST /api/federation/dht/announce - Announce this node to the network
// Without a body it announces this node (owner action); with one it is a peer's signed announcement.
const adminUnlessPeerAnnouncement = (req, res, next) =>
  (req.body?.nodeId ? next() : requireFederationRole('admin')(req, res, next));

router.post('/dht/announce', adminUnlessPeerAnnouncement, requireDHTMode, async (req, res) => {
  const { nodeId, endpoint, publicKey, serverId, signature } = req.body;

  // If called without body, announce ourselves
  if (!nodeId) {
    console.log(`🌐 POST /api/federation/dht/announce (self)`);
    const dht = ensureDHTInitialized();
    const result = await dht.announce();
    return res.json(result);
  }

  // Otherwise, handle incoming announcement from peer
  console.log(`🌐 POST /api/federation/dht/announce from=${serverId}`);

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

  const added = dht.handleAnnounce(req.body);

  res.json({
    success: true,
    added,
    nodeId: dht.nodeId
  });
});

// POST /api/federation/dht/peer-push - Receive push notification of new peer
router.post('/dht/peer-push', requireDHTMode, (req, res) => {
  const { nodeId, endpoint, publicKey, serverId, signature } = req.body;
  console.log(`🌐 POST /api/federation/dht/peer-push from=${serverId}`);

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

  const added = dht.handlePeerPush(req.body);

  res.json({
    success: true,
    added
  });
});

// POST /api/federation/dht/find-node - Find nodes close to a target ID
router.post('/dht/find-node', requireDHTMode, (req, res) => {
  const { targetId, fromNodeId, fromEndpoint, fromPublicKey, fromServerId } = req.body;
  console.log(`🌐 POST /api/federation/dht/find-node target=${targetId?.slice(0, 16)}...`);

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
  console.log(`🌐 POST /api/federation/dht/bootstrap-nodes endpoint=${endpoint}`);

  if (!endpoint) {
    return res.status(400).json({ success: false, error: 'endpoint required' });
  }

  const endpointCheck = validateFederationEndpoint(endpoint);
  if (!endpointCheck.ok) {
    return res.status(400).json({ success: false, error: endpointCheck.reason });
  }

  addBootstrapNode(endpoint, name);
  // A running DHT picks the new node up; in relay mode peer discovery reads the list each cycle
  if (isDHTMode()) ensureDHTInitialized().loadBootstrapNodes();

  res.json({
    success: true,
    bootstrapNodes: getBootstrapNodes()
  });
});

// GET /api/federation/dht/bootstrap-nodes - Get bootstrap nodes
router.get('/dht/bootstrap-nodes', (req, res) => {
  console.log(`🌐 GET /api/federation/dht/bootstrap-nodes`);

  res.json({
    success: true,
    bootstrapNodes: getBootstrapNodes()
  });
});

// GET /api/federation/dht/lookup/:nodeId - Look up a node by ID
router.get('/dht/lookup/:nodeId', requireFederationRole('admin'), requireDHTMode, async (req, res) => {
  const { nodeId } = req.params;
  const allowPartial = req.query.partial !== 'false';
  console.log(`🌐 GET /api/federation/dht/lookup/${nodeId.slice(0, 16)}... partial=${allowPartial}`);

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
  console.log(`🌐 POST /api/federation/peers/connect-by-id nodeId=${nodeId?.slice(0, 16)}...`);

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

// ============ Peer Management ============
// The /peers/neo4j paths are historical: peers, trust and blocks live in the federation service
// (data/federation/peers.json), which copies each change to Neo4j (see peer-service.js). Every
// route here reads and writes that one store and waits for the copy.

/**
 * Ensure peer service is initialized
 */
function ensurePeerServiceInitialized() {
  const federation = getFederationService();
  const peerService = getPeerService();

  if (!peerService.federationService) {
    peerService.initialize(federation);
  }

  return peerService;
}

// The peer service once its Neo4j copy has caught up with the peer store (for routes that read the graph)
async function reconciledPeerService() {
  const peerService = ensurePeerServiceInitialized();
  await peerService.flush(getFederationService());
  return peerService;
}

// POST /api/federation/peers/neo4j - Add/update a peer
// trustLevel can raise an existing peer's trust or block it; PUT .../trust lowers it, .../unblock unblocks
router.post('/peers/neo4j', requireFederationRole('admin'), async (req, res) => {
  const { serverId, publicKey, endpoint, version, capabilities, plugins, trustLevel = 'unknown' } = req.body;
  console.log(`🌐 POST /api/federation/peers/neo4j serverId=${serverId}`);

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
  console.log(`🌐 DELETE /api/federation/peers/neo4j/${serverId}`);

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
  console.log(`🌐 GET /api/federation/peers/neo4j`);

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
  console.log(`🌐 GET /api/federation/peers/neo4j/healthy`);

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
  console.log(`🌐 GET /api/federation/peers/neo4j/trusted`);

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
  console.log(`🌐 GET /api/federation/peers/neo4j/stats`);

  const peerService = await reconciledPeerService();
  const stats = await peerService.getStats();

  res.json({
    success: true,
    stats
  });
});

// GET /api/federation/peers/neo4j/graph - Get trust graph for visualization
router.get('/peers/neo4j/graph', async (req, res) => {
  console.log(`🌐 GET /api/federation/peers/neo4j/graph`);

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
  console.log(`🌐 GET /api/federation/peers/neo4j/${serverId}`);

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
  console.log(`🌐 GET /api/federation/peers/neo4j/${serverId}/trust-score`);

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
  console.log(`🌐 PUT /api/federation/peers/neo4j/${serverId}/trust level=${trustLevel}`);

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
  console.log(`🌐 POST /api/federation/peers/neo4j/${serverId}/block`);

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
  console.log(`🌐 POST /api/federation/peers/neo4j/${serverId}/unblock`);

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
  console.log(`🌐 POST /api/federation/peers/neo4j/${serverId}/trust-relationship -> ${targetServerId}`);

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
  console.log(`🌐 POST /api/federation/peers/neo4j/sync`);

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
  console.log(`🌐 POST /api/federation/peers/neo4j/health-check`);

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
  console.log(`🌐 POST /api/federation/peers/neo4j/cleanup`);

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

// ============ Token Gate Routes ============

const tokenGate = require('../services/token-gate-service');

// GET /api/federation/token-gate/config - Get token gate configuration
router.get('/token-gate/config', (req, res) => {
  console.log(`🌐 GET /api/federation/token-gate/config`);
  res.json({
    success: true,
    config: tokenGate.getConfig()
  });
});

// GET /api/federation/token-gate/check - Check wallet access level
router.get('/token-gate/check', async (req, res) => {
  const { wallet, feature } = req.query;
  console.log(`🌐 GET /api/federation/token-gate/check wallet=${wallet?.slice(0, 8)}... feature=${feature || 'none'}`);

  if (!wallet) {
    return res.status(400).json({ success: false, error: 'wallet query param required' });
  }

  if (!tokenGate.isValidWallet(wallet)) {
    return res.status(400).json({ success: false, error: 'Invalid wallet address format' });
  }

  const balance = await tokenGate.getClawedBalance(wallet);
  const tier = tokenGate.getTierForBalance(balance);

  const result = {
    success: true,
    wallet,
    balance,
    tier,
    token: tokenGate.CLAWED_TOKEN
  };

  // If feature specified, check access
  if (feature) {
    const access = await tokenGate.checkAccess(wallet, feature);
    result.feature = feature;
    result.allowed = access.allowed;
    result.required = access.required;
    result.requiredTier = access.requiredTier;
    if (access.error) {
      result.error = access.error;
    }
  }

  res.json(result);
});

// POST /api/federation/token-gate/challenge - Issue a challenge a wallet signs to prove ownership (gated routes)
router.post('/token-gate/challenge', async (req, res) => {
  const { wallet } = req.body;

  if (!tokenGate.isValidWallet(wallet)) {
    return res.status(400).json({ success: false, error: 'Valid wallet address required' });
  }
  console.log(`🌐 POST /api/federation/token-gate/challenge wallet=${wallet.slice(0, 8)}...`);

  const federation = getFederationService();
  res.json({ success: true, ...await tokenGate.createWalletChallenge(wallet, federation.identity.serverId) });
});

// POST /api/federation/token-gate/clear-cache - Clear balance cache
router.post('/token-gate/clear-cache', requireFederationRole('admin'), (req, res) => {
  const { wallet } = req.body;
  console.log(`🌐 POST /api/federation/token-gate/clear-cache wallet=${wallet || 'all'}`);

  tokenGate.clearCache(wallet);

  res.json({ success: true, cleared: wallet || 'all' });
});

// ============ Memory Marketplace Routes ============

const { getMemoryMarketplaceService } = require('../services/memory-marketplace-service');

/**
 * Ensure marketplace service is initialized
 */
async function ensureMarketplaceInitialized() {
  const marketplace = getMemoryMarketplaceService();
  await marketplace.initialize();
  return marketplace;
}

// GET /api/federation/marketplace/stats - Get marketplace statistics
router.get('/marketplace/stats', async (req, res) => {
  console.log(`🌐 GET /api/federation/marketplace/stats`);

  const marketplace = await ensureMarketplaceInitialized();
  const stats = await marketplace.getStats();

  res.json({
    success: true,
    stats
  });
});

// GET /api/federation/marketplace/top-memories - Get top quality memories
router.get('/marketplace/top-memories', requireFederationRole('admin'), async (req, res) => {
  const { limit, category, minScore } = req.query;
  console.log(`🌐 GET /api/federation/marketplace/top-memories`);

  const marketplace = await ensureMarketplaceInitialized();
  const memories = await marketplace.getTopMemories({
    limit: Math.min(parseInt(limit, 10) || 20, 1000),
    category: category || null,
    minScore: Math.max(0, parseFloat(minScore) || 0)
  });

  res.json({
    success: true,
    count: memories.length,
    memories
  });
});

// GET /api/federation/marketplace/top-contributors - Get top contributors
router.get('/marketplace/top-contributors', async (req, res) => {
  const { limit } = req.query;
  console.log(`🌐 GET /api/federation/marketplace/top-contributors`);

  const marketplace = await ensureMarketplaceInitialized();
  const contributors = await marketplace.getTopContributors({
    limit: Math.min(parseInt(limit, 10) || 20, 1000)
  });

  res.json({
    success: true,
    count: contributors.length,
    contributors
  });
});

// GET /api/federation/marketplace/contributor/:serverId - Get contributor profile
router.get('/marketplace/contributor/:serverId', async (req, res) => {
  const { serverId } = req.params;
  console.log(`🌐 GET /api/federation/marketplace/contributor/${serverId}`);

  const marketplace = await ensureMarketplaceInitialized();
  const contributor = await marketplace.getContributor(serverId);

  if (!contributor) {
    return res.status(404).json({ success: false, error: 'Contributor not found' });
  }

  res.json({
    success: true,
    contributor
  });
});

// POST /api/federation/marketplace/contributor/:serverId - Register/update contributor
router.post('/marketplace/contributor/:serverId', requireFederationRole('admin'), async (req, res) => {
  const { serverId } = req.params;
  const { endpoint, publicKey } = req.body;
  console.log(`🌐 POST /api/federation/marketplace/contributor/${serverId}`);

  const marketplace = await ensureMarketplaceInitialized();
  const contributor = await marketplace.registerContributor(serverId, { endpoint, publicKey });

  res.json({
    success: true,
    contributor
  });
});

// GET /api/federation/marketplace/memory/:memoryId/quality - Get memory quality score
router.get('/marketplace/memory/:memoryId/quality', requireFederationRole('admin'), async (req, res) => {
  const { memoryId } = req.params;
  console.log(`🌐 GET /api/federation/marketplace/memory/${memoryId}/quality`);

  const marketplace = await ensureMarketplaceInitialized();
  const score = await marketplace.calculateQualityScore(memoryId);

  res.json({
    success: true,
    memoryId,
    qualityScore: score
  });
});

// GET /api/federation/marketplace/memory/:memoryId/attribution - Get memory attribution chain
router.get('/marketplace/memory/:memoryId/attribution', async (req, res) => {
  const { memoryId } = req.params;
  console.log(`🌐 GET /api/federation/marketplace/memory/${memoryId}/attribution`);

  const marketplace = await ensureMarketplaceInitialized();
  const chain = await marketplace.getAttributionChain(memoryId);

  res.json({
    success: true,
    memoryId,
    attributionChain: chain
  });
});

// POST /api/federation/marketplace/memory/:memoryId/view - Record memory view
router.post('/marketplace/memory/:memoryId/view', requireFederationRole('admin'), async (req, res) => {
  const { memoryId } = req.params;
  const { viewerId } = req.body;
  console.log(`🌐 POST /api/federation/marketplace/memory/${memoryId}/view`);

  const marketplace = await ensureMarketplaceInitialized();
  await marketplace.recordView(memoryId, viewerId);

  res.json({ success: true });
});

// POST /api/federation/marketplace/memory/:memoryId/interaction - Record memory interaction
router.post('/marketplace/memory/:memoryId/interaction', requireFederationRole('admin'), async (req, res) => {
  const { memoryId } = req.params;
  const { type, metadata } = req.body;
  console.log(`🌐 POST /api/federation/marketplace/memory/${memoryId}/interaction type=${type}`);

  if (!type) {
    return res.status(400).json({ success: false, error: 'type required' });
  }

  const marketplace = await ensureMarketplaceInitialized();
  await marketplace.recordInteraction(memoryId, type, metadata || {});

  res.json({ success: true });
});

// POST /api/federation/marketplace/memory/:memoryId/vote - Vote on memory
router.post('/marketplace/memory/:memoryId/vote', requireFederationRole('admin'), async (req, res) => {
  const { memoryId } = req.params;
  const { voterId, vote } = req.body;
  console.log(`🌐 POST /api/federation/marketplace/memory/${memoryId}/vote vote=${vote}`);

  if (!voterId || vote === undefined) {
    return res.status(400).json({ success: false, error: 'voterId and vote required' });
  }

  if (vote !== 1 && vote !== -1 && vote !== 0) {
    return res.status(400).json({ success: false, error: 'vote must be 1, -1, or 0' });
  }

  const marketplace = await ensureMarketplaceInitialized();
  const result = await marketplace.vote(memoryId, voterId, vote);

  res.json(result);
});

// POST /api/federation/marketplace/memory/:memoryId/cite - Record citation
router.post('/marketplace/memory/:memoryId/cite', requireFederationRole('admin'), async (req, res) => {
  const { memoryId } = req.params;
  const { citingMemoryId } = req.body;
  console.log(`🌐 POST /api/federation/marketplace/memory/${memoryId}/cite from=${citingMemoryId}`);

  if (!citingMemoryId) {
    return res.status(400).json({ success: false, error: 'citingMemoryId required' });
  }

  const marketplace = await ensureMarketplaceInitialized();
  await marketplace.recordCitation(citingMemoryId, memoryId);

  res.json({ success: true });
});

// ============ Memory IPFS Routes ============

const memoryIpfs = require('../services/memory-ipfs-service');

// GET /api/federation/ipfs/stats - Get memory IPFS statistics
router.get('/ipfs/stats', async (req, res) => {
  console.log('🌐 GET /api/federation/ipfs/stats');
  const stats = await memoryIpfs.getMemoryIpfsStats();
  res.json({ success: true, stats });
});

// GET /api/federation/ipfs/memories - List pinned memories
router.get('/ipfs/memories', requireFederationRole('admin'), async (req, res) => {
  const { limit, category } = req.query;
  console.log(`🌐 GET /api/federation/ipfs/memories category=${category || 'all'}`);

  const memories = await memoryIpfs.listPinnedMemories({
    limit: Math.min(parseInt(limit, 10) || 100, 1000),
    category: category || null
  });

  res.json({
    success: true,
    count: memories.length,
    memories
  });
});

// POST /api/federation/ipfs/pin/:memoryId - Pin a specific memory to IPFS
router.post('/ipfs/pin/:memoryId', requireFederationRole('admin'), async (req, res) => {
  const { memoryId } = req.params;
  console.log(`🌐 POST /api/federation/ipfs/pin/${memoryId}`);

  // Get memory from Neo4j
  const neo4j = getNeo4jService();
  if (!await neo4j.isAvailable()) {
    return res.status(503).json({ success: false, error: 'Neo4j unavailable' });
  }

  const result = await neo4j.read(`
    MATCH (m:Memory {id: $memoryId})
    RETURN m
  `, { memoryId });

  const memory = result[0]?.m?.properties;
  if (!memory) {
    return res.status(404).json({ success: false, error: 'Memory not found' });
  }

  const pinResult = await memoryIpfs.pinMemory(memory);
  res.json(pinResult);
});

// POST /api/federation/ipfs/pin-collection - Pin multiple memories as a collection
router.post('/ipfs/pin-collection', requireFederationRole('admin'), async (req, res) => {
  const { memoryIds, name, description } = req.body;
  console.log(`🌐 POST /api/federation/ipfs/pin-collection count=${memoryIds?.length || 0}`);

  if (!memoryIds || !Array.isArray(memoryIds) || memoryIds.length === 0) {
    return res.status(400).json({ success: false, error: 'memoryIds array required' });
  }

  // Get memories from Neo4j
  const neo4j = getNeo4jService();
  if (!await neo4j.isAvailable()) {
    return res.status(503).json({ success: false, error: 'Neo4j unavailable' });
  }

  const result = await neo4j.read(`
    MATCH (m:Memory)
    WHERE m.id IN $memoryIds
    RETURN m
  `, { memoryIds });

  const memories = result.map(r => r.m?.properties).filter(Boolean);
  if (memories.length === 0) {
    return res.status(404).json({ success: false, error: 'No memories found' });
  }

  const pinResult = await memoryIpfs.pinMemoryCollection(memories, { name, description });
  res.json(pinResult);
});

// DELETE /api/federation/ipfs/pin/:memoryId - Unpin a memory from IPFS
router.delete('/ipfs/pin/:memoryId', requireFederationRole('admin'), async (req, res) => {
  const { memoryId } = req.params;
  console.log(`🌐 DELETE /api/federation/ipfs/pin/${memoryId}`);

  const result = await memoryIpfs.unpinMemory(memoryId);
  if (!result.success) {
    return res.status(404).json(result);
  }
  res.json(result);
});

// POST /api/federation/ipfs/auto-pin - Auto-pin high quality memories
router.post('/ipfs/auto-pin', requireFederationRole('admin'), async (req, res) => {
  const { threshold, limit } = req.body;
  console.log(`🌐 POST /api/federation/ipfs/auto-pin threshold=${threshold || 'default'}`);

  const result = await memoryIpfs.autoPinHighQualityMemories({
    threshold: threshold ? Math.max(0, Math.min(1, parseFloat(threshold))) : undefined,
    limit: limit ? Math.min(parseInt(limit, 10) || 100, 1000) : undefined
  });

  res.json(result);
});

// GET /api/federation/ipfs/memory/:cid - Get a memory by IPFS CID
router.get('/ipfs/memory/:cid', requireFederationRole('admin'), async (req, res) => {
  const { cid } = req.params;
  console.log(`🌐 GET /api/federation/ipfs/memory/${cid}`);

  const result = await memoryIpfs.getMemoryByCid(cid);
  res.json(result);
});

// POST /api/federation/ipfs/import/:cid - Import a memory from IPFS CID
router.post('/ipfs/import/:cid', requireFederationRole('admin'), async (req, res) => {
  const { cid } = req.params;
  const { dryRun, sourceServerId } = req.body;
  console.log(`🌐 POST /api/federation/ipfs/import/${cid} dryRun=${dryRun || false}`);

  const result = await memoryIpfs.importMemoryFromCid(cid, { dryRun, sourceServerId });
  if (!result.success) {
    return res.status(400).json(result);
  }
  res.json(result);
});

// POST /api/federation/ipfs/publish-pinata/:memoryId - Publish memory to Pinata
router.post('/ipfs/publish-pinata/:memoryId', requireFederationRole('admin'), async (req, res) => {
  const { memoryId } = req.params;
  console.log(`🌐 POST /api/federation/ipfs/publish-pinata/${memoryId}`);

  const result = await memoryIpfs.publishMemoryToPinata(memoryId);
  if (!result.success) {
    return res.status(400).json(result);
  }
  res.json(result);
});

// ============ Memory Sync Routes ============

const { getMemorySyncService } = require('../services/memory-sync-service');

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
    const { category, stage, tags, minImportance, since, limit, requesterId } = req.body;
    console.log(`🌐 POST /api/federation/memories/export requesterId=${requesterId || 'local'} trustLevel=${req.federationPeer?.trustLevel || 'local'}`);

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
    console.log(`🌐 POST /api/federation/memories/import dryRun=${dryRun || false} trustLevel=${req.federationPeer?.trustLevel || 'local'}`);

    if (!exportData || !exportData.manifest || !exportData.memories) {
      return res.status(400).json({ success: false, error: 'exportData with manifest and memories required' });
    }

    const syncService = ensureMemorySyncServiceInitialized();
    const result = await syncService.importMemories(exportData, {
      skipDuplicates: skipDuplicates !== false,
      dryRun: dryRun || false
    });

    res.json(result);
  });

// GET /api/federation/memories/sync/stats - Get memory sync statistics
router.get('/memories/sync/stats', requireFederationRole('peer'), async (req, res) => {
  console.log(`🌐 GET /api/federation/memories/sync/stats`);

  const syncService = ensureMemorySyncServiceInitialized();
  const stats = await syncService.getStats();

  res.json({
    success: true,
    stats
  });
});

// GET /api/federation/memories/sync/states - Get all sync states
router.get('/memories/sync/states', requireFederationRole('peer'), async (req, res) => {
  console.log(`🌐 GET /api/federation/memories/sync/states`);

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
  console.log(`🌐 GET /api/federation/memories/sync/${peerId}`);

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
    console.log(`🌐 POST /api/federation/memories/sync/${peerId}`);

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
    console.log(`🌐 POST /api/federation/memories/sync/${peerId}/preview`);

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
  console.log(`🌐 GET /api/federation/memories/bootstrap/status`);

  const syncService = ensureMemorySyncServiceInitialized();
  const status = await syncService.checkBootstrapStatus();

  res.json(status);
});

// POST /api/federation/memories/bootstrap/push - Push memories to void-mud (treasury only)
router.post('/memories/bootstrap/push', requireFederationRole('admin'), async (req, res) => {
  const { category, stage, tags, minImportance, limit } = req.body;
  console.log(`🌐 POST /api/federation/memories/bootstrap/push`);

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
  console.log(`🌐 POST /api/federation/memories/bootstrap/fetch dryRun=${dryRun || false}`);

  const syncService = ensureMemorySyncServiceInitialized();
  const result = await syncService.fetchBootstrapMemories({
    dryRun: dryRun || false
  });

  if (!result.success) {
    return res.status(400).json(result);
  }

  res.json(result);
});

// ============ Audio Sync Routes ============

const audioSyncService = require('../services/audio-sync-service');

// POST /api/federation/audio/export - Export audio tracks with filters
// Requires verified or trusted peer, as the memory export does
router.post('/audio/export',
  requireFederationRole('peer'),
  requirePeerTrustLevel(['verified', 'trusted']),
  async (req, res) => {
    const { mood, since, limit, requesterId } = req.body;
    console.log(`🌐 POST /api/federation/audio/export mood=${mood || 'all'} requesterId=${requesterId || 'local'}`);

    const exportData = await audioSyncService.exportTracks({ mood, since, limit });

    res.json({
      success: true,
      data: exportData
    });
  });

// POST /api/federation/audio/import - Import audio tracks from a peer export
router.post('/audio/import', requireFederationRole('admin'), async (req, res) => {
  const { exportData, skipDuplicates, dryRun } = req.body;
  console.log(`🌐 POST /api/federation/audio/import dryRun=${dryRun || false}`);

  if (!exportData || !exportData.manifest || !exportData.tracks) {
    return res.status(400).json({ success: false, error: 'exportData with manifest and tracks required' });
  }

  const result = await audioSyncService.importTracks(exportData, {
    skipDuplicates: skipDuplicates !== false,
    dryRun: dryRun || false
  });

  res.json(result);
});

// GET /api/federation/audio/sync/stats - Get audio sync statistics
router.get('/audio/sync/stats', async (req, res) => {
  console.log(`🌐 GET /api/federation/audio/sync/stats`);

  const stats = await audioSyncService.getStats();

  res.json({
    success: true,
    stats
  });
});

// POST /api/federation/audio/sync/:peerId - Delta sync with a peer
router.post('/audio/sync/:peerId', requireFederationRole('admin'), async (req, res) => {
  const { peerId } = req.params;
  console.log(`🌐 POST /api/federation/audio/sync/${peerId}`);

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
  console.log(`🌐 POST /api/federation/audio/publish mood=${mood || 'all'} limit=${limit || 'all'}`);

  const federation = getFederationService();
  const relayClient = federation.relayClient;

  if (!relayClient) {
    return res.status(400).json({ success: false, error: 'Relay client not initialized' });
  }

  if (!relayClient.isConnected || !relayClient.isAuthenticated) {
    return res.status(400).json({
      success: false,
      error: 'Not connected to relay. Connect and authenticate first.',
      connected: relayClient.isConnected,
      authenticated: relayClient.isAuthenticated
    });
  }

  const result = await relayClient.publishSignedAudio({ limit, mood });
  res.json(result);
});

// POST /api/federation/gated/audio/export - Token-gated audio export
router.post('/gated/audio/export',
  tokenGate.requireTokens('federation:read_memories'),
  async (req, res) => {
    const { mood, since, limit } = req.body;
    console.log(`🌐 POST /api/federation/gated/audio/export tier=${req.tokenGate.tier}`);

    const exportData = await audioSyncService.exportTracks({ mood, since, limit });

    res.json({
      success: true,
      tokenGate: req.tokenGate,
      data: exportData
    });
  }
);

// POST /api/federation/gated/audio/import - Token-gated audio import
router.post('/gated/audio/import',
  tokenGate.requireTokens('federation:write_memories'),
  async (req, res) => {
    const { exportData, skipDuplicates, dryRun } = req.body;
    console.log(`🌐 POST /api/federation/gated/audio/import tier=${req.tokenGate.tier}`);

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

// POST /api/federation/gated/audio/sync/:peerId - Token-gated audio sync
router.post('/gated/audio/sync/:peerId',
  tokenGate.requireTokens('federation:sync_peers'),
  async (req, res) => {
    const { peerId } = req.params;
    console.log(`🌐 POST /api/federation/gated/audio/sync/${peerId} tier=${req.tokenGate.tier}`);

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

// ============ Signed Memory Publishing ============

// POST /api/federation/memories/publish - Publish signed memories to void-mud relay
router.post('/memories/publish', requireFederationRole('admin'), async (req, res) => {
  const { limit } = req.body;
  console.log(`🌐 POST /api/federation/memories/publish limit=${limit || 'all'}`);

  const federation = getFederationService();
  const relayClient = federation.relayClient;

  if (!relayClient) {
    return res.status(400).json({ success: false, error: 'Relay client not initialized' });
  }

  if (!relayClient.isConnected || !relayClient.isAuthenticated) {
    return res.status(400).json({
      success: false,
      error: 'Not connected to relay. Connect and authenticate first.',
      connected: relayClient.isConnected,
      authenticated: relayClient.isAuthenticated
    });
  }

  const result = await relayClient.publishSignedMemories({
    limit: limit || undefined
  });

  res.json(result);
});

// ============ Token-Gated Memory Routes ============
// These endpoints require $CLAWED token holdings for access, proven by a signed wallet challenge
// (POST /token-gate/challenge); the same applies to the gated audio routes above

// POST /api/federation/gated/memories/export - Token-gated memory export
router.post('/gated/memories/export',
  tokenGate.requireTokens('federation:read_memories'),
  async (req, res) => {
    const { category, stage, tags, minImportance, since, limit } = req.body;
    console.log(`🌐 POST /api/federation/gated/memories/export tier=${req.tokenGate.tier}`);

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

// POST /api/federation/gated/memories/import - Token-gated memory import
router.post('/gated/memories/import',
  tokenGate.requireTokens('federation:write_memories'),
  async (req, res) => {
    const { exportData, skipDuplicates, dryRun } = req.body;
    console.log(`🌐 POST /api/federation/gated/memories/import tier=${req.tokenGate.tier}`);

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

// POST /api/federation/gated/memories/sync/:peerId - Token-gated delta sync
router.post('/gated/memories/sync/:peerId',
  tokenGate.requireTokens('federation:sync_peers'),
  async (req, res) => {
    const { peerId } = req.params;
    console.log(`🌐 POST /api/federation/gated/memories/sync/${peerId} tier=${req.tokenGate.tier}`);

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

// ============ Status ============

// GET /api/federation/relay/status - Get relay connection status
router.get('/relay/status', async (req, res) => {
  console.log(`🌐 GET /api/federation/relay/status`);

  const federation = getFederationService();
  const relayStatus = federation.getRelayStatus();

  // Get tier info for auth wallet if available
  let discipleInfo = null;
  if (relayStatus.authWallet?.publicKey) {
    const balance = await tokenGate.getClawedBalance(relayStatus.authWallet.publicKey);
    const tier = tokenGate.getTierForBalance(balance);
    discipleInfo = {
      balance,
      tier,
      isDisciple: ['DISCIPLE', 'ACOLYTE', 'ASCENDED', 'ARCHITECT'].includes(tier)
    };
  }

  res.json({
    success: true,
    ...relayStatus,
    discipleInfo
  });
});

// POST /api/federation/relay/reconnect - Force re-authentication with relay
router.post('/relay/reconnect', requireFederationRole('admin'), (req, res) => {
  console.log(`🌐 POST /api/federation/relay/reconnect`);

  const federation = getFederationService();
  const relayClient = federation.relayClient;

  if (!relayClient) {
    return res.status(400).json({ success: false, error: 'Relay client not initialized' });
  }

  // Disconnect and reconnect (connect is async, status updates via WebSocket)
  relayClient.disconnect();
  relayClient.connect();

  res.json({
    success: true,
    message: 'Reconnecting to relay...',
    status: relayClient.getStatus()
  });
});

// PUT /api/federation/relay/auth-wallet - Set the wallet for federation auth
router.put('/relay/auth-wallet', requireFederationRole('admin'), async (req, res) => {
  const { publicKey } = req.body;
  console.log(`🌐 PUT /api/federation/relay/auth-wallet publicKey=${publicKey?.slice(0, 8)}...`);

  if (!publicKey) {
    return res.status(400).json({ success: false, error: 'publicKey required' });
  }

  const federation = getFederationService();
  const relayClient = federation.relayClient;

  if (!relayClient) {
    return res.status(400).json({ success: false, error: 'Relay client not initialized' });
  }

  // Update the auth wallet setting
  relayClient.setAuthWallet(publicKey);

  // Clear the persisted session so next reconnect uses new wallet
  const fs = require('fs');
  const sessionFile = require('../utils/data-dir').dataPath('federation-session.json');
  if (fs.existsSync(sessionFile)) {
    fs.unlinkSync(sessionFile);
    console.log('🌐 Relay: Cleared persisted session for new wallet');
  }

  // Disconnect from relay - user must reconnect with new wallet
  relayClient.disconnect();
  console.log('🌐 Relay: Disconnected - wallet changed');

  // Get updated status with tier info
  const status = relayClient.getStatus();
  let discipleInfo = null;
  if (status.authWallet?.publicKey) {
    const balance = await tokenGate.getClawedBalance(status.authWallet.publicKey);
    const tier = tokenGate.getTierForBalance(balance);
    discipleInfo = {
      balance,
      tier,
      isDisciple: ['DISCIPLE', 'ACOLYTE', 'ASCENDED', 'ARCHITECT'].includes(tier)
    };
  }

  res.json({
    success: true,
    message: 'Wallet changed. Click Connect to authenticate with new wallet.',
    status: { ...status, discipleInfo }
  });
});

// GET /api/federation/status - Get federation status
router.get('/status', async (req, res) => {
  console.log(`🌐 GET /api/federation/status`);

  const federation = getFederationService();
  const peers = federation.getAllPeers();

  const trustedCount = peers.filter(p => p.trustLevel === 'trusted').length;
  const verifiedCount = peers.filter(p => p.trustLevel === 'verified').length;
  const healthyCount = peers.filter(p => p.healthScore > 0.5).length;

  // Get DHT status if initialized (legacy mode)
  let dhtStatus = null;
  if (federation.dht) {
    dhtStatus = federation.dht.getStatus();
  }

  // Get relay status if initialized (default mode)
  const relayStatus = federation.getRelayStatus();

  // Get Neo4j peer stats if available
  let neo4jPeerStats = null;
  const peerService = getPeerService();
  if (peerService.federationService) {
    neo4jPeerStats = await peerService.getStats().catch(() => null);
  }

  res.json({
    success: true,
    status: {
      serverId: federation.identity.serverId,
      publicKey: federation.identity.publicKey,
      capabilities: federation.capabilities,
      peers: {
        memory: {
          total: peers.length,
          trusted: trustedCount,
          verified: verifiedCount,
          healthy: healthyCount
        },
        neo4j: neo4jPeerStats
      },
      dht: dhtStatus,
      relay: relayStatus,
      uptime: process.uptime()
    }
  });
});

const { peerHasTrust, DATA_MESSAGE_TYPES, DATA_TRUST_LEVELS } = require('../services/federation/peer-trust');

/**
 * Handle incoming federation messages
 */
async function handleFederationMessage(message, peer, federation) {
  if (DATA_MESSAGE_TYPES.has(message.type) && !peerHasTrust(peer, DATA_TRUST_LEVELS)) {
    console.log(`❌ ${message.type} refused: peer ${peer.serverId} is ${peer.trustLevel || 'unknown'}`);
    return {
      type: `${message.type}_response`,
      success: false,
      error: `Insufficient trust level. Required: ${DATA_TRUST_LEVELS.join(' or ')}. Current: ${peer.trustLevel || 'unknown'}`
    };
  }

  const syncService = getMemorySyncService();

  switch (message.type) {
    case 'memory_query': {
      // Handle memory export request from peer
      const exportData = await syncService.exportMemories(message.filters || {});
      return {
        type: 'memory_query_response',
        success: true,
        data: exportData
      };
    }

    case 'memory_share': {
      // Handle memory import from peer
      if (!message.exportData) {
        return { type: 'memory_share_response', success: false, error: 'No export data provided' };
      }
      const result = await syncService.importMemories(message.exportData, {
        skipDuplicates: true,
        dryRun: message.dryRun || false
      });
      return {
        type: 'memory_share_response',
        ...result
      };
    }

    case 'audio_query': {
      // Handle audio export request from peer
      const audioExport = await audioSyncService.exportTracks(message.filters || {});
      return {
        type: 'audio_query_response',
        success: true,
        data: audioExport
      };
    }

    case 'audio_share': {
      // Handle audio import from peer
      if (!message.exportData) {
        return { type: 'audio_share_response', success: false, error: 'No export data provided' };
      }
      const audioResult = await audioSyncService.importTracks(message.exportData, {
        skipDuplicates: true,
        dryRun: message.dryRun || false
      });
      return {
        type: 'audio_share_response',
        ...audioResult
      };
    }

    case 'capability_check':
      return {
        type: 'capability_response',
        capabilities: federation.capabilities
      };

    default:
      return { type: 'unknown', status: 'unrecognized_message_type' };
  }
}

module.exports = router;
module.exports.handleFederationMessage = handleFederationMessage; // for unit tests
