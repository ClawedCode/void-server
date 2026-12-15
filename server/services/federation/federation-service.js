/**
 * Federation Service
 *
 * Manages server identity and peer-to-peer communication for the void-server federation.
 * Identity, signatures and peer verification come from @clawedcode/federation-bootstrap (Ed25519 keys,
 * base58); this file adds the peer store, trust, discovery and encrypted messages.
 */

const nacl = require('tweetnacl');
const {
  bs58,
  loadOrCreateIdentity,
  saveIdentity,
  signMessage,
  verifySignature,
  VERIFY_PROTOCOL,
  generateChallenge,
  verificationProof,
  isChallengeField,
  answerChallenge,
  verificationAnswerError,
  relayOnlyEndpoint,
  serverIdFromPublicKey,
  protocol: { buildManifest }
} = require('@clawedcode/federation-bootstrap');
const ed2curve = require('ed2curve');
const fs = require('fs');
const path = require('path');
const { isDeepStrictEqual } = require('util');
const { broadcast } = require('../../utils/broadcast');
const { coreNotice } = require('../core-notices');

// Lazy load peer-service to avoid circular dependencies
let peerServiceInstance = null;
function getPeerServiceLazy() {
  if (!peerServiceInstance) {
    const { getPeerService } = require('./peer-service');
    peerServiceInstance = getPeerService();
  }
  return peerServiceInstance;
}

const { DATA_DIR } = require('../../utils/data-dir');
const { writeJsonAtomicSync } = require('../../lib/atomic-json');
const { getScheduler } = require('../scheduler');
const { getBootstrapNodes, getFederationMode } = require('./bootstrap-nodes');
const { peerRequest, isRelayOnly, relayOnlyError } = require('./peer-http');
const { PLUGIN_MESSAGE, PLUGIN_TYPES, dispatchPluginMessage } = require('./plugin-message-hook');
const { openSecureMessage, sealReply } = require('./secure-message');
const { validateFederationEndpoint, sameEndpoint } = require('../../utils/endpoint-validation');

const ACCEPT_JSON = { 'Accept': 'application/json' };
// How the release before relay:sealed relayed a sealed plugin message (an addressed relay:message). Its sender
// reads this answer as "does not take plugin messages" (secure-message.openReply), rather than unconfirmed.
const LEGACY_RELAYED_SEALED = 'sealed_message';
const LEGACY_RELAYED_SEALED_ANSWER = Object.freeze({
  success: true,
  response: { type: 'unknown', error: 'Sealed messages through the relay travel as relay:sealed now: this server takes them only that way' }
});
const BOOTSTRAP_JOB = 'federation-bootstrap';
const BOOTSTRAP_INTERVAL = 5 * 60 * 1000; // 5 minutes
const FEDERATION_DIR = path.join(DATA_DIR, 'federation');
const IDENTITY_PATH = path.join(FEDERATION_DIR, 'identity.json');
const PEERS_PATH = path.join(FEDERATION_DIR, 'peers.json');
const REMOVED_BLOCKS_PATH = path.join(FEDERATION_DIR, 'removed-blocks.json');

// Trust levels, lowest to highest. 'blocked' is outside the order: only the owner sets or clears it.
const TRUST_LEVELS = ['unknown', 'seen', 'verified', 'trusted', 'blocked'];

// Text a peer advertises about itself (its display name, its version): a string, cut to 64 characters,
// or null. Anything else in a manifest is dropped, so no page has to guard against an object or a novel.
const MAX_ADVERTISED_TEXT = 64;
const advertisedText = (value) => (typeof value === 'string' && value.trim() ? value.trim().slice(0, MAX_ADVERTISED_TEXT) : null);
const BLOCKED = 'blocked';

// Health score steps: one per check, ping, relay departure or message this server makes or sees itself.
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

// Releases up to 0.17.5 marked a peer 'verified' without checking any signature. Such a level is put
// back to 'seen' and the record says so (`reverify`), until the owner verifies or trusts the peer
// again: by core migration 011 for peers.json, and here for what the Neo4j copy still holds.
const LEGACY_VERIFICATION = 'legacy-verification';

function withoutLegacyVerification({ verifiedAt, ...peer }) {
  return { ...peer, trustLevel: 'seen', reverify: { reason: LEGACY_VERIFICATION, at: new Date().toISOString(), ...(verifiedAt && { verifiedAt }) } };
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
 * Load or create server identity
 */
function loadIdentity() {
  ensureFederationDir();
  const { identity, created } = loadOrCreateIdentity(IDENTITY_PATH); // a new one is written owner-only
  console.log(`🌐 ${created ? 'Generated new' : 'Loaded'} server identity: ${identity.publicKey.slice(0, 8)}...`);
  return identity;
}

/**
 * Encrypt a message for a specific peer using their public key
 * Uses ed2curve for proper Ed25519 to Curve25519 key conversion
 */
function encryptForPeer(message, peerPublicKeyBase58, ourSecretKeyBase58, { encoding = 'base58' } = {}) {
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

  // base64 (plugin messages) is linear in the size where base58 is quadratic; the field is signed with the rest
  if (encoding === 'base64') {
    return { nonce: Buffer.from(nonce).toString('base64'), ciphertext: Buffer.from(encrypted).toString('base64'), encoding };
  }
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
  const decode = (value) => (encryptedData.encoding === 'base64' ? new Uint8Array(Buffer.from(value, 'base64')) : bs58.decode(value));
  const nonce = decode(encryptedData.nonce);
  const ciphertext = decode(encryptedData.ciphertext);
  if (nonce.length !== nacl.box.nonceLength) return null;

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

// Peer verification: the owner's server sends a peer a challenge and the peer signs it with its
// server key (see verification.js in @clawedcode/federation-bootstrap). The challenge is random, made
// for one request and never stored: it is gone when that request is answered, fails or times out.

const BASE58_KEY = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const isPublicKey = (value) =>
  typeof value === 'string' && BASE58_KEY.test(value) && bs58.decode(value).length === nacl.sign.publicKeyLength;

// The ID a void-server derives from its key (serverIdFromPublicKey): void- and 8 hex digits
const CANONICAL_ID = /^void-[0-9a-f]{8}$/;
// Every ID a peer may have. No `_`: an import id is fed_<ID without void->_<memory id>, so the first `_` after fed_
// must end the ID part (void-a_b with mem_c and void-a with mem_b_c would both give fed_a_b_c)
const PEER_ID = /^void-[a-z0-9-]{1,64}$/;

/**
 * True when `serverId` may stand for `publicKey`. Imports are named after the ID without its `void-` (fed_<rest>_...),
 * so a self-chosen ID could take another peer's import ids:
 * - every ID is `void-` and 1 to 64 lowercase letters, digits and `-` (PEER_ID): then no two IDs share an import prefix;
 * - an ID of the form every void-server derives from its key (`void-` and 8 hex digits) must be the one `publicKey`
 *   gives, so nobody can claim the ID of a void-server not seen yet;
 * - any other ID is taken as it is: a service that names itself, like the relay hub (void-mud-<8 hex>). It is bound to
 *   the first key it is recorded with, as every peer is (hasKeyConflict).
 * Something that is not a public key (absent, or not 32 base58 bytes) passes the key part: no signature verifies
 * against it, so it can neither import nor prove anything.
 */
const keyFitsServerId = (serverId, publicKey) => {
  if (typeof serverId !== 'string' || !PEER_ID.test(serverId)) return false;
  if (!CANONICAL_ID.test(serverId) || !isPublicKey(publicKey)) return true;
  return serverIdFromPublicKey(publicKey) === serverId;
};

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
   * pending first discovery or DHT bootstrap (the scheduler suspends the periodic jobs itself); on
   * reconnects the relay. Identity, peers and settings are kept either way.
   */
  setActive(active) {
    require('./dht-service').setActive(active);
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

    // Every peer this cycle changed, saved together at the end (a known peer that is reported again
    // as it is changes nothing and keeps its health)
    const changes = new Map();
    const record = (manifest, endpoint, local) => {
      const { change } = this.recordPeer(manifest, endpoint, local);
      if (change && changes.get(manifest.serverId) !== 'added') changes.set(manifest.serverId, change);
      return change === 'added';
    };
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

      if (manifest.serverId !== this.identity.serverId && record(manifest, node.endpoint, this.bootstrapFacts(manifest, node))) {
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

        // The node's word for where another server is. It gives a peer that is new here its address,
        // if that is one this server may contact (relay:// otherwise), and never moves a known peer.
        const reported = validateFederationEndpoint(peer.endpoint).ok ? peer.endpoint : relayOnlyEndpoint(peer.serverId);
        if (record(peer, reported)) {
          discovered++;
          console.log(`🌐 Relay bootstrap: Discovered peer ${peer.serverId} via ${label}`);
        }
      }
    }

    this.commitPeers(changes);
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

    // A sealed plugin message from a peer that can be reached only through the hub (relay:sealed)
    this.relayClient.onSealed((from, envelope) => this.receiveRelayedSealed(from, envelope));
    this.relayClient.onMessage(LEGACY_RELAYED_SEALED, () => LEGACY_RELAYED_SEALED_ANSWER);
  }

  /**
   * A sealed envelope the relay hub delivered (relay:sealed). It is opened like one
   * sent to /message: the signature is checked against the key on record for the sender it names, which must
   * be the sender the hub names. Only plugin messages travel this way; memory and audio requests keep their
   * own relay gate (relay-client-service.handleIncomingMessage).
   */
  receiveRelayedSealed(from, payload) {
    if (payload?.fromServerId !== from) {
      console.log(`❌ Relay: sealed message refused: the hub names ${from}, the envelope ${String(payload?.fromServerId).slice(0, 64)}`);
      return { success: false, error: 'The sender the relay names did not seal this message' };
    }
    const opened = openSecureMessage(this, payload);
    if (!opened.ok) return { success: false, error: opened.error };
    if (opened.message.type !== PLUGIN_MESSAGE) {
      console.log(`❌ Relay: sealed ${String(opened.message.type).slice(0, 40)} from ${from} refused: only plugin messages are relayed`);
      return { success: false, error: 'Only plugin messages travel through the relay' };
    }
    return dispatchPluginMessage(opened.message, opened.peer, { transport: 'relay' })
      .then(response => sealReply(this, opened.peer, payload, response));
  }

  /**
   * Hand a sealed envelope to the relay hub (relay:sealed) for a relay-only peer that is on the relay now.
   * Resolves like deliverSealed(): { ok: true, data } with the peer's answer (still to be opened: the hub
   * passed it on), or { ok: false, code, error } with the relay client's code (sendSealed: relay-unsupported
   * for a hub that cannot carry it, peer-offline, peer-unsupported, relay-unconfirmed, ...); never rejects.
   */
  async relaySealed(serverId, envelope, { timeout = 30000 } = {}) {
    const relay = this.relayClient;
    if (!relay?.isPeerConnected?.(serverId)) return { ok: false, status: 0, error: 'The peer is not on the relay now' };
    const sent = await relay.sendSealed(serverId, envelope, { timeoutMs: timeout });
    if (!sent.ok) return { ok: false, status: 0, code: sent.code, error: sent.error };
    this.updatePeerHealth(serverId, true);
    return { ok: true, status: 200, data: sent.answer };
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
    return buildManifest({
      identity: this.identity,
      version: this.getVersion(),
      capabilities: this.capabilities,
      plugins: this.getPluginList()
    });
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
    saveIdentity(IDENTITY_PATH, this.identity);
    console.log(`🌐 Server custom name set: ${trimmed || '(cleared)'}`);
    return { success: true, customName: trimmed || null };
  }

  /**
   * Get current version from package.json
   */
  getVersion() {
    const packagePath = path.resolve(__dirname, '../../../package.json');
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
   * Get list of installed plugins
   */
  getPluginList() {
    const pluginsDir = path.resolve(__dirname, '../../../plugins');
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
    if (require('../feature-registry').getFeatureRegistry().isEnabled('wallet')) {
      this.capabilities.push('wallet');
    }

    return this.capabilities;
  }

  /**
   * Load known peers from file. A peer held with a public key that does not give its server ID is left out (and so
   * dropped at the next save): every void-server derives its ID from its key, so such a record names another server.
   */
  loadPeers() {
    ensureFederationDir();

    this.peersFileMissing = !fs.existsSync(PEERS_PATH);
    if (!this.peersFileMissing) {
      const peersData = JSON.parse(fs.readFileSync(PEERS_PATH, 'utf8'));
      for (const peer of peersData) {
        if (!this.keyFits(peer.serverId, peer.publicKey)) {
          // A protected (bootstrap) node is never dropped by this check: the owner is told instead
          const kept = Boolean(peer.isProtected);
          console.log(`⚠️ Peer ${peer.serverId}: its server ID does not fit its public key${kept ? ' (protected: kept)' : ', left out'}`);
          coreNotice('peer-id-mismatch', { serverId: peer.serverId, stored: true, kept });
          if (!kept) continue;
        }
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
   * Record the server that answered at `node.endpoint`, a bootstrap node of this server's own
   * configuration. Trust and protection come from that configuration, never from the answer. The
   * configuration names the endpoint, so the server there may bring a new key, or a new identity
   * that replaces the one recorded at that endpoint. An answer that names a peer held at another
   * address is that peer only on the answering server's word: it is taken like any other server's
   * report, which grants nothing and moves nothing.
   * Returns what addPeer() returns.
   */
  addBootstrapPeer(manifest, node) {
    return this.addPeer(manifest, node.endpoint, this.bootstrapFacts(manifest, node));
  }

  /**
   * What this server's own configuration says about the server that answered at bootstrap `node` (see addBootstrapPeer).
   * The node's endpoint is authoritative for the ID it answers with: it takes a record held at that endpoint, and, for a
   * self-named ID (the relay hub's), one that is unprotected and known only through the relay. On a fresh install the
   * relay lists peers before bootstrap runs, and the hub does not check a registering ID against its key, so a relay
   * user could otherwise register under the hub's ID first and keep the real hub out. A derived ID is its key's, so a
   * relay record that holds it is that server, whatever the node says.
   */
  bootstrapFacts(manifest, node) {
    const held = this.peers.get(manifest?.serverId);
    const squatted = held && !held.isProtected && isRelayOnly(held.endpoint) && !CANONICAL_ID.test(manifest.serverId);
    const vouchedFor = !held || sameEndpoint(held.endpoint, node.endpoint) || squatted;
    return vouchedFor ? {
      ...(node.trusted && { trustLevel: 'trusted' }),
      ...(node.protected && { isProtected: true }),
      acceptKey: true,
      byOwner: true,
      reached: true
    } : {};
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
   * from what `local` grants; a block stays. A known peer held without a key takes its first one the
   * same way only: whoever reports a key first would otherwise become that peer.
   *
   * `endpoint` is remote data too unless the owner entered it. It is stored as `relay://<serverId>`
   * or as the origin of an address the endpoint check allows; with any other endpoint nothing is
   * recorded. A peer that is new here takes it. A known peer keeps the address it has, unless
   * `local.byOwner` (the owner named this endpoint: entered it, or it is a bootstrap node of the
   * configuration) or `local.signedEndpoint` (the peer signed this endpoint with the key already on
   * record, as in a DHT announcement). Only `local.byOwner` also drops a peer recorded at the same
   * endpoint under another server ID.
   *
   * Health and "last seen" are this server's own observations: they start fresh for a new peer and
   * with `local.reached` (this server just reached the peer or saw it on the relay), and are
   * otherwise left alone.
   *
   * A report that changes nothing in the record writes nothing.
   *
   * Returns the peer as recorded, the unchanged record when the report was ignored, or undefined.
   * @param {object} manifest
   * @param {string} endpoint
   * @param {{trustLevel?: string, isProtected?: boolean, acceptKey?: boolean, byOwner?: boolean, signedEndpoint?: boolean, reached?: boolean}} [local]
   */
  addPeer(manifest, endpoint, local = {}) {
    const { peer, change } = this.recordPeer(manifest, endpoint, local);
    if (change) this.commitPeers(new Map([[peer.serverId, change]]));
    return peer;
  }

  /**
   * addPeer() without saving: updates the record in memory and returns { peer, change }, where
   * change is 'added', 'updated' or null (nothing changed). The caller hands the changes to
   * commitPeers(), so that many reports (a discovery cycle) are saved once.
   */
  recordPeer(manifest, endpoint, local = {}) {
    const serverId = manifest?.serverId;
    if (typeof serverId !== 'string' || !serverId) return { peer: undefined, change: null };

    const current = this.peers.get(serverId);
    const unchanged = { peer: current, change: null };
    // A report whose ID does not fit its key speaks for someone else, unless it is a protected (bootstrap) node,
    // which is never dropped by this check (the owner is told; a different key for it is still refused below)
    if (!this.keyFits(serverId, manifest.publicKey)) {
      const kept = Boolean(local.isProtected || current?.isProtected);
      console.log(`⚠️ Peer ${serverId}: its server ID does not fit its public key${kept ? ' (protected: kept)' : ', not recorded'}`);
      coreNotice('peer-id-mismatch', { serverId, stored: false, kept });
      if (!kept) return unchanged;
    }
    const relayOnly = isRelayOnly(endpoint);
    const checked = relayOnly ? null : validateFederationEndpoint(endpoint);
    if (checked && !checked.ok) {
      console.log(`⚠️ Peer ${serverId} not recorded: ${checked.reason}`);
      return unchanged;
    }
    const address = relayOnly ? relayOnlyEndpoint(serverId) : checked.origin;

    const keyChanged = this.hasKeyConflict(manifest);
    if (keyChanged) {
      const accepted = Boolean(local.acceptKey);
      console.log(`⚠️ Peer ${serverId} was reported with a different public key (${address}): ${accepted ? 'key replaced, trust reset' : 'ignored'}`);
      coreNotice('peer-key-change', { serverId, endpoint: address, accepted });
      if (!accepted) return unchanged;
    }

    // A configured bootstrap node is recorded from its own endpoint only (bootstrapFacts): what the relay, a peer list or
    // the DHT report under its ID changes nothing
    if (!local.byOwner && this.isConfiguredNode(current)) return unchanged;

    // The owner named this endpoint: a peer recorded there under another ID is that server's old
    // identity (after a redeploy, say) and is replaced. Nothing another server says about an
    // endpoint does this.
    if (local.byOwner && !relayOnly) {
      for (const [existingId, existingPeer] of this.peers.entries()) {
        if (existingId !== serverId && sameEndpoint(existingPeer.endpoint, address)) {
          console.log(`🌐 Removing stale peer ${existingId} (endpoint ${address} now has serverId ${serverId})`);
          this.forgetPeer(existingId);
        }
      }
    }

    const known = keyChanged ? withoutEarnedTrust(current) : current || this.takeRemovedBlock(serverId);
    const isNew = !current;
    const signedByHeldKey = Boolean(local.signedEndpoint && current?.publicKey && manifest.publicKey === current.publicKey);
    const takesAddress = !current?.endpoint || sameEndpoint(current.endpoint, address) || (!relayOnly && (local.byOwner || signedByHeldKey));
    const fresh = isNew || Boolean(local.reached);
    const now = new Date().toISOString();
    const peer = {
      ...known,
      serverId,
      publicKey: (isNew || local.acceptKey) && manifest.publicKey ? manifest.publicKey : known?.publicKey,
      endpoint: takesAddress ? address : current.endpoint,
      version: advertisedText(manifest.version) || advertisedText(known?.version) || undefined,
      capabilities: manifest.capabilities?.length ? manifest.capabilities : known?.capabilities || [],
      plugins: manifest.plugins?.length ? manifest.plugins : known?.plugins || [],
      trustLevel: mergeTrust(known?.trustLevel, local.trustLevel),
      isProtected: local.isProtected || known?.isProtected || false,
      customName: advertisedText(manifest.customName) || advertisedText(known?.customName), // the peer's own advertised name
      lastSeen: fresh ? now : known.lastSeen,
      addedAt: known?.addedAt || now,
      healthScore: fresh ? 1.0 : known.healthScore ?? 1.0,
      failedChecks: fresh ? 0 : known.failedChecks || 0
    };

    if (current && isDeepStrictEqual(peer, current)) return unchanged;

    this.peers.set(serverId, peer);
    console.log(`🌐 Added/updated peer: ${peer.serverId}${peer.isProtected ? ' (protected)' : ''}`);
    if (isNew && !peer.isProtected && ['unknown', 'seen'].includes(peer.trustLevel)) coreNotice('peer-trust', peer);
    return { peer, change: isNew ? 'added' : 'updated' };
  }

  /**
   * Save peers that recordPeer() changed: one write of the peer store, then each peer's Neo4j copy
   * and an update to connected clients. `changes` maps serverId to 'added' or 'updated'.
   */
  commitPeers(changes) {
    if (changes.size === 0) return;
    this.savePeers();
    for (const [serverId, type] of changes) {
      this.mirrorPeer(serverId);
      const peer = this.peers.get(serverId);
      if (!peer) continue; // replaced later in the same batch: forgetPeer() already copied that
      broadcast('federation:peer-update', {
        type,
        peer: {
          serverId: peer.serverId,
          endpoint: peer.endpoint,
          capabilities: peer.capabilities,
          trustLevel: peer.trustLevel,
          isProtected: peer.isProtected,
          customName: peer.customName
        }
      });
    }
  }

  /** keyFitsServerId(), as a method so that a test can stand in a second key that gives the same derived ID */
  keyFits(serverId, publicKey) {
    return keyFitsServerId(serverId, publicKey);
  }

  /**
   * True when `manifest` names a known peer but carries a different public key than the one held for it: every ID is
   * bound to the first key it was recorded with. For a derived ID (keyFits) that takes a key whose hash begins as the
   * held one's does; a self-named ID (the relay hub's) is bound this way only.
   */
  hasKeyConflict(manifest) {
    const held = this.peers.get(manifest?.serverId)?.publicKey;
    return Boolean(held && manifest.publicKey && manifest.publicKey !== held);
  }

  /** True when `peer` is a bootstrap node of this server's configuration: protected and held at a configured endpoint */
  isConfiguredNode(peer) {
    return Boolean(peer?.isProtected) && getBootstrapNodes().some(node => sameEndpoint(peer.endpoint, node.endpoint));
  }

  /**
   * The public key `serverId` is held with now: this server's own, or a known peer's that is not blocked; else null
   */
  heldKey(serverId) {
    if (serverId === this.identity?.serverId) return this.identity.publicKey;
    const peer = this.peers.get(serverId);
    return peer && peer.trustLevel !== BLOCKED && peer.publicKey ? peer.publicKey : null;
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
    if (['verified', 'trusted'].includes(trustLevel)) {
      peer.verifiedAt = new Date().toISOString();
      delete peer.reverify;
    }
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
   * Update peer health after this server's own check, ping or message, or a change in the peer's
   * presence on the relay. Nothing a caller says about a peer moves it. Health never changes trust.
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
   * block or higher trust recorded only there is kept (blocks used to be written to Neo4j alone),
   * except 'verified': before the mirror that level was given without checking a signature, so it
   * comes in as 'seen' with the re-verify mark (withoutLegacyVerification).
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
      if (!node.isProtected && !this.keyFits(node.serverId, node.publicKey)) continue;
      const peer = this.peers.get(node.serverId);
      if ((mirrored && !restoring) || this.removedBlocks.has(node.serverId)) {
        if (!peer) removed.push(node.serverId);
        continue;
      }

      const held = !mirrored && node.trustLevel === 'verified' ? withoutLegacyVerification(node) : node;
      const trustLevel = mergeTrust(peer?.trustLevel, held.trustLevel);
      if (peer && peer.trustLevel === trustLevel) continue;

      const blocked = trustLevel === BLOCKED && { blockedAt: node.blockedAt, blockReason: node.blockReason };
      const reverify = held.reverify && trustLevel === held.trustLevel && { reverify: held.reverify };
      this.peers.set(node.serverId, { ...(peer || held), ...blocked, ...reverify, trustLevel });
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
  encrypt(message, peerPublicKey, options) {
    return encryptForPeer(message, peerPublicKey, this.identity.secretKey, options);
  }

  /**
   * Decrypt a message from a peer
   */
  decrypt(encryptedData, peerPublicKey) {
    return decryptFromPeer(encryptedData, peerPublicKey, this.identity.secretKey);
  }

  /**
   * This server's answer to another server's verification challenge: its signature over the
   * challenge and both server IDs (see verificationProof)
   */
  answerChallenge(challenge, verifierId) {
    return answerChallenge(this.identity, challenge, verifierId);
  }

  /**
   * A message sealed for a known peer: { envelope: { fromServerId, encrypted, signature } }, or
   * { error, code } when the peer is unknown, has no public key on record or encryption fails.
   * The message is encrypted to the peer's key (nacl.box with both Ed25519 keys converted to X25519)
   * and carries this server's ID and the time it was made; the signature covers the encrypted object.
   * Only the peer can read it, and the peer checks the signature against the key it holds for this
   * server, whichever way the envelope travels (HTTP to the peer, or the relay hub). Plugin messages and
   * their replies are encoded base64, every other type base58 (what older releases read).
   */
  sealMessage(serverId, message) {
    const peer = this.peers.get(serverId);
    if (!peer) return { error: 'Peer not found', code: 'unknown-peer' };
    if (!peer.publicKey) return { error: 'No public key is held for this peer', code: 'no-key' };

    const fullMessage = { ...message, from: this.identity.serverId, timestamp: Date.now() };
    const encrypted = this.encrypt(fullMessage, peer.publicKey, { encoding: PLUGIN_TYPES.has(message.type) ? 'base64' : 'base58' });
    if (!encrypted) return { error: 'Encryption failed', code: 'no-key' };

    return { envelope: { fromServerId: this.identity.serverId, encrypted, signature: this.sign(encrypted) } };
  }

  /**
   * POST a sealed envelope to a peer's /message route: what peerRequest() resolves (never rejects).
   * The peer's health follows the outcome.
   */
  async deliverSealed(serverId, envelope, { timeout = 30000 } = {}) {
    const peer = this.peers.get(serverId);
    if (!peer) return { ok: false, status: 0, error: 'Peer not found' };
    if (isRelayOnly(peer.endpoint)) return { ok: false, status: 0, error: relayOnlyError('a secure message') };

    const response = await peerRequest(peer.endpoint, '/api/federation/message', { body: envelope, timeout });
    this.updatePeerHealth(serverId, response.ok);
    return response;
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

    const sealed = this.sealMessage(serverId, message);
    if (sealed.error) {
      return { success: false, error: sealed.error };
    }

    const response = await this.deliverSealed(serverId, sealed.envelope);
    if (!response.ok) {
      return { success: false, error: response.error };
    }
    return response.data;
  }

  /**
   * Verify a peer (owner action): send it a fresh challenge and check the signature it returns
   * against the public key already held for it. Only a valid signature raises trust to at least
   * 'verified'; nothing the peer says about itself is taken on trust.
   * @param {string} serverId - The peer to verify
   * @returns {Promise<{success: boolean, verified?: boolean, serverId?: string, trustLevel?: string, error?: string}>}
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
    if (!peer.publicKey) {
      return { success: false, error: 'No public key is held for this peer: remove it and add it again' };
    }

    const challenge = generateChallenge();
    const answer = await peerRequest(peer.endpoint, '/api/federation/verify/respond', {
      body: { challenge, serverId: this.identity.serverId }
    });

    const error = this.verificationFailure(peer, challenge, answer);
    if (error) {
      if (!answer.ok) this.updatePeerHealth(serverId, false);
      console.log(`❌ Peer ${serverId} not verified: ${error}`);
      return { success: false, verified: false, error };
    }

    const { trustLevel } = this.raiseTrust(serverId, 'verified');
    this.updatePeerHealth(serverId, true);
    console.log(`✅ Peer ${serverId} verified`);

    return { success: true, verified: true, serverId, trustLevel };
  }

  /**
   * Why `answer` (the peer's reply to `challenge`) does not verify `peer`, the record the challenge
   * was sent for, or null when it does.
   */
  verificationFailure(peer, challenge, answer) {
    if (!answer.ok) return `The peer did not answer the verification challenge: ${answer.error}`;

    // The owner may have blocked, removed or re-keyed the peer while it was answering
    const held = this.peers.get(peer.serverId);
    if (!held || held.trustLevel === BLOCKED || held.publicKey !== peer.publicKey) {
      return 'The peer changed while it was being verified: try again';
    }

    return verificationAnswerError(answer.data, { challenge, verifierId: this.identity.serverId, expected: peer });
  }
}

// Singleton instance
let instance = null;

function getFederationService() {
  if (!instance) {
    // Kept only once initialized: a failure (an unreadable identity.json, say) is retried on the next call
    const service = new FederationService();
    service.initialize();
    instance = service;
  }
  return instance;
}

let starting = null;

/**
 * Bring federation up in the background: identity and peers, the relay connection (or the DHT in
 * DHT mode), peer discovery and peer health checks. Logs one line when it has started or failed.
 * Resolves either way, never rejects; calling it again while started does nothing.
 * The server calls it after listen() unless the federation feature is off or FEDERATION_AUTOSTART
 * is false; otherwise federation starts on the first federation request.
 */
function start() {
  if (!starting) {
    starting = Promise.resolve()
      .then(() => {
        const federation = getFederationService();
        return getPeerServiceLazy().start(federation).then(() => federation);
      })
      .then(
        federation => console.log(`🌐 Federation started: ${federation.identity.serverId} (${getFederationMode()} mode)`),
        err => {
          starting = null;
          console.log(`❌ Federation failed to start: ${err.message}`);
        }
      );
  }
  return starting;
}

// FEDERATION_AUTOSTART=false keeps federation from starting at boot (the unit runner and the boot smoke test set it)
const autostartEnabled = () => process.env.FEDERATION_AUTOSTART !== 'false';

// Shutdown hook: stops the shared service without creating it.
const stop = () => instance?.stop();

// Feature toggle hook: suspends or resumes the shared service, if it was ever started.
const setActive = (active) => instance?.setActive(active);

module.exports = {
  keyFitsServerId,
  FederationService,
  getFederationService,
  loadIdentity,
  start,
  autostartEnabled,
  stop,
  setActive,
  TRUST_LEVELS,
  advertisedText,
  mergeTrust,
  signMessage,
  VERIFY_PROTOCOL,
  verificationProof,
  isChallengeField
};
