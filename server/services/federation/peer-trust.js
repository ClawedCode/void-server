// The trust gate for memory and audio operations asked for in a peer's name. One implementation for
// the HTTP routes (middleware/federation-auth.js), the encrypted /message route and messages that
// arrive through the relay (relay-client-service.js). Requires nothing from the federation service
// itself: callers hand it in.
const crypto = require('crypto');

// A peer proves a request is its own by signing what the request is: who sends it, which server it is
// for, the method and path, when it was made and a nonce. The signature is therefore of no use at
// another server, on another route, later, or (see useProofOnce) a second time.
const PROOF_PURPOSE = 'void-federation-request';
const PROOF_MAX_AGE_MS = 5 * 60 * 1000;
// The `method` of a message that arrives through the relay; its `path` is the message type
const RELAY_METHOD = 'RELAY';
const MAX_NONCE_LENGTH = 128;
// Proofs remembered per peer while they are fresh. A peer that sends more is refused until some expire.
const MAX_PROOFS_PER_PEER = 2000;

const requestProof = ({ serverId, audience, method, path, timestamp, nonce }) =>
  ({ purpose: PROOF_PURPOSE, serverId, audience, method, path, timestamp, nonce });

/**
 * This server's proof for one request to `audience` (the recipient's server ID): { proof, nonce,
 * timestamp }, sent as the x-federation-proof, -nonce and -timestamp headers, or as requesterProof,
 * requesterNonce and requesterTimestamp in a body or relayed payload.
 * @param {object} federation - The federation service (its identity and sign())
 * @param {{audience: string, method: string, path: string}} request - `path` without a query string
 */
function signRequest(federation, { audience, method, path }) {
  const timestamp = Date.now();
  const nonce = crypto.randomBytes(16).toString('hex');
  const proof = federation.sign(requestProof({ serverId: federation.identity.serverId, audience, method, path, timestamp, nonce }));
  return { proof, nonce, timestamp };
}

/**
 * Releases before the request-bound proof (0.17.5 and older) sign only {serverId, timestamp}, which
 * any server that receives it can present elsewhere, and export without the item hashes that tie an
 * export's items to its manifest. FEDERATION_ALLOW_LEGACY_PEERS=true keeps working with them: their
 * signature and exports are accepted, and outbound requests carry the old signature as well.
 */
const legacyPeersAllowed = () => process.env.FEDERATION_ALLOW_LEGACY_PEERS === 'true';

// Unix milliseconds from a header (digits) or a body field (a number), or null
function proofTimestamp(value) {
  if (typeof value === 'string' && /^\d{1,16}$/.test(value)) return Number(value);
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

const isFresh = (timestamp) => timestamp !== null && Math.abs(Date.now() - timestamp) <= PROOF_MAX_AGE_MS;

// serverId -> Map(nonce -> when it stops being fresh). Kept in memory: after a restart a proof
// could be used once more, for the rest of its five minutes and only here (it names this server).
const usedProofs = new Map();

/**
 * Record that a signed request or message of `serverId` was received. Returns { status, error } when
 * it was received before (a replay), or null: each is accepted once.
 * @param {string} serverId
 * @param {string} nonce - A value the signature covers that differs for every request. Never the
 *   signature itself: an Ed25519 signature can be rewritten into a second valid one.
 * @param {number} timestamp - The signed time, already checked to be fresh
 */
function useProofOnce(serverId, nonce, timestamp) {
  const now = Date.now();
  const used = usedProofs.get(serverId) || new Map();
  for (const [key, expires] of used) {
    if (expires <= now) used.delete(key);
  }
  if (used.has(nonce)) return { status: 403, error: 'This signed request was already received: each is accepted once' };
  if (used.size >= MAX_PROOFS_PER_PEER) return { status: 429, error: 'Too many signed requests from this peer: try again in a few minutes' };

  used.set(nonce, timestamp + PROOF_MAX_AGE_MS);
  usedProofs.set(serverId, used);
  return null;
}

const STALE = { status: 403, error: 'Peer identity proof is more than 5 minutes old or ahead: check the clocks of both servers' };

/**
 * Why `claim` does not prove the request comes from `peer`, as { status, error }, or null when it does.
 * The proof must be the peer's signature over this request: this server as audience, this method and path.
 */
function identityFailure(federation, peer, { proof, nonce, signature, timestamp, method, path }) {
  const signedAt = proofTimestamp(timestamp);

  if (proof) {
    if (!isFresh(signedAt)) return STALE;
    const nonceOk = typeof nonce === 'string' && nonce.length > 0 && nonce.length <= MAX_NONCE_LENGTH;
    const expected = requestProof({ serverId: peer.serverId, audience: federation.identity.serverId, method, path, timestamp: signedAt, nonce });
    if (!nonceOk || !federation.verify(expected, proof, peer.publicKey)) {
      return { status: 403, error: 'Invalid peer identity proof: it must be signed with the key on record for the peer, for this server, method and path' };
    }
    return null;
  }

  if (!signature) {
    return { status: 401, error: 'Peer identity proof required (x-federation-proof header)' };
  }
  if (!legacyPeersAllowed()) {
    return {
      status: 401,
      error: 'Peer identity proof required (x-federation-proof header). The peer sent the signature of an older release, which names neither this server nor the request: update the peer, or set FEDERATION_ALLOW_LEGACY_PEERS=true on this server'
    };
  }
  if (!isFresh(signedAt)) return STALE;
  if (!federation.verify({ serverId: peer.serverId, timestamp: signedAt }, signature, peer.publicKey)) {
    return { status: 403, error: 'Invalid peer identity signature — requesterId does not match signing key' };
  }
  return null;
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
 * message): the peer must be known, prove its identity with a signature over this very request
 * (signRequest) and hold one of `levels`. A proof is accepted once. A blocked peer is refused even
 * with trust gating off.
 * Returns { peer } when it may proceed (no peer with trust gating off), otherwise { status, error }.
 * @param {string[]} levels
 * @param {object} claim
 * @param {string} [claim.requesterId] - The server ID the request names
 * @param {string} [claim.proof] - Signature over the request (signRequest)
 * @param {string} [claim.nonce]
 * @param {string|number} [claim.timestamp] - Unix milliseconds
 * @param {string} [claim.signature] - The {serverId, timestamp} signature of older releases
 * @param {string} claim.method - The HTTP method, or RELAY_METHOD
 * @param {string} claim.path - The request path without its query string, or the relayed message type
 * @param {() => object} getFederation - Returns the federation service holding the peers; called only when a peer has to be looked up
 */
function checkPeerTrust(levels, claim, getFederation) {
  const { requesterId } = claim;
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
  const signed = claim.proof || claim.signature;
  if (signed || !unsignedAllowed) {
    if (!peer.publicKey) {
      return { status: 403, error: 'Peer has no public key on record — cannot verify identity' };
    }
    const failure = identityFailure(getFederation(), peer, claim);
    if (failure) return failure;
  }

  const peerTrustLevel = peer.trustLevel || 'unknown';
  if (isBlocked(peer) || !levels.includes(peerTrustLevel)) {
    return { status: 403, error: `Insufficient trust level. Required: ${levels.join(' or ')}. Current: ${peerTrustLevel}` };
  }

  if (signed) {
    // The older signature has no nonce: its timestamp is all that tells two requests apart
    const signedAt = proofTimestamp(claim.timestamp);
    const replayed = useProofOnce(requesterId, claim.proof ? `nonce:${claim.nonce}` : `time:${signedAt}`, signedAt);
    if (replayed) return replayed;
  }

  return { peer };
}

module.exports = {
  checkPeerTrust,
  peerHasTrust,
  signRequest,
  legacyPeersAllowed,
  proofTimestamp,
  isFresh,
  useProofOnce,
  RELAY_METHOD,
  DATA_MESSAGE_TYPES,
  DATA_TRUST_LEVELS
};
