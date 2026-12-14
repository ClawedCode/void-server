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
 * refuseSender() and refuseMessage().
 *
 * The connection, sign-in, registration and message handling are @clawedcode/federation-bootstrap's
 * relay client (packages/federation-bootstrap/src/relay-client.js); this subclass supplies the
 * wallet, the session file, the peer store, the trust gate and the UI notices.
 */

const crypto = require('crypto');
const { RELAY_EVENTS, relayOnlyEndpoint } = require('@clawedcode/federation-bootstrap');
const { RelayClient, SESSION_MARGIN_MS } = require('@clawedcode/federation-bootstrap/relay-client');
const fs = require('fs');
const path = require('path');
const { dataPath } = require('../../utils/data-dir');
const { broadcast } = require('../../utils/broadcast');
const walletService = require('../wallet/wallet-service');
const { getMemorySyncService } = require('./memory-sync-service');
const { writeJsonAtomicSync } = require('../../lib/atomic-json');
const { validateFederationEndpoint } = require('../../utils/endpoint-validation');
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

class RelayClientService extends RelayClient {
  constructor() {
    // No limit on the hub's answers to sign-in and registration (the earlier client waited as long
    // as it took); the relay hub is this server's own setting, so it may be private (see connect())
    super({ ackTimeoutMs: 0, maxPayloadBytes: FEDERATION_MAX_BODY_SIZE });
    this.relayUrl = null;
    this.federationService = null;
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
    if (data.expiresAt && data.expiresAt > Date.now() + SESSION_MARGIN_MS) {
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

  // --- The package client's hooks: this server's identity, wallet, session file, peer store and UI ---

  getIdentity() { return this.federationService?.identity; }
  getManifest() { return this.federationService.getManifest(); }
  checkRelayUrl(url) { return validateFederationEndpoint(url, { allowPrivate: true }); }
  loadSession() { return this.loadPersistedSession(); }
  saveSession({ sessionToken, expiresAt }) { this.persistSession(sessionToken, expiresAt); }
  clearSession() { this.clearPersistedSession(); }

  log(message) { console.log(`🌐 Relay: ${message}`); }
  logRefusal(message) { console.log(`❌ Relay: ${message}`); }
  logError(message, ...rest) { console.error(`🌐 Relay: ${message}`, ...rest); }

  /**
   * The wallet signature the hub signs in with: the wallet chosen in the federation settings, else
   * the first one on this server.
   */
  signAuth(message) {
    const groups = walletService.getWalletGroups();
    if (!groups?.length || !groups[0].addresses?.length) {
      console.log('🌐 Relay: No wallet configured for federation auth');
      return { success: false, error: 'No wallet configured. Add a wallet to enable federation.' };
    }

    const settings = loadFederationSettings();
    const selected = settings.authWalletPublicKey &&
      groups.map(group => group.addresses?.find(a => a.publicKey === settings.authWalletPublicKey)).find(Boolean);
    const authWallet = selected || groups[0]?.addresses?.[0];
    if (!authWallet) {
      return { success: false, error: 'No wallet address available for federation auth' };
    }

    const signResult = walletService.signMessage(authWallet.publicKey, message);
    if (!signResult.success) {
      return { success: false, error: `Failed to sign: ${signResult.error}` };
    }
    return { publicKey: authWallet.publicKey, signature: signResult.signature };
  }

  onConnected() {
    broadcast('federation:relay-status', { connected: true, relayUrl: this.relayUrl });
  }

  onDisconnected(reason) {
    broadcast('federation:relay-status', { connected: false, reason });
  }

  onConnectError(error) {
    broadcast('federation:relay-status', { connected: false, error: error.message, reconnectAttempts: this.reconnectAttempts });
  }

  onAuthFailed(result) {
    broadcast('federation:relay-auth-failed', { error: result.error, balance: result.balance, threshold: result.threshold });
  }

  // A throw while connecting (a corrupt session or settings file, say) is logged and reported as an
  // auth failure instead of escaping as an unhandled rejection
  onConnectFailed(err) {
    const error = err?.message || String(err);
    console.log(`❌ Relay connect failed: ${error}`);
    broadcast('federation:relay-auth-failed', { error });
  }

  onRegistered(manifest, peers) {
    broadcast('federation:relay-registered', { serverId: manifest.serverId, peerCount: peers.length });
  }

  // Recorded as seen on the relay (the federation service copies it to Neo4j); the serverId lives at
  // the peer's top level, not inside its manifest
  onPeerJoined(serverId, manifest, { listed }) {
    this.federationService?.addPeer({ ...manifest, serverId }, relayOnlyEndpoint(serverId), { trustLevel: 'seen', reached: true });
    if (!listed) broadcast('federation:peer-update', { type: 'joined', peer: { serverId, ...manifest, viaRelay: true } });
  }

  onPeerLeft(serverId) {
    this.federationService?.updatePeerHealth(serverId, false);
    broadcast('federation:peer-update', { type: 'left', peer: { serverId } });
  }

  onMemoriesUpdated(data) {
    console.log(`🌐 Relay: New memories available (${data.count} new, ${data.total} total)`);
    broadcast('federation:memories-available', { count: data.count, total: data.total, timestamp: data.timestamp });
  }

  onAudioUpdated(data) {
    console.log(`🌐 Relay: Audio tracks available (${data.count} new, ${data.total} total)`);
    broadcast('federation:audio-available', { count: data.count, total: data.total, timestamp: data.timestamp });
  }

  /**
   * The package client's event handlers, and the answers to relayed audio requests (data messages:
   * refuseMessage checks the sender first)
   */
  setupEventHandlers() {
    super.setupEventHandlers();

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
   * True when the owner blocked the peer a relayed message comes from
   */
  isBlocked(serverId) {
    return this.federationService?.getPeer(serverId)?.trustLevel === 'blocked';
  }

  /**
   * A message another peer sent through the relay hub (handleIncomingMessage, in the package) names
   * its sender as the hub says. A blocked peer is refused.
   */
  refuseSender(from, type) {
    if (!this.isBlocked(from)) return null;
    console.log(`❌ Relay: ${type} refused: peer ${from} is blocked`);
    return { success: false, error: 'Peer is blocked' };
  }

  /**
   * Hand a message for one peer to the hub, which delivers it as `relay:message` and returns that peer's
   * answer. Addressed with `to`, as this client sent peer requests before the sync path went; the
   * federation-bootstrap package documents `relay:message` only in the hub-to-server direction (#381).
   * Used only for sealed envelopes (FederationService.relaySealed): the hub routes them and cannot read
   * or alter them, since the receiving peer checks the signature and decrypts with its own key.
   * Resolves { ok: true, data } with the peer's answer, or { ok: false, status: 0, error }; never rejects.
   */
  sendToPeer(serverId, type, payload, { timeout = 30000 } = {}) {
    if (!this.socket || !this.isConnected || !this.isAuthenticated) {
      return Promise.resolve({ ok: false, status: 0, error: 'Not connected to the relay' });
    }
    const envelope = { to: serverId, type, payload, messageId: crypto.randomUUID(), timestamp: Date.now() };
    let timer;
    const late = new Promise((resolve) => {
      timer = setTimeout(() => resolve({ success: false, error: 'The relay did not answer in time' }), timeout);
    });
    return Promise.race([this.askHub(RELAY_EVENTS.MESSAGE, envelope), late])
      .finally(() => clearTimeout(timer))
      .then((answer) => (answer?.success
        ? { ok: true, status: 200, data: answer.ack }
        : { ok: false, status: 0, error: typeof answer?.error === 'string' ? answer.error.slice(0, 200) : 'The relay refused the message' }));
  }

  /**
   * A message type that moves data passes the gate of the HTTP export and import routes first
   * (checkPeerTrust): a known peer at trust level verified or trusted whose payload carries its proof
   * for this message (`requesterProof`, `requesterNonce`, `requesterTimestamp`: its signature over
   * this server as audience, the method RELAY and the message type as path).
   */
  refuseMessage(from, type, payload) {
    if (!DATA_MESSAGE_TYPES.has(type)) return null;
    const federation = this.federationService;
    const { error } = federation ? checkPeerTrust(DATA_TRUST_LEVELS, {
      requesterId: from,
      proof: payload?.requesterProof,
      nonce: payload?.requesterNonce,
      signature: payload?.requesterSignature,
      timestamp: payload?.requesterTimestamp,
      method: RELAY_METHOD,
      path: type
    }, () => federation) : { error: 'Federation is not ready' };
    if (!error) return null;
    console.log(`❌ Relay: ${type} from ${from} refused: ${error}`);
    return { type: `${type}_response`, success: false, error };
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
