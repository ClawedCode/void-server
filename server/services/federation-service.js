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

const BOOTSTRAP_JOB = 'federation-bootstrap';
const BOOTSTRAP_INTERVAL = 5 * 60 * 1000; // 5 minutes
const FEDERATION_DIR = path.join(DATA_DIR, 'federation');
const IDENTITY_PATH = path.join(FEDERATION_DIR, 'identity.json');
const PEERS_PATH = path.join(FEDERATION_DIR, 'peers.json');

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
    this.peers = new Map();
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
    const federationMode = process.env.FEDERATION_MODE || 'relay';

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
    const BOOTSTRAP_PATH = path.join(DATA_DIR, 'federation', 'bootstrap-nodes.json');

    const defaultBootstrap = [
      { endpoint: 'https://void-mud.onrender.com', name: 'ClawedCode Primary', trusted: true, protected: true }
    ];

    let customNodes = [];
    if (fs.existsSync(BOOTSTRAP_PATH)) {
      try {
        customNodes = JSON.parse(fs.readFileSync(BOOTSTRAP_PATH, 'utf8'));
      } catch (e) {
        console.error(`🌐 Failed to read bootstrap-nodes.json: ${e.message}`);
      }
    }

    const bootstrapNodes = [...defaultBootstrap, ...customNodes];
    console.log(`🌐 Relay bootstrap: Discovering peers from ${bootstrapNodes.length} node(s)...`);

    let discovered = 0;

    for (const node of bootstrapNodes) {
      try {
        // Fetch the bootstrap node's own manifest
        const baseUrl = node.endpoint.replace(/\/$/, '');
        const manifestUrl = `${baseUrl}/api/federation/manifest`;
        const response = await fetch(manifestUrl, {
          headers: { 'Accept': 'application/json' },
          signal: AbortSignal.timeout(10000)
        });

        const contentType = response.headers.get('content-type') || '';
        if (!response.ok || !contentType.includes('application/json')) continue;

        const data = await response.json();
        const manifest = data.manifest || data;

        if (manifest.serverId && manifest.serverId !== this.identity.serverId) {
          // Trust and protection come from this server's own bootstrap config, never from the manifest
          this.addPeer(manifest, node.endpoint, {
            ...(node.trusted && { trustLevel: 'trusted' }),
            ...(node.protected && { isProtected: true })
          });
          discovered++;
          console.log(`🌐 Relay bootstrap: Discovered ${manifest.serverId} at ${node.endpoint}`);
        }

        // Also fetch this node's known peers to discover relay-connected peers
        try {
          const peersUrl = `${baseUrl}/api/federation/peers`;
          const peersResponse = await fetch(peersUrl, {
            headers: { 'Accept': 'application/json' },
            signal: AbortSignal.timeout(10000)
          });

          const peersContentType = peersResponse.headers.get('content-type') || '';
          if (peersResponse.ok && peersContentType.includes('application/json')) {
            const peersData = await peersResponse.json();
            const peers = peersData.peers || [];

            for (const peer of peers) {
              if (!peer.serverId || peer.serverId === this.identity.serverId) continue;

              const isNew = !this.peers.has(peer.serverId);
              // Use the peer's reported endpoint, or fall back to relay://
              const peerEndpoint = peer.endpoint || `relay://${peer.serverId}`;
              this.addPeer(peer, peerEndpoint);
              if (isNew) {
                discovered++;
                console.log(`🌐 Relay bootstrap: Discovered peer ${peer.serverId} via ${node.name || node.endpoint}`);
              }
            }
          }
        } catch (peerErr) {
          // Peer list fetch is best-effort; may require auth on some servers
          console.log(`🌐 Relay bootstrap: Could not fetch peer list from ${node.name || node.endpoint}: ${peerErr.message}`);
        }
      } catch (err) {
        console.log(`🌐 Relay bootstrap: Failed to reach ${node.name || node.endpoint}: ${err.message}`);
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
    return process.env.FEDERATION_MODE || 'relay';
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

    if (fs.existsSync(PEERS_PATH)) {
      const peersData = JSON.parse(fs.readFileSync(PEERS_PATH, 'utf8'));
      for (const peer of peersData) {
        this.peers.set(peer.serverId, peer);
      }
      console.log(`🌐 Loaded ${this.peers.size} known peers`);
    }
  }

  /**
   * Save peers to file
   */
  savePeers() {
    const peersArray = Array.from(this.peers.values());
    writeJsonAtomicSync(PEERS_PATH, peersArray);
  }

  /**
   * Add or update a peer.
   * `manifest` is what the peer (or another node) reports about it, so it is remote data: it never sets trust or
   * protection. Those come only from `local` (this server's own bootstrap configuration)
   * or from what the owner already decided for this peer.
   * @param {object} manifest
   * @param {string} endpoint
   * @param {{trustLevel?: string, isProtected?: boolean}} [local]
   */
  addPeer(manifest, endpoint, local = {}) {
    // Clean up any stale peers with same endpoint but different serverId
    // This handles cases where a server's identity changed (e.g., after redeploy)
    for (const [existingId, existingPeer] of this.peers.entries()) {
      if (existingPeer.endpoint === endpoint && existingId !== manifest.serverId) {
        console.log(`🌐 Removing stale peer ${existingId} (endpoint ${endpoint} now has serverId ${manifest.serverId})`);
        this.peers.delete(existingId);
      }
    }

    const isNew = !this.peers.has(manifest.serverId);
    const existingPeer = this.peers.get(manifest.serverId);
    const peer = {
      serverId: manifest.serverId,
      publicKey: manifest.publicKey,
      endpoint,
      version: manifest.version,
      capabilities: manifest.capabilities,
      plugins: manifest.plugins,
      trustLevel: local.trustLevel || existingPeer?.trustLevel || 'unknown',
      isProtected: local.isProtected || existingPeer?.isProtected || false,
      customName: manifest.customName || existingPeer?.customName || null, // the peer's own advertised name
      lastSeen: new Date().toISOString(),
      addedAt: existingPeer?.addedAt || new Date().toISOString(),
      healthScore: 1.0,
      failedChecks: 0
    };

    this.peers.set(manifest.serverId, peer);
    this.savePeers();
    console.log(`🌐 Added/updated peer: ${peer.serverId}${peer.isProtected ? ' (protected)' : ''}`);
    if (isNew && !peer.isProtected && ['unknown', 'seen'].includes(peer.trustLevel)) coreNotice('peer-trust', peer);

    // Save to Neo4j for persistent storage
    const peerService = getPeerServiceLazy();
    peerService.upsertPeer(peer).catch(err => {
      console.error(`🌐 Failed to save peer to Neo4j: ${err.message}`);
    });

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
   * Get a peer by server ID
   */
  getPeer(serverId) {
    return this.peers.get(serverId);
  }

  /**
   * Get all peers
   */
  getAllPeers() {
    return Array.from(this.peers.values());
  }

  /**
   * Remove a peer
   */
  removePeer(serverId) {
    const removed = this.peers.delete(serverId);
    if (removed) {
      this.savePeers();
      console.log(`🌐 Removed peer: ${serverId}`);
    }
    return removed;
  }

  /**
   * Update peer trust level after verification
   */
  setTrustLevel(serverId, trustLevel) {
    const peer = this.peers.get(serverId);
    if (peer) {
      peer.trustLevel = trustLevel;
      peer.verifiedAt = new Date().toISOString();
      this.savePeers();
      console.log(`🌐 Set trust level for ${serverId}: ${trustLevel}`);
    }
    return peer;
  }

  /**
   * Update peer health after check
   */
  updatePeerHealth(serverId, isHealthy) {
    const peer = this.peers.get(serverId);
    if (peer) {
      if (isHealthy) {
        peer.lastSeen = new Date().toISOString();
        peer.failedChecks = 0;
        peer.healthScore = Math.min(1.0, peer.healthScore + 0.1);
      } else {
        peer.failedChecks = (peer.failedChecks || 0) + 1;
        peer.healthScore = Math.max(0, peer.healthScore - 0.2);
      }
      this.savePeers();
    }
    return peer;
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
    const url = `${peer.endpoint.replace(/\/$/, '')}/api/federation/message`;
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fromServerId: this.identity.serverId,
        encrypted,
        signature
      }),
      signal: AbortSignal.timeout(30000)
    }).catch(err => ({ ok: false, error: err.message }));

    if (!response.ok) {
      this.updatePeerHealth(serverId, false);
      return { success: false, error: response.error || response.statusText };
    }

    this.updatePeerHealth(serverId, true);
    return await response.json();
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

    // Step 1: Request a challenge from the peer
    const challengeUrl = `${peer.endpoint.replace(/\/$/, '')}/api/federation/verify/challenge`;
    const challengeResponse = await fetch(challengeUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
      signal: AbortSignal.timeout(10000)
    }).catch(err => ({ ok: false, error: err.message }));

    if (!challengeResponse.ok) {
      return { success: false, error: 'Failed to get challenge from peer' };
    }

    const { challenge, publicKey } = await challengeResponse.json();

    // Verify the public key matches what we have
    if (publicKey !== peer.publicKey) {
      return { success: false, error: 'Public key mismatch' };
    }

    // Step 2: Create our response to their challenge
    const ourResponse = this.answerChallenge(challenge);

    // Step 3: Send our response back for verification
    const verifyUrl = `${peer.endpoint.replace(/\/$/, '')}/api/federation/verify/respond`;
    const verifyResponse = await fetch(verifyUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        challenge,
        response: ourResponse,
        serverId: this.identity.serverId,
        publicKey: this.identity.publicKey
      }),
      signal: AbortSignal.timeout(10000)
    }).catch(err => ({ ok: false, error: err.message }));

    if (!verifyResponse.ok) {
      return { success: false, error: 'Verification failed' };
    }

    // Update trust level
    this.setTrustLevel(serverId, 'verified');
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
  signMessage,
  verifySignature,
  generateChallenge,
  respondToChallenge
};
