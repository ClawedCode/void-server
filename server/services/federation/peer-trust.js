// The trust gate for memory and audio operations asked for in a peer's name. One implementation for
// the HTTP routes (middleware/federation-auth.js), the encrypted /message route and messages that
// arrive through the relay (relay-client-service.js). Requires nothing from the federation service
// itself: callers hand it in.

/**
 * Verify a peer's identity signature.
 * Peers must sign {serverId, timestamp} with their Ed25519 private key.
 * We verify using the peer's known public key to prevent identity spoofing.
 *
 * @param {object} federation - The federation service (its verify())
 * @param {string} serverId - The claimed peer server ID
 * @param {string} signature - Base58-encoded Ed25519 signature
 * @param {string} timestamp - ISO timestamp or unix ms from the request
 * @param {string} publicKey - The peer's known public key (base58)
 * @param {number} maxAgeMs - Maximum age of the signature (default: 5 minutes)
 * @returns {boolean}
 */
function verifyPeerIdentity(federation, serverId, signature, timestamp, publicKey, maxAgeMs = 300000) {
  if (!serverId || !signature || !publicKey) return false;

  // Verify the signature matches the message {serverId, timestamp}
  const ts = typeof timestamp === 'string' ? parseInt(timestamp, 10) || Date.now() : (timestamp || Date.now());
  const age = Math.abs(Date.now() - ts);
  if (age > maxAgeMs) return false;

  const message = { serverId, timestamp: ts };
  return federation.verify(message, signature, publicKey);
}

const trustGatingEnabled = () => process.env.FEDERATION_TRUST_GATING !== 'false';

const isBlocked = (peer) => peer?.trustLevel === 'blocked';

// True when the peer's trust level is one of `levels`, or trust gating is switched off. A blocked
// peer never has trust, whatever the levels and with gating off too.
const peerHasTrust = (peer, levels) =>
  !isBlocked(peer) && (!trustGatingEnabled() || levels.includes(peer?.trustLevel || 'unknown'));

// Message types that read or write memories and audio, on the encrypted /message route and over the
// relay: the sender needs the trust level the REST routes require (/memories/export, /memories/import),
// not just a place in the peer list.
const DATA_MESSAGE_TYPES = new Set(['memory_query', 'memory_share', 'audio_query', 'audio_share']);
const DATA_TRUST_LEVELS = ['verified', 'trusted'];

/**
 * The trust gate for something asked in a peer's name, however it arrived (an HTTP request, a relayed
 * message): the peer must be known, prove its identity with a signature over {serverId, timestamp}
 * and hold one of `levels`. A blocked peer is refused even with trust gating off.
 * Returns { peer } when it may proceed (no peer with trust gating off), otherwise { status, error }.
 * @param {string[]} levels
 * @param {{requesterId?: string, signature?: string, timestamp?: string|number}} claim
 * @param {() => object} getFederation - Returns the federation service holding the peers; called only when a peer has to be looked up
 */
function checkPeerTrust(levels, { requesterId, signature, timestamp }, getFederation) {
  const getPeer = (serverId) => getFederation().getPeer(serverId);

  if (!trustGatingEnabled()) {
    // The owner opened these operations to everyone, so nothing is proven here; a request made in a
    // blocked peer's name is still refused
    if (requesterId && isBlocked(getPeer(requesterId))) {
      return { status: 403, error: `Peer ${requesterId} is blocked` };
    }
    return {};
  }

  if (!requesterId) {
    return { status: 400, error: 'requesterId required for trust-gated operations' };
  }

  const peer = getPeer(requesterId);
  if (!peer) {
    return { status: 403, error: `Unknown peer: ${requesterId}. Add as peer first.` };
  }

  // Cryptographic proof that the request comes from the peer it names
  const unsignedAllowed = (process.env.FEDERATION_AUTH_MODE || 'off') === 'off'
    && process.env.FEDERATION_ALLOW_UNSIGNED_PEERS === 'true';
  if (signature || !unsignedAllowed) {
    if (!peer.publicKey) {
      return { status: 403, error: 'Peer has no public key on record — cannot verify identity' };
    }
    if (!signature) {
      return { status: 401, error: 'Peer identity signature required (x-federation-signature header)' };
    }
    if (!verifyPeerIdentity(getFederation(), requesterId, signature, timestamp, peer.publicKey)) {
      return { status: 403, error: 'Invalid peer identity signature — requesterId does not match signing key' };
    }
  }

  const peerTrustLevel = peer.trustLevel || 'unknown';
  if (isBlocked(peer) || !levels.includes(peerTrustLevel)) {
    return { status: 403, error: `Insufficient trust level. Required: ${levels.join(' or ')}. Current: ${peerTrustLevel}` };
  }

  return { peer };
}

module.exports = {
  checkPeerTrust,
  peerHasTrust,
  DATA_MESSAGE_TYPES,
  DATA_TRUST_LEVELS
};
