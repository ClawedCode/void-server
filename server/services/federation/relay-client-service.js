/**
 * Relay Client Service
 *
 * WebSocket client that connects to void-mud relay hub: presence (which peers are online), update
 * notices and publishing signed memories and audio to the hub, without a PUBLIC_URL.
 * Requires CLAWED token authentication (500K+ threshold).
 *
 * This server sends no peer-to-peer requests through the hub: a peer known only by `relay://<id>`
 * cannot be synced with (see "Relay-only peers" in docs/FEDERATION.md). The one exception is a sealed
 * plugin message (sendToPeer), which the hub carries but cannot read or forge. Messages other peers relay
 * to it are answered by the handlers registered with onMessage(), behind the checks in
 * handleIncomingMessage().
 */

const { io } = require('socket.io-client');
const crypto = require('crypto');
const { RELAY_EVENTS, relaySocketUrl, relayAuthMessage, relayOnlyEndpoint } = require('@clawedcode/federation-bootstrap');
const fs = require('fs');
const path = require('path');
const { dataPath } = require('../../utils/data-dir');
const { broadcast } = require('../../utils/broadcast');
const walletService = require('../wallet/wallet-service');
const { getMemorySyncService } = require('./memory-sync-service');
const { writeJsonAtomicSync } = require('../../lib/atomic-json');
const { safeListener } = require('../../lib/safe-listener');
const { parseJson } = require('./peer-http');
const { checkPeerTrust, RELAY_METHOD, DATA_MESSAGE_TYPES, DATA_TRUST_LEVELS } = require('./peer-trust');
const { FEDERATION_MAX_BODY_SIZE } = require('../../middleware/body-parser');

// Default relay URL
const { getRelayUrl } = require('./bootstrap-nodes');

// Session token persistence file
const SESSION_FILE = dataPath('federation-session.json');

// Federation settings file (stores selected auth wallet, etc.)
const SETTINGS_FILE = dataPath('federation-settings.json');

/**
 * Load federation settings from disk
 */
function loadFederationSettings() {
  if (fs.existsSync(SETTINGS_FILE)) {
    return JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
  }
  return {};
}

/**
 * The wallets on this server the relay could sign in with, and the one it does: the one chosen in the
 * federation settings, else the first. Read without a relay connection too (the Federation Overview).
 */
function relayWallets() {
  const settings = loadFederationSettings();
  const availableWallets = [];
  for (const group of walletService.getWalletGroups() || []) {
    for (const addr of group.addresses || []) {
      availableWallets.push({ publicKey: addr.publicKey, label: addr.label || group.name || 'Wallet' });
    }
  }
  const chosen = settings.authWalletPublicKey && availableWallets.find(w => w.publicKey === settings.authWalletPublicKey);
  return { authWallet: chosen || availableWallets[0] || null, availableWallets };
}

/**
 * Save federation settings to disk
 */
function saveFederationSettings(settings) {
  const dir = path.dirname(SETTINGS_FILE);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  writeJsonAtomicSync(SETTINGS_FILE, settings);
}

class RelayClientService {
  constructor() {
    this.socket = null;
    this.relayUrl = null;
    this.federationService = null;
    this.connectedPeers = new Map(); // serverId -> manifest
    this.messageHandlers = new Map(); // type -> handler function
    this.isConnected = false;
    this.isAuthenticated = false;
    this.sessionToken = null;
    this.sessionExpiresAt = null;
    this.reconnectAttempts = 0;
    this.maxReconnectAttempts = 10;
  }

  /**
   * Load persisted session token from disk
   */
  loadPersistedSession() {
    if (!fs.existsSync(SESSION_FILE)) {
      return null;
    }

    const data = JSON.parse(fs.readFileSync(SESSION_FILE, 'utf8'));

    // Check if session is still valid (with 1 hour buffer)
    if (data.expiresAt && data.expiresAt > Date.now() + 3600000) {
      console.log('🌐 Relay: Loaded persisted session token');
      return data;
    }

    // Expired, remove the file
    fs.unlinkSync(SESSION_FILE);
    console.log('🌐 Relay: Persisted session expired, will re-authenticate');
    return null;
  }

  /**
   * Save session token to disk for persistence across restarts
   */
  persistSession(sessionToken, expiresAt) {
    const data = { sessionToken, expiresAt, savedAt: Date.now() };
    writeJsonAtomicSync(SESSION_FILE, data, { mode: 0o600 }); // a bearer token: owner-only
    console.log('🌐 Relay: Session token persisted to disk');
  }

  /**
   * Clear persisted session
   */
  clearPersistedSession() {
    if (fs.existsSync(SESSION_FILE)) {
      fs.unlinkSync(SESSION_FILE);
    }
  }

  /**
   * Initialize with federation service
   */
  initialize(federationService) {
    this.federationService = federationService;
    this.relayUrl = getRelayUrl();

    this.connect();
  }

  /**
   * Connect to relay hub
   */
  connect() {
    if (this.socket?.connected) return;

    console.log(`🌐 Relay: Connecting to ${this.relayUrl}/relay...`);

    this.socket = io(relaySocketUrl(this.relayUrl), {
      transports: ['websocket'],
      reconnection: true,
      reconnectionDelay: 5000,
      reconnectionDelayMax: 30000,
      reconnectionAttempts: this.maxReconnectAttempts
    });

    this.setupEventHandlers();
  }

  /**
   * Setup socket event handlers
   */
  setupEventHandlers() {
    // Connection events
    // Async: a throw while authenticating (a corrupt session or settings file, say) is logged and
    // reported as an auth failure instead of escaping as an unhandled rejection.
    const reportAuthError = (err) => broadcast('federation:relay-auth-failed', { error: err?.message || String(err) });
    this.socket.on('connect', safeListener('Relay connect', async () => {
      console.log('🌐 Relay: Connected to relay hub');
      this.isConnected = true;
      this.reconnectAttempts = 0;

      broadcast('federation:relay-status', {
        connected: true,
        relayUrl: this.relayUrl
      });

      // Authenticate before registering
      const authResult = await this.authenticate();
      if (authResult.success) {
        this.register();
      } else {
        console.log(`🌐 Relay: Auth failed, not registering: ${authResult.error}`);
        broadcast('federation:relay-auth-failed', {
          error: authResult.error,
          balance: authResult.balance,
          threshold: authResult.threshold
        });
      }
    }, { onError: reportAuthError }));

    this.socket.on('disconnect', (reason) => {
      console.log(`🌐 Relay: Disconnected (${reason})`);
      this.isConnected = false;
      this.isAuthenticated = false;
      this.sessionToken = null;
      this.connectedPeers.clear();

      broadcast('federation:relay-status', {
        connected: false,
        reason
      });
    });

    this.socket.on('connect_error', (error) => {
      this.reconnectAttempts++;
      console.log(`🌐 Relay: Connection error (attempt ${this.reconnectAttempts}): ${error.message}`);

      broadcast('federation:relay-status', {
        connected: false,
        error: error.message,
        reconnectAttempts: this.reconnectAttempts
      });
    });

    // Peer events
    this.socket.on(RELAY_EVENTS.PEER_JOINED, (data) => {
      const { serverId, manifest } = data;
      this.connectedPeers.set(serverId, manifest);
      console.log(`🌐 Relay: Peer joined: ${serverId}`);

      // Ensure serverId is in the manifest (it lives at peer top-level, not inside manifest)
      const fullManifest = { ...manifest, serverId };

      // Record the peer as seen on the relay (the federation service copies it to Neo4j)
      this.federationService?.addPeer(fullManifest, relayOnlyEndpoint(serverId), { trustLevel: 'seen', reached: true });

      broadcast('federation:peer-update', {
        type: 'joined',
        peer: { serverId, ...manifest, viaRelay: true }
      });
    });

    this.socket.on(RELAY_EVENTS.PEER_LEFT, (data) => {
      const { serverId } = data;
      this.connectedPeers.delete(serverId);
      console.log(`🌐 Relay: Peer left: ${serverId}`);

      this.federationService?.updatePeerHealth(serverId, false);

      broadcast('federation:peer-update', {
        type: 'left',
        peer: { serverId }
      });
    });

    // Incoming relayed messages
    this.socket.on(RELAY_EVENTS.MESSAGE, (envelope, ackCallback) => {
      this.handleIncomingMessage(envelope, ackCallback);
    });

    // Memory updates from treasury
    this.socket.on(RELAY_EVENTS.MEMORIES_UPDATED, (data) => {
      console.log(`🌐 Relay: New memories available (${data.count} new, ${data.total} total)`);
      broadcast('federation:memories-available', {
        count: data.count,
        total: data.total,
        timestamp: data.timestamp
      });
    });

    // Audio updates from peers
    this.socket.on(RELAY_EVENTS.AUDIO_UPDATED, (data) => {
      console.log(`🌐 Relay: Audio tracks available (${data.count} new, ${data.total} total)`);
      broadcast('federation:audio-available', {
        count: data.count,
        total: data.total,
        timestamp: data.timestamp
      });
    });

    // Register audio message handlers (data messages: handleIncomingMessage checks the sender first)
    this.onMessage('audio_query', (from, payload) => {
      const audioSyncService = require('./audio-sync-service');
      return audioSyncService.exportTracks(payload.filters).then(data => ({
        type: 'audio_query_response',
        success: true,
        data
      }));
    });

    this.onMessage('audio_share', (from, payload) => {
      const audioSyncService = require('./audio-sync-service');
      if (!payload.exportData) {
        return { type: 'audio_share_response', success: false, error: 'No export data' };
      }
      return audioSyncService.importTracks(payload.exportData, {
        skipDuplicates: true,
        dryRun: payload.dryRun || false,
        expectedSource: from
      }).then(result => ({ type: 'audio_share_response', ...result }));
    });
  }

  /**
   * Authenticate with relay hub using wallet signature
   * First checks for a valid persisted session, then falls back to fresh auth
   */
  async authenticate() {
    if (!this.federationService?.identity) {
      return { success: false, error: 'No federation identity' };
    }

    // Check for valid persisted session first
    const cached = this.loadPersistedSession();
    if (cached) {
      this.isAuthenticated = true;
      this.sessionToken = cached.sessionToken;
      this.sessionExpiresAt = cached.expiresAt;
      console.log('🌐 Relay: Using persisted session token');
      return { success: true, cached: true };
    }

    // Get wallet for signing (use selected wallet or fall back to first)
    const groups = walletService.getWalletGroups();
    if (!groups?.length || !groups[0].addresses?.length) {
      console.log('🌐 Relay: No wallet configured for federation auth');
      return { success: false, error: 'No wallet configured. Add a wallet to enable federation.' };
    }

    // Check for selected auth wallet in settings
    const settings = loadFederationSettings();
    let authWallet = null;

    if (settings.authWalletPublicKey) {
      // Find the selected wallet
      for (const group of groups) {
        const found = group.addresses?.find(a => a.publicKey === settings.authWalletPublicKey);
        if (found) {
          authWallet = found;
          break;
        }
      }
    }

    // Fall back to first wallet if selected not found
    if (!authWallet) {
      authWallet = groups[0]?.addresses?.[0];
    }

    if (!authWallet) {
      return { success: false, error: 'No wallet address available for federation auth' };
    }

    const publicKey = authWallet.publicKey;

    // Create auth message
    const message = relayAuthMessage(this.federationService.identity.serverId);

    // Sign the message
    const signResult = walletService.signMessage(publicKey, message);
    if (!signResult.success) {
      return { success: false, error: `Failed to sign: ${signResult.error}` };
    }

    console.log(`🌐 Relay: Authenticating with wallet ${publicKey.slice(0, 8)}...`);

    return new Promise((resolve) => {
      this.socket.emit(RELAY_EVENTS.AUTH, {
        publicKey,
        signature: signResult.signature,
        message
      }, (response) => {
        if (response.success) {
          this.isAuthenticated = true;
          this.sessionToken = response.sessionToken;
          this.sessionExpiresAt = response.expiresAt;

          // Persist session for survival across restarts
          this.persistSession(response.sessionToken, response.expiresAt);

          console.log(`🌐 Relay: Authenticated successfully (session expires in 7 days)`);
          resolve({ success: true });
        } else {
          // Clear any stale persisted session on auth failure
          this.clearPersistedSession();
          console.log(`🌐 Relay: Authentication failed: ${response.error}`);
          resolve(response);
        }
      });
    });
  }

  /**
   * Register with relay hub
   */
  register() {
    if (!this.federationService?.identity) {
      console.log('🌐 Relay: Cannot register - no identity');
      return;
    }

    if (!this.isAuthenticated) {
      console.log('🌐 Relay: Cannot register - not authenticated');
      return;
    }

    const manifest = this.federationService.getManifest();

    this.socket.emit(RELAY_EVENTS.REGISTER, manifest, (response) => {
      if (response.success) {
        console.log(`🌐 Relay: Registered as ${manifest.serverId}`);
        console.log(`🌐 Relay: ${response.peers.length} peer(s) online`);

        // Update connected peers
        this.connectedPeers.clear();
        for (const peer of response.peers) {
          this.connectedPeers.set(peer.serverId, peer.manifest);

          // Ensure serverId is in the manifest (it lives at peer top-level, not inside manifest)
          const fullManifest = { ...peer.manifest, serverId: peer.serverId };

          // Record the peer as seen on the relay (matches relay:peer-joined behavior)
          this.federationService?.addPeer(fullManifest, relayOnlyEndpoint(peer.serverId), { trustLevel: 'seen', reached: true });
        }

        broadcast('federation:relay-registered', {
          serverId: manifest.serverId,
          peerCount: response.peers.length
        });
      } else {
        console.log(`🌐 Relay: Registration failed: ${response.error}`);

        // Handle auth required error (session expired or invalid)
        if (response.requiresAuth) {
          console.log('🌐 Relay: Session invalid, clearing cache and re-authenticating...');
          this.isAuthenticated = false;
          this.sessionToken = null;
          this.clearPersistedSession();  // Force fresh auth
          this.authenticate().then(authResult => {
            if (authResult.success) {
              return this.register();
            }
          }).catch(err => {
            console.error('🌐 Relay: Re-authentication failed:', err.message);
          });
        }
      }
    });
  }

  /**
   * True when the owner blocked the peer a relayed message comes from
   */
  isBlocked(serverId) {
    return this.federationService?.getPeer(serverId)?.trustLevel === 'blocked';
  }

  /**
   * Handle a message another peer sent through the relay hub. The sender is the one the hub names.
   * A blocked peer is refused. A message type that moves data passes the gate of the HTTP export and
   * import routes first (checkPeerTrust): a known peer at trust level verified or trusted whose payload
   * carries its proof for this message (`requesterProof`, `requesterNonce`, `requesterTimestamp`: its
   * signature over this server as audience, the method RELAY and the message type as path).
   */
  handleIncomingMessage(envelope, ackCallback) {
    const { from, type, payload, chunked } = envelope || {};
    const ack = typeof ackCallback === 'function' ? ackCallback : () => {};

    console.log(`🌐 Relay: Received ${type} from ${from}${chunked ? ' (chunked)' : ''}`);

    if (this.isBlocked(from)) {
      console.log(`❌ Relay: ${type} refused: peer ${from} is blocked`);
      return ack({ success: false, error: 'Peer is blocked' });
    }

    // A chunked transfer arrives reassembled by the hub, as one JSON string
    let parsedPayload = payload;
    if (chunked && typeof payload === 'string') {
      const parsed = payload.length <= FEDERATION_MAX_BODY_SIZE ? parseJson(payload) : null;
      if (!parsed) {
        console.log(`❌ Relay: ${type} from ${from} refused: chunked payload is too large or not JSON`);
        return ack({ success: false, error: 'Invalid chunked payload' });
      }
      parsedPayload = parsed.value;
    }

    if (DATA_MESSAGE_TYPES.has(type)) {
      const federation = this.federationService;
      const { error } = federation ? checkPeerTrust(DATA_TRUST_LEVELS, {
        requesterId: from,
        proof: parsedPayload?.requesterProof,
        nonce: parsedPayload?.requesterNonce,
        signature: parsedPayload?.requesterSignature,
        timestamp: parsedPayload?.requesterTimestamp,
        method: RELAY_METHOD,
        path: type
      }, () => federation) : { error: 'Federation is not ready' };
      if (error) {
        console.log(`❌ Relay: ${type} from ${from} refused: ${error}`);
        return ack({ type: `${type}_response`, success: false, error });
      }
    }

    const handler = this.messageHandlers.get(type);
    if (!handler) {
      console.log(`🌐 Relay: No handler for message type: ${type}`);
      return ack({ received: true, unhandled: true });
    }

    Promise.resolve().then(() => handler(from, parsedPayload ?? {})).then(ack).catch(err => {
      console.error(`🌐 Relay: Handler error for ${type}:`, err.message);
      ack({ success: false, error: err.message });
    });
  }

  /**
   * Hand a message for one peer to the hub, which delivers it as `relay:message` and returns that peer's
   * answer. Addressed with `to`, as this client sent peer requests before the sync path went; the
   * federation-bootstrap package documents `relay:message` only in the hub-to-server direction. Used only for sealed envelopes (FederationService.relaySealed): the hub routes them and
   * cannot read or alter them, since the receiving peer checks the signature and decrypts with its own
   * key. Resolves { ok: true, data } with the peer's answer, or { ok: false, status: 0, error }; never
   * rejects.
   */
  sendToPeer(serverId, type, payload, { timeout = 30000 } = {}) {
    if (!this.socket || !this.isConnected || !this.isAuthenticated) {
      return Promise.resolve({ ok: false, status: 0, error: 'Not connected to the relay' });
    }
    const envelope = { to: serverId, type, payload, messageId: crypto.randomUUID(), timestamp: Date.now() };
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve({ ok: false, status: 0, error: 'The relay did not answer in time' }), timeout);
      this.socket.emit(RELAY_EVENTS.MESSAGE, envelope, (answer) => {
        clearTimeout(timer);
        if (answer?.success) return resolve({ ok: true, status: 200, data: answer.ack });
        resolve({ ok: false, status: 0, error: typeof answer?.error === 'string' ? answer.error.slice(0, 200) : 'The relay refused the message' });
      });
    });
  }

  /**
   * Register message handler
   */
  onMessage(type, handler) {
    this.messageHandlers.set(type, handler);
  }

  /**
   * Get connected peers
   */
  getConnectedPeers() {
    return Array.from(this.connectedPeers.entries()).map(([serverId, manifest]) => ({
      serverId,
      ...manifest,
      viaRelay: true
    }));
  }

  /**
   * Check if a peer is connected via relay
   */
  isPeerConnected(serverId) {
    return this.connectedPeers.has(serverId);
  }

  /**
   * Get relay status including auth wallet info and available wallets
   */
  getStatus() {
    const { authWallet, availableWallets } = relayWallets();

    return {
      connected: this.isConnected,
      authenticated: this.isAuthenticated,
      sessionExpiresAt: this.sessionExpiresAt,
      relayUrl: this.relayUrl,
      connectedPeers: this.connectedPeers.size,
      peers: this.getConnectedPeers(),
      authWallet,
      availableWallets
    };
  }

  /**
   * Set the wallet to use for federation auth
   */
  setAuthWallet(publicKey) {
    const settings = loadFederationSettings();
    settings.authWalletPublicKey = publicKey;
    saveFederationSettings(settings);
    console.log(`🌐 Relay: Auth wallet set to ${publicKey.slice(0, 8)}...`);
    return { success: true };
  }

  /**
   * Publish signed memories to void-mud relay
   * Only treasury wallet can publish, but we try and let server validate
   * @param {Object} options - Export options passed to memory sync service
   */
  async publishSignedMemories(options = {}) {
    if (!this.isConnected || !this.isAuthenticated) {
      return { success: false, error: 'Not connected or authenticated to relay' };
    }

    console.log('🌐 Relay: Preparing signed memories for publishing...');

    // Get memory sync service and export signed memories
    const syncService = getMemorySyncService();
    const exportData = await syncService.exportMemories({
      ...options,
      limit: options.limit || 10000 // Default higher limit for initial publish
    });

    if (!exportData.memories?.length) {
      return { success: false, error: 'No memories to publish' };
    }

    console.log(`🌐 Relay: Publishing ${exportData.memories.length} signed memories...`);

    return new Promise((resolve) => {
      this.socket.emit(RELAY_EVENTS.PUBLISH_MEMORIES, {
        memories: exportData.memories,
        manifest: exportData.manifest
      }, (response) => {
        if (response.success) {
          console.log(`🌐 Relay: Published ${response.stored} memories (${response.skipped} duplicates)`);
          broadcast('federation:memories-published', {
            stored: response.stored,
            skipped: response.skipped,
            total: response.total
          });
        } else {
          console.log(`🌐 Relay: Publish failed: ${response.error}`);
        }
        resolve(response);
      });
    });
  }

  /**
   * Publish signed audio tracks to void-mud relay
   * @param {Object} options - Export options { limit, mood }
   */
  async publishSignedAudio(options = {}) {
    if (!this.isConnected || !this.isAuthenticated) {
      return { success: false, error: 'Not connected or authenticated to relay' };
    }

    console.log('🌐 Relay: Preparing signed audio tracks for publishing...');

    const audioSyncService = require('./audio-sync-service');
    const exportData = await audioSyncService.exportTracks({
      ...options,
      limit: options.limit || 10000
    });

    if (!exportData.tracks?.length) {
      return { success: false, error: 'No audio tracks to publish' };
    }

    console.log(`🌐 Relay: Publishing ${exportData.tracks.length} signed audio tracks...`);

    return new Promise((resolve) => {
      this.socket.emit(RELAY_EVENTS.PUBLISH_AUDIO, {
        tracks: exportData.tracks,
        manifest: exportData.manifest
      }, (response) => {
        if (response.success) {
          console.log(`🌐 Relay: Published ${response.stored} audio tracks (${response.skipped} duplicates)`);
          broadcast('federation:audio-published', {
            stored: response.stored,
            skipped: response.skipped,
            total: response.total
          });
        } else {
          console.log(`🌐 Relay: Audio publish failed: ${response.error}`);
        }
        resolve(response);
      });
    });
  }

  /**
   * Disconnect from relay
   */
  disconnect() {
    if (this.socket) {
      this.socket.disconnect();
      this.socket = null;
    }
    this.isConnected = false;
    this.connectedPeers.clear();
  }
}

// Singleton instance
let instance = null;

function getRelayClient() {
  if (!instance) {
    instance = new RelayClientService();
  }
  return instance;
}

module.exports = {
  RelayClientService,
  getRelayClient,
  relayWallets
};
