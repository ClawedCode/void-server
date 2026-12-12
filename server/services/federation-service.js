/**
 * Federation Service
 *
 * Manages server identity and peer-to-peer communication for the void-server federation.
 * Uses Ed25519 keypairs for cryptographic identity and TweetNaCl for message signing/encryption.
 */

const nacl = require('tweetnacl');
const bs58Pkg = require('bs58');
const bs58 = bs58Pkg.default || bs58Pkg; // v6+ exposes .default in CJS
const ed2curve = require('ed2curve');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { broadcast } = require('../utils/broadcast');
const { coreNotice } = require('./core-notices');

// Lazy load peer-service to avoid circular dependencies
let peerServiceInstance = null;
function getPeerServiceLazy() {
  if (!peerServiceInstance) {
    const { getPeerService } = require('./peer-service');
    peerServiceInstance = getPeerService();
  }
  return peerServiceInstance;
}

const { DATA_DIR } = require('../utils/data-dir');
const { writeJsonAtomicSync } = require('../lib/atomic-json');
const { getScheduler } = require('./scheduler');
const { getBootstrapNodes, getFederationMode } = require('./federation/bootstrap-nodes');
const { peerRequest, isRelayOnly, relayOnlyError } = require('./federation/peer-http');

const ACCEPT_JSON = { 'Accept': 'application/json' };
const BOOTSTRAP_JOB = 'federation-bootstrap';
const BOOTSTRAP_INTERVAL = 5 * 60 * 1000; // 5 minutes
const FEDERATION_DIR = path.join(DATA_DIR, 'federation');
const IDENTITY_PATH = path.join(FEDERATION_DIR, 'identity.json');
const PEERS_PATH = path.join(FEDERATION_DIR, 'peers.json');
const REMOVED_BLOCKS_PATH = path.join(FEDERATION_DIR, 'removed-blocks.json');

// Trust levels, lowest to highest. 'blocked' is outside the order: only the owner sets or clears it.
const TRUST_LEVELS = ['unknown', 'seen', 'verified', 'trusted', 'blocked'];
const BLOCKED = 'blocked';

// Health score steps: one per check, ping, relay departure or message sent.
const HEALTH_RECOVERY_RATE = 0.05;
const HEALTH_DECAY_RATE = 0.1;

/**
 * Trust for a peer that an automatic path (bootstrap, relay join, DHT, verification, the Neo4j copy)
 * reports again: a block stays, otherwise the higher of the two levels wins. Such a path can raise
 * trust but never lowers it and never unblocks.
 */
function mergeTrust(current, incoming) {
  if (current === BLOCKED || incoming === BLOCKED) return BLOCKED;
  const known = TRUST_LEVELS.includes(current) ? current : 'unknown';
  return TRUST_LEVELS.indexOf(incoming) > TRUST_LEVELS.indexOf(known) ? incoming : known;
}

/**
 * A peer record whose public key is being replaced: trust and verification were given to the old
 * key, so they go. A block is the owner's decision about the peer and stays.
 */
function withoutEarnedTrust({ trustLevel, verifiedAt, ...peer }) {
  return trustLevel === BLOCKED ? { ...peer, trustLevel } : peer;
}

/**
 * Ensure federation directory exists
 */
function ensureFederationDir() {
  if (!fs.existsSync(FEDERATION_DIR)) {
    fs.mkdirSync(FEDERATION_DIR, { recursive: true });
    console.log('🌐 Created federation directory');
  }
}

/**
 * Generate a new Ed25519 keypair for server identity
 */
function generateIdentity() {
  const keypair = nacl.sign.keyPair();
  return {
    publicKey: bs58.encode(keypair.publicKey),
    secretKey: bs58.encode(keypair.secretKey),
    createdAt: new Date().toISOString()
  };
}

/**
 * Load or create server identity
 */
function loadIdentity() {
  ensureFederationDir();

  if (fs.existsSync(IDENTITY_PATH)) {
    const identity = JSON.parse(fs.readFileSync(IDENTITY_PATH, 'utf8'));
    console.log(`🌐 Loaded server identity: ${identity.publicKey.slice(0, 8)}...`);
    return identity;
  }

  const identity = generateIdentity();
  identity.serverId = generateServerId(identity.publicKey);
  writeJsonAtomicSync(IDENTITY_PATH, identity);
  console.log(`🌐 Generated new server identity: ${identity.publicKey.slice(0, 8)}...`);
  return identity;
}

/**
 * Generate a short, human-friendly server ID from public key
 */
function generateServerId(publicKey) {
  const hash = crypto.createHash('sha256').update(publicKey).digest('hex');
  return `void-${hash.slice(0, 8)}`;
}

/**
 * Sign a message with the server's secret key
 */
function signMessage(message, secretKeyBase58) {
  const secretKey = bs58.decode(secretKeyBase58);
  const messageBytes = Buffer.from(JSON.stringify(message));
  const signature = nacl.sign.detached(messageBytes, secretKey);
  return bs58.encode(signature);
}

/**
 * Verify a signed message from another server
 */
function verifySignature(message, signatureBase58, publicKeyBase58) {
  const signature = bs58.decode(signatureBase58);
  const publicKey = bs58.decode(publicKeyBase58);
  const messageBytes = Buffer.from(JSON.stringify(message));
  return nacl.sign.detached.verify(messageBytes, signature, publicKey);
}

/**
 * Encrypt a message for a specific peer using their public key
 * Uses ed2curve for proper Ed25519 to Curve25519 key conversion
 */
function encryptForPeer(message, peerPublicKeyBase58, ourSecretKeyBase58) {
  const peerPublicKey = bs58.decode(peerPublicKeyBase58);
  const ourSecretKey = bs58.decode(ourSecretKeyBase58);

  // Convert Ed25519 keys to Curve25519 for encryption
  const peerCurvePublicKey = ed2curve.convertPublicKey(peerPublicKey);
  const ourCurveSecretKey = ed2curve.convertSecretKey(ourSecretKey);

  if (!peerCurvePublicKey || !ourCurveSecretKey) {
    console.log('❌ Failed to convert keys for encryption');
    return null;
  }

  const nonce = nacl.randomBytes(nacl.box.nonceLength);
  const messageBytes = Buffer.from(JSON.stringify(message));
  const encrypted = nacl.box(messageBytes, nonce, peerCurvePublicKey, ourCurveSecretKey);

  return {
    nonce: bs58.encode(nonce),
    ciphertext: bs58.encode(encrypted)
  };
}

/**
 * Decrypt a message from a peer
 * Uses ed2curve for proper Ed25519 to Curve25519 key conversion
 */
function decryptFromPeer(encryptedData, peerPublicKeyBase58, ourSecretKeyBase58) {
  const peerPublicKey = bs58.decode(peerPublicKeyBase58);
  const ourSecretKey = bs58.decode(ourSecretKeyBase58);
  const nonce = bs58.decode(encryptedData.nonce);
  const ciphertext = bs58.decode(encryptedData.ciphertext);

  // Convert Ed25519 keys to Curve25519 for decryption
  const peerCurvePublicKey = ed2curve.convertPublicKey(peerPublicKey);
  const ourCurveSecretKey = ed2curve.convertSecretKey(ourSecretKey);

  if (!peerCurvePublicKey || !ourCurveSecretKey) {
    console.log('❌ Failed to convert keys for decryption');
    return null;
  }

  const decrypted = nacl.box.open(ciphertext, nonce, peerCurvePublicKey, ourCurveSecretKey);
  if (!decrypted) {
    return null;
  }

  return JSON.parse(Buffer.from(decrypted).toString());
}

/**
 * Generate a challenge for peer verification
 */
function generateChallenge() {
  return bs58.encode(nacl.randomBytes(32));
}

/**
 * Create a challenge response
 */
function respondToChallenge(challenge, secretKeyBase58) {
  return signMessage({ challenge, timestamp: Date.now() }, secretKeyBase58);
}

/**
 * Verify a challenge response
 */
function verifyChallengeResponse(challenge, response, publicKeyBase58, maxAgeMs = 60000) {
  const message = { challenge, timestamp: Date.now() };

  // Try to verify with various recent timestamps (within maxAgeMs)
  const now = Date.now();
  for (let offset = 0; offset <= maxAgeMs; offset += 1000) {
    message.timestamp = now - offset;
    if (verifySignature(message, response, publicKeyBase58)) {
      return true;
    }
  }
  return false;
}

class FederationService {
  constructor() {
    this.identity = null;
    // The authoritative peer store (data/federation/peers.json): every trust check reads it. Neo4j
    // holds a copy for graph queries, kept in step by mirrorPeer() (see peer-service.js).
    this.peers = new Map();
    // Blocks of peers that were removed while blocked, by serverId: the block comes back with the peer
    this.removedBlocks = new Map();
    // Set by loadPeers(). Only a store loaded from disk is copied to Neo4j: a service built by hand
    // (a unit test) must never reconcile a real database against its own few peers.
    this.peersLoaded = false;
    // No peers.json at startup: peers (and their blocks) are restored from the Neo4j copy if it has any
    this.peersFileMissing = false;
    this.capabilities = [];
    this.dht = null;
    this.relayClient = null;
    this.challengeStore = new Map();
  }

  cleanupChallenges() {
    const now = Date.now();
    for (const [challenge, record] of this.challengeStore.entries()) {
      if (record.used || record.expiresAt <= now) {
        this.challengeStore.delete(challenge);
      }
    }
  }

  /**
   * Initialize the federation service
   */
  initialize() {
    this.identity = loadIdentity();
    this.loadPeers();
    this.detectCapabilities();
    console.log(`🌐 Federation service initialized: ${this.identity.serverId}`);

    // Initialize based on federation mode
    const federationMode = getFederationMode();

    this._initTimer = setTimeout(() => {
      if (federationMode === 'dht') {
        // Legacy DHT mode
        this.initializeDHT();
      } else {
        // Default: Relay mode (NAT-friendly)
        this.initializeRelay();
      }
    }, 1000);

    return this.identity;
  }

  /**
   * Initialize the relay client (NAT-friendly mode)
   */
  initializeRelay() {
    const { getRelayClient } = require('./relay-client-service');
    const { getPeerService } = require('./peer-service');

    this.relayClient = getRelayClient();
    this.relayClient.initialize(this);

    // Wire up peer service with relay client for health checks
    const peerService = getPeerService();
    peerService.setRelayClient(this.relayClient);

    // Register message handlers
    this.setupRelayMessageHandlers();

    console.log('🌐 Federation: Using relay mode (NAT-friendly)');

    this.startBootstrapDiscovery();
  }

  /**
   * Discover peers from the bootstrap nodes shortly after the relay connects, then every
   * 5 minutes as a scheduler job.
   */
  startBootstrapDiscovery() {
    // Bootstrap from known nodes after relay connection establishes
    clearTimeout(this._bootstrapTimer);
    this._bootstrapTimer = setTimeout(() => {
      this._bootstrapTimer = null;
      this.bootstrapFromKnownNodes().catch(err => {
        console.error(`🌐 Bootstrap discovery failed: ${err.message}`);
      });
    }, 5000);

    // Periodically re-discover peers (every 5 minutes)
    this._bootstrapJob = getScheduler().register({
      id: BOOTSTRAP_JOB,
      name: 'Federation peer discovery',
      owner: 'core',
      feature: 'federation',
      schedule: { type: 'interval', everyMs: BOOTSTRAP_INTERVAL },
      run: () => this.bootstrapFromKnownNodes()
    }).id;
  }

  /**
   * Federation switched off or on in Settings › Features. Off drops the relay connection and any
   * pending first discovery (the scheduler suspends the periodic jobs itself); on reconnects the
   * relay. Identity, peers and settings are kept either way.
   */
  setActive(active) {
    if (!active) {
      clearTimeout(this._bootstrapTimer);
      this._bootstrapTimer = null;
      this.relayClient?.disconnect();
      return;
    }
    this.relayClient?.connect();
  }

  /**
   * Stop background work: pending init, peer discovery and the relay connection.
   */
  stop() {
    clearTimeout(this._initTimer);
    clearTimeout(this._bootstrapTimer);
    this._initTimer = null;
    this._bootstrapTimer = null;
    if (this._bootstrapJob) {
      getScheduler().unregister(this._bootstrapJob);
      this._bootstrapJob = null;
    }
    this.relayClient?.disconnect();
  }

  /**
   * Discover peers from bootstrap nodes via HTTP manifest fetch.
   * Works in relay mode to populate the peers list even when no other
   * servers happen to be online at the relay hub at registration time.
   * Also fetches each bootstrap node's known peer list to discover
   * relay-connected peers that have no public HTTP endpoint.
   */
  async bootstrapFromKnownNodes() {
    const bootstrapNodes = getBootstrapNodes();
    console.log(`🌐 Relay bootstrap: Discovering peers from ${bootstrapNodes.length} node(s)...`);

    let discovered = 0;

    for (const node of bootstrapNodes) {
      const label = node.name || node.endpoint;

      // Fetch the bootstrap node's own manifest
      const response = await peerRequest(node.endpoint, '/api/federation/manifest', { headers: ACCEPT_JSON });
      if (!response.ok) {
        console.log(`🌐 Relay bootstrap: Failed to reach ${label}: ${response.error}`);
        continue;
      }

      const manifest = response.data?.manifest || response.data || {};

      if (manifest.serverId && manifest.serverId !== this.identity.serverId) {
        // Trust and protection come from this server's own bootstrap config, never from the manifest.
        // The configuration names the endpoint, so a node still at the endpoint held for it may bring a new key.
        this.addPeer(manifest, node.endpoint, {
          ...(node.trusted && { trustLevel: 'trusted' }),
          ...(node.protected && { isProtected: true }),
          acceptKey: this.peers.get(manifest.serverId)?.endpoint === node.endpoint
        });
        discovered++;
        console.log(`🌐 Relay bootstrap: Discovered ${manifest.serverId} at ${node.endpoint}`);
      }

      // Also fetch this node's known peers to discover relay-connected peers.
      // Best-effort: the list may require auth on some servers
      const peersResponse = await peerRequest(node.endpoint, '/api/federation/peers', { headers: ACCEPT_JSON });
      if (!peersResponse.ok) {
        console.log(`🌐 Relay bootstrap: Could not fetch peer list from ${label}: ${peersResponse.error}`);
        continue;
      }

      const peers = Array.isArray(peersResponse.data?.peers) ? peersResponse.data.peers : [];
      for (const peer of peers) {
        if (!peer?.serverId || peer.serverId === this.identity.serverId) continue;

        const isNew = !this.peers.has(peer.serverId);
        // Use the peer's reported endpoint, or fall back to relay://
        const peerEndpoint = peer.endpoint || `relay://${peer.serverId}`;
        this.addPeer(peer, peerEndpoint);
        if (isNew) {
          discovered++;
          console.log(`🌐 Relay bootstrap: Discovered peer ${peer.serverId} via ${label}`);
        }
      }
    }

    console.log(`🌐 Relay bootstrap: Discovered ${discovered} peer(s) total`);
    return { discovered, total: bootstrapNodes.length };
  }

  /**
   * Setup handlers for relayed messages
   */
  setupRelayMessageHandlers() {
    if (!this.relayClient) return;

    // Handle ping requests
    this.relayClient.onMessage('federation:ping', (from, payload) => {
      return {
        pong: true,
        serverId: this.identity.serverId,
        timestamp: Date.now()
      };
    });

    // Handle peer info requests
    this.relayClient.onMessage('federation:get-manifest', (from, payload) => {
      return this.getManifest();
    });
  }

  /**
   * Initialize the DHT service
   */
  initializeDHT() {
    // Lazy require to avoid circular dependency
    const { getDHTService } = require('./dht-service');
    this.dht = getDHTService();
    this.dht.initialize(this);
  }

  /**
   * Get server manifest for federation
   */
  getManifest() {
    const manifest = {
      serverId: this.identity.serverId,
      publicKey: this.identity.publicKey,
      version: this.getVersion(),
      capabilities: this.capabilities,
      plugins: this.getPluginList(),
      uptime: process.uptime(),
      timestamp: new Date().toISOString()
    };
    if (this.identity.customName) {
      manifest.customName = this.identity.customName;
    }
    return manifest;
  }

  /**
   * Set a custom display name for this server
   */
  setCustomName(name) {
    const trimmed = (name || '').trim().slice(0, 64);
    if (trimmed && !/^[\w\s\-.:]+$/.test(trimmed)) {
      return { success: false, error: 'Name may only contain letters, numbers, spaces, hyphens, dots, underscores, and colons' };
    }
    this.identity.customName = trimmed || undefined;
    writeJsonAtomicSync(IDENTITY_PATH, this.identity);
    console.log(`🌐 Server custom name set: ${trimmed || '(cleared)'}`);
    return { success: true, customName: trimmed || null };
  }

  /**
   * Get current version from package.json
   */
  getVersion() {
    const packagePath = path.resolve(__dirname, '../../package.json');
    const pkg = JSON.parse(fs.readFileSync(packagePath, 'utf8'));
    return pkg.version;
  }

  /**
   * Get relay connection status
   */
  getRelayStatus() {
    if (!this.relayClient) {
      return {
        mode: 'dht',
        relayEnabled: false
      };
    }

    return {
      mode: 'relay',
      relayEnabled: true,
      ...this.relayClient.getStatus()
    };
  }

  /**
   * Get federation mode
   */
  getFederationMode() {
    return getFederationMode();
  }

  /**
   * Get list of installed plugins
   */
  getPluginList() {
    const pluginsDir = path.resolve(__dirname, '../../plugins');
    const userPluginsDir = path.join(DATA_DIR, 'plugins');

    const plugins = [];

    if (fs.existsSync(pluginsDir)) {
      const corePlugins = fs.readdirSync(pluginsDir)
        .filter(name => name.startsWith('void-plugin-'))
        .map(name => ({ name, type: 'core' }));
      plugins.push(...corePlugins);
    }

    if (fs.existsSync(userPluginsDir)) {
      const userPlugins = fs.readdirSync(userPluginsDir)
        .filter(name => name.startsWith('void-plugin-'))
        .map(name => ({ name, type: 'user' }));
      plugins.push(...userPlugins);
    }

    return plugins;
  }

  /**
   * Detect server capabilities
   */
  detectCapabilities() {
    this.capabilities = ['memory', 'chat'];

    // Check for Neo4j
    const neo4jConfigPath = path.join(DATA_DIR, 'neo4j.json');
    if (fs.existsSync(neo4jConfigPath)) {
      this.capabilities.push('neo4j');
    }

    // Check for IPFS
    const ipfsConfigPath = path.join(DATA_DIR, 'ipfs.json');
    if (fs.existsSync(ipfsConfigPath)) {
      this.capabilities.push('ipfs');
    }

    // The wallet is a core feature the owner can switch off in Settings › Features
    if (require('./feature-registry').getFeatureRegistry().isEnabled('wallet')) {
      this.capabilities.push('wallet');
    }

    return this.capabilities;
  }

  /**
   * Load known peers from file
   */
  loadPeers() {
    ensureFederationDir();

    this.peersFileMissing = !fs.existsSync(PEERS_PATH);
    if (!this.peersFileMissing) {
      const peersData = JSON.parse(fs.readFileSync(PEERS_PATH, 'utf8'));
      for (const peer of peersData) {
        this.peers.set(peer.serverId, peer);
      }
      console.log(`🌐 Loaded ${this.peers.size} known peers`);
    }

    if (fs.existsSync(REMOVED_BLOCKS_PATH)) {
      const blocks = JSON.parse(fs.readFileSync(REMOVED_BLOCKS_PATH, 'utf8'));
      this.removedBlocks = new Map(Object.entries(blocks));
    }
    this.peersLoaded = true;
  }

  /**
   * Save peers to file
   */
  savePeers() {
    const peersArray = Array.from(this.peers.values());
    writeJsonAtomicSync(PEERS_PATH, peersArray);
  }

  saveRemovedBlocks() {
    writeJsonAtomicSync(REMOVED_BLOCKS_PATH, Object.fromEntries(this.removedBlocks));
  }

  /**
   * Copy a peer's current record (or its absence) to Neo4j. Resolves once the copy is done or has
   * been left for the next reconcile because Neo4j is unreachable; never rejects.
   */
  mirrorPeer(serverId) {
    return getPeerServiceLazy().mirror(this, serverId);
  }

  /**
   * The block a returning peer was removed with, if any. The peer's record carries it from here on.
   */
  takeRemovedBlock(serverId) {
    const block = this.removedBlocks.get(serverId);
    if (!block) return null;
    this.removedBlocks.delete(serverId);
    this.saveRemovedBlocks();
    return { ...block, trustLevel: BLOCKED };
  }

  /**
   * Drop a peer's record. A blocked peer leaves its block behind, so that it is still blocked when
   * bootstrap, the relay or the DHT bring it back.
   */
  forgetPeer(serverId) {
    const peer = this.peers.get(serverId);
    if (!peer) return false;

    if (peer.trustLevel === BLOCKED) {
      this.removedBlocks.set(serverId, { blockedAt: peer.blockedAt || null, blockReason: peer.blockReason || null });
      this.saveRemovedBlocks();
    }
    this.peers.delete(serverId);
    this.mirrorPeer(serverId);
    return true;
  }

  /**
   * Add or update a peer.
   * `manifest` is what the peer (or another node) reports about it, so it is remote data: it never sets trust or
   * protection. Those come only from `local` (this server's own bootstrap configuration, or the fact
   * that it saw the peer on the relay) or from what the owner already decided for this peer.
   * `local.trustLevel` can raise trust, never lower it, and a blocked peer stays blocked.
   *
   * A manifest with a different public key for a known peer is not that peer as far as this server
   * can tell (trust was given to the key it holds), so it is ignored and the owner is told. Only
   * `local.acceptKey` takes the new key: the owner entered it, or the peer is a bootstrap node of
   * this server's configuration still answering at the endpoint held for it. Trust then starts again
   * from what `local` grants; a block stays.
   * @param {object} manifest
   * @param {string} endpoint
   * @param {{trustLevel?: string, isProtected?: boolean, acceptKey?: boolean}} [local]
   */
  addPeer(manifest, endpoint, local = {}) {
    const current = this.peers.get(manifest.serverId);
    const keyChanged = this.hasKeyConflict(manifest);
    if (keyChanged) {
      const accepted = Boolean(local.acceptKey);
      console.log(`⚠️ Peer ${manifest.serverId} was reported with a different public key (${endpoint}): ${accepted ? 'key replaced, trust reset' : 'ignored'}`);
      coreNotice('peer-key-change', { serverId: manifest.serverId, endpoint, accepted });
      if (!accepted) return current;
    }

    // Clean up any stale peers with same endpoint but different serverId
    // This handles cases where a server's identity changed (e.g., after redeploy)
    for (const [existingId, existingPeer] of this.peers.entries()) {
      if (existingPeer.endpoint === endpoint && existingId !== manifest.serverId) {
        console.log(`🌐 Removing stale peer ${existingId} (endpoint ${endpoint} now has serverId ${manifest.serverId})`);
        this.forgetPeer(existingId);
      }
    }

    const known = keyChanged ? withoutEarnedTrust(current) : current || this.takeRemovedBlock(manifest.serverId);
    const isNew = !current;
    const peer = {
      ...known,
      serverId: manifest.serverId,
      publicKey: manifest.publicKey || known?.publicKey,
      // Seeing a peer on the relay does not take away the address it can be reached at directly
      endpoint: isRelayOnly(endpoint) && known?.endpoint && !isRelayOnly(known.endpoint) ? known.endpoint : endpoint,
      version: manifest.version || known?.version,
      capabilities: manifest.capabilities?.length ? manifest.capabilities : known?.capabilities || [],
      plugins: manifest.plugins?.length ? manifest.plugins : known?.plugins || [],
      trustLevel: mergeTrust(known?.trustLevel, local.trustLevel),
      isProtected: local.isProtected || known?.isProtected || false,
      customName: manifest.customName || known?.customName || null, // the peer's own advertised name
      lastSeen: new Date().toISOString(),
      addedAt: known?.addedAt || new Date().toISOString(),
      healthScore: 1.0,
      failedChecks: 0
    };

    this.peers.set(manifest.serverId, peer);
    this.savePeers();
    console.log(`🌐 Added/updated peer: ${peer.serverId}${peer.isProtected ? ' (protected)' : ''}`);
    if (isNew && !peer.isProtected && ['unknown', 'seen'].includes(peer.trustLevel)) coreNotice('peer-trust', peer);

    this.mirrorPeer(peer.serverId);

    // Broadcast to connected clients
    broadcast('federation:peer-update', {
      type: isNew ? 'added' : 'updated',
      peer: {
        serverId: peer.serverId,
        endpoint: peer.endpoint,
        capabilities: peer.capabilities,
        trustLevel: peer.trustLevel,
        isProtected: peer.isProtected,
        customName: peer.customName
      }
    });

    return peer;
  }

  /**
   * True when `manifest` names a known peer but carries a different public key than the one held for it
   */
  hasKeyConflict(manifest) {
    const held = this.peers.get(manifest?.serverId)?.publicKey;
    return Boolean(held && manifest.publicKey && manifest.publicKey !== held);
  }

  /**
   * Get a peer by server ID
   */
  getPeer(serverId) {
    return this.peers.get(serverId);
  }

  /**
   * The peer to pull a memory or audio export from: { peer }, or { error } when it is unknown,
   * blocked or known only through the relay (nothing is requested through the hub).
   */
  syncSource(serverId) {
    const peer = this.peers.get(serverId);
    if (!peer) return { error: 'Peer not found' };
    if (peer.trustLevel === BLOCKED) return { error: 'Peer is blocked' };
    if (isRelayOnly(peer.endpoint)) return { error: relayOnlyError('direct sync') };
    return { peer };
  }

  /**
   * Get all peers
   */
  getAllPeers() {
    return Array.from(this.peers.values());
  }

  /**
   * Peers for display: healthiest first, then most recently seen. Blocked peers are left out unless asked for.
   */
  listPeers({ trustLevel, minHealthScore = 0, includeBlocked = false } = {}) {
    return this.getAllPeers()
      .filter(peer => includeBlocked || peer.trustLevel !== BLOCKED)
      .filter(peer => !trustLevel || peer.trustLevel === trustLevel)
      .filter(peer => (peer.healthScore ?? 1) >= minHealthScore)
      .sort((a, b) => (b.healthScore ?? 1) - (a.healthScore ?? 1) || String(b.lastSeen || '').localeCompare(String(a.lastSeen || '')));
  }

  /**
   * Remove a peer (owner action)
   */
  removePeer(serverId) {
    const removed = this.forgetPeer(serverId);
    if (removed) {
      this.savePeers();
      console.log(`🌐 Removed peer: ${serverId}`);
    }
    return removed;
  }

  /**
   * Write a trust level the callers below have settled on
   */
  applyTrust(peer, trustLevel) {
    if (peer.trustLevel === trustLevel) return peer;

    peer.trustLevel = trustLevel;
    if (['verified', 'trusted'].includes(trustLevel)) peer.verifiedAt = new Date().toISOString();
    this.savePeers();
    this.mirrorPeer(peer.serverId);
    console.log(`🌐 Set trust level for ${peer.serverId}: ${trustLevel}`);
    return peer;
  }

  /**
   * The owner's choice of trust level. Returns null for an unknown peer or level, and for a blocked
   * peer: only unblockPeer() lifts a block.
   */
  setTrustLevel(serverId, trustLevel) {
    if (trustLevel === BLOCKED) return this.blockPeer(serverId);

    const peer = this.peers.get(serverId);
    if (!peer || peer.trustLevel === BLOCKED || !TRUST_LEVELS.includes(trustLevel)) return null;
    return this.applyTrust(peer, trustLevel);
  }

  /**
   * Trust a peer earned on an automatic path (verification, being reached): raises it to at least
   * `trustLevel`, never lowers it and leaves a blocked peer blocked.
   */
  raiseTrust(serverId, trustLevel) {
    const peer = this.peers.get(serverId);
    return peer ? this.applyTrust(peer, mergeTrust(peer.trustLevel, trustLevel)) : null;
  }

  /**
   * Block a peer (owner action): every trust check refuses it until unblockPeer()
   */
  blockPeer(serverId, reason = null) {
    const peer = this.peers.get(serverId);
    if (!peer) return null;

    peer.trustLevel = BLOCKED;
    peer.blockedAt = new Date().toISOString();
    peer.blockReason = reason || null;
    this.savePeers();
    this.mirrorPeer(serverId);
    console.log(`🚫 Blocked peer ${serverId}: ${reason || 'no reason given'}`);
    return peer;
  }

  /**
   * Unblock a peer (owner action), the only way out of 'blocked': it starts again at 'unknown'.
   * Also lifts the block of a peer that was removed while blocked.
   */
  unblockPeer(serverId) {
    const peer = this.peers.get(serverId);
    if (!peer) return this.takeRemovedBlock(serverId) ? { serverId, trustLevel: 'unknown' } : null;
    if (peer.trustLevel !== BLOCKED) return peer;

    delete peer.blockedAt;
    delete peer.blockReason;
    console.log(`🌐 Unblocked peer ${serverId}`);
    return this.applyTrust(peer, 'unknown');
  }

  /**
   * Update peer health after a check, a ping or a message. Health never changes trust.
   */
  updatePeerHealth(serverId, isHealthy, responseTimeMs = null) {
    const peer = this.peers.get(serverId);
    if (peer) {
      const score = (peer.healthScore ?? 1.0) + (isHealthy ? HEALTH_RECOVERY_RATE : -HEALTH_DECAY_RATE);
      peer.healthScore = Math.round(Math.min(1.0, Math.max(0, score)) * 100) / 100;
      peer.failedChecks = isHealthy ? 0 : (peer.failedChecks || 0) + 1;
      if (isHealthy) peer.lastSeen = new Date().toISOString();
      if (responseTimeMs !== null) peer.lastResponseTime = responseTimeMs;
      this.savePeers();
      this.mirrorPeer(serverId);
    }
    return peer;
  }

  /**
   * Reconcile with the FederationPeer nodes Neo4j holds. This store wins for every node the mirror
   * wrote. A node it did not write predates the mirror: a peer only Neo4j knows is taken in, and a
   * block or higher trust recorded only there is kept (blocks used to be written to Neo4j alone).
   * The same goes for every node when peers.json was missing at startup.
   * Returns the serverIds of nodes to delete: peers removed here while Neo4j was unreachable, and
   * peers removed while blocked (their block is kept here, see forgetPeer).
   */
  absorbMirror(nodes) {
    const restoring = this.peersFileMissing;
    this.peersFileMissing = false;
    const removed = [];
    let changed = false;

    for (const { mirrored, ...node } of nodes) {
      const peer = this.peers.get(node.serverId);
      if ((mirrored && !restoring) || this.removedBlocks.has(node.serverId)) {
        if (!peer) removed.push(node.serverId);
        continue;
      }

      const trustLevel = mergeTrust(peer?.trustLevel, node.trustLevel);
      if (peer && peer.trustLevel === trustLevel) continue;

      const blocked = trustLevel === BLOCKED && { blockedAt: node.blockedAt, blockReason: node.blockReason };
      this.peers.set(node.serverId, { ...(peer || node), ...blocked, trustLevel });
      changed = true;
      console.log(`🌐 Took ${node.serverId} (${trustLevel}) from the Neo4j peer copy`);
    }

    if (changed) this.savePeers();
    return removed;
  }

  /**
   * Sign a message for sending to peers
   */
  sign(message) {
    return signMessage(message, this.identity.secretKey);
  }

  /**
   * Verify a message from a peer
   */
  verify(message, signature, publicKey) {
    return verifySignature(message, signature, publicKey);
  }

  /**
   * Encrypt a message for a specific peer
   */
  encrypt(message, peerPublicKey) {
    return encryptForPeer(message, peerPublicKey, this.identity.secretKey);
  }

  /**
   * Decrypt a message from a peer
   */
  decrypt(encryptedData, peerPublicKey) {
    return decryptFromPeer(encryptedData, peerPublicKey, this.identity.secretKey);
  }

  /**
   * Generate a verification challenge
   */
  createChallenge(requesterId = null) {
    this.cleanupChallenges();
    const challenge = generateChallenge();
    const ttlMs = parseInt(process.env.FEDERATION_CHALLENGE_TTL_MS || '60000', 10);
    const issuedAt = Date.now();
    const expiresAt = issuedAt + (Number.isNaN(ttlMs) ? 60000 : ttlMs);

    this.challengeStore.set(challenge, {
      requesterId: requesterId || null,
      issuedAt,
      expiresAt,
      used: false
    });

    return challenge;
  }

  /**
   * Respond to a verification challenge
   */
  answerChallenge(challenge) {
    return respondToChallenge(challenge, this.identity.secretKey);
  }

  /**
   * Verify a challenge response from a peer
   */
  verifyChallenge(challenge, response, peerPublicKey, requesterId = null) {
    const record = this.challengeStore.get(challenge);
    if (!record) {
      return false;
    }

    if (record.used || record.expiresAt <= Date.now()) {
      this.challengeStore.delete(challenge);
      return false;
    }

    if (record.requesterId && requesterId && record.requesterId !== requesterId) {
      return false;
    }

    const ttlMs = parseInt(process.env.FEDERATION_CHALLENGE_TTL_MS || '60000', 10);
    const maxAge = Number.isNaN(ttlMs) ? 60000 : ttlMs;
    const isValid = verifyChallengeResponse(challenge, response, peerPublicKey, maxAge);

    if (isValid) {
      record.used = true;
      this.challengeStore.set(challenge, record);
    }

    return isValid;
  }

  /**
   * Send a secure (encrypted + signed) message to a peer
   * @param {string} serverId - The target peer's server ID
   * @param {object} message - The message to send
   * @returns {Promise<object>} - The peer's response
   */
  async sendSecureMessage(serverId, message) {
    const peer = this.peers.get(serverId);
    if (!peer) {
      return { success: false, error: 'Peer not found' };
    }
    if (isRelayOnly(peer.endpoint)) {
      return { success: false, error: relayOnlyError('a secure message') };
    }

    // Add metadata to message
    const fullMessage = {
      ...message,
      from: this.identity.serverId,
      timestamp: Date.now()
    };

    // Encrypt the message for the peer
    const encrypted = this.encrypt(fullMessage, peer.publicKey);
    if (!encrypted) {
      return { success: false, error: 'Encryption failed' };
    }

    // Sign the encrypted message
    const signature = this.sign(encrypted);

    // Send to peer
    const response = await peerRequest(peer.endpoint, '/api/federation/message', {
      body: { fromServerId: this.identity.serverId, encrypted, signature },
      timeout: 30000
    });

    if (!response.ok) {
      this.updatePeerHealth(serverId, false);
      return { success: false, error: response.error };
    }

    this.updatePeerHealth(serverId, true);
    return response.data;
  }

  /**
   * Perform mutual verification with a peer using challenge-response
   * @param {string} serverId - The target peer's server ID
   * @returns {Promise<object>} - Verification result
   */
  async verifyPeer(serverId) {
    const peer = this.peers.get(serverId);
    if (!peer) {
      return { success: false, error: 'Peer not found' };
    }
    if (peer.trustLevel === BLOCKED) {
      return { success: false, error: 'Peer is blocked: unblock it first' };
    }
    if (isRelayOnly(peer.endpoint)) {
      return { success: false, error: relayOnlyError('verification') };
    }

    // Step 1: Request a challenge from the peer
    const challengeResponse = await peerRequest(peer.endpoint, '/api/federation/verify/challenge', { body: {} });

    if (!challengeResponse.ok) {
      return { success: false, error: 'Failed to get challenge from peer' };
    }

    const { challenge, publicKey } = challengeResponse.data || {};

    // Verify the public key matches what we have
    if (publicKey !== peer.publicKey) {
      return { success: false, error: 'Public key mismatch' };
    }

    // Step 2: Create our response to their challenge
    const ourResponse = this.answerChallenge(challenge);

    // Step 3: Send our response back for verification
    const verifyResponse = await peerRequest(peer.endpoint, '/api/federation/verify/respond', {
      body: {
        challenge,
        response: ourResponse,
        serverId: this.identity.serverId,
        publicKey: this.identity.publicKey
      },
      json: false
    });

    if (!verifyResponse.ok) {
      return { success: false, error: 'Verification failed' };
    }

    // Verification raises trust to at least 'verified'
    this.raiseTrust(serverId, 'verified');
    this.updatePeerHealth(serverId, true);

    return { success: true, verified: true, serverId };
  }
}

// Singleton instance
let instance = null;

function getFederationService() {
  if (!instance) {
    instance = new FederationService();
    instance.initialize();
  }
  return instance;
}

// Shutdown hook: stops the shared service without creating it.
const stop = () => instance?.stop();

// Feature toggle hook: suspends or resumes the shared service, if it was ever started.
const setActive = (active) => instance?.setActive(active);

module.exports = {
  FederationService,
  getFederationService,
  stop,
  setActive,
  TRUST_LEVELS,
  mergeTrust,
  signMessage,
  verifySignature,
  generateChallenge,
  respondToChallenge
};
