const { safeEqual } = require('../services/owner-key-service');
const { isLoopback, isLoopbackAddress, isLoopbackHost, isOwner } = require('./require-owner');
const { originIsLocal } = require('./access');

const DEFAULT_ALLOW_PATHS = new Set(['/manifest', '/identity', '/ping']);

// A local caller gets the admin role, so the peer address alone is not enough:
//  - isLoopback also refuses a client that a same-host proxy (Vite, nginx) forwarded from elsewhere;
//  - Host must name this machine (a DNS-rebinding page reaches 127.0.0.1 under its own name);
//  - an Origin header, when a browser sends one, must be a loopback origin (a page on another site can
//    POST to 127.0.0.1 without a CORS preflight).
const isLocalCaller = (req) => isLoopback(req) && isLoopbackHost(req) && originIsLocal(req.headers?.origin);

// Lazy load federation service to avoid circular dependencies
let federationServiceInstance = null;
function getFederationServiceLazy() {
  if (!federationServiceInstance) {
    const { getFederationService } = require('../services/federation-service');
    federationServiceInstance = getFederationService();
  }
  return federationServiceInstance;
}

function getAuthToken(req) {
  const header = req.headers.authorization || '';
  if (header.startsWith('Bearer ')) {
    return header.slice('Bearer '.length).trim();
  }
  const alt = req.headers['x-federation-token'];
  if (typeof alt === 'string' && alt.trim()) return alt.trim();
  return null;
}

function requireFederationAuth(options = {}) {
  const allowPaths = options.allowPaths || DEFAULT_ALLOW_PATHS;
  const requiredRole = options.role || null;

  const gate = (req, res, next) => {
    const mode = process.env.FEDERATION_AUTH_MODE || 'off';
    const allowLocal = process.env.FEDERATION_AUTH_ALLOW_LOCAL !== 'false';
    const isLocal = allowLocal && isLocalCaller(req);

    if (allowPaths.has(req.path)) {
      req.federationAuth = { mode, role: 'public', isLocal };
      return next();
    }

    // The owner (key or password session) administers federation from any device, in every auth mode.
    if (isOwner(req)) {
      req.federationAuth = { mode, role: 'admin', isLocal };
      return next();
    }

    if (mode === 'off') {
      req.federationAuth = { mode, role: 'bypass', isLocal };
      return next();
    }

    if (isLocal) {
      req.federationAuth = { mode, role: 'local', isLocal: true };
      return next();
    }

    const token = getAuthToken(req);
    if (!token) {
      return res.status(401).json({ success: false, error: 'Federation auth token required' });
    }

    const adminToken = process.env.FEDERATION_ADMIN_TOKEN;
    const peerToken = process.env.FEDERATION_AUTH_TOKEN || adminToken;

    let role = null;
    if (adminToken && safeEqual(token, adminToken)) {
      role = 'admin';
    } else if (peerToken && safeEqual(token, peerToken)) {
      role = 'peer';
    }

    if (!role) {
      return res.status(403).json({ success: false, error: 'Invalid federation auth token' });
    }

    if (requiredRole === 'admin' && role !== 'admin') {
      return res.status(403).json({ success: false, error: 'Admin role required' });
    }

    req.federationAuth = { mode, role, isLocal: false };
    return next();
  };
  // Read by the API explorer (services/api-catalog.js) to label the routes behind this gate
  gate.federationAllowPaths = allowPaths;
  return gate;
}

function requireFederationRole(role) {
  const gate = (req, res, next) => {
    const mode = process.env.FEDERATION_AUTH_MODE || 'off';
    const currentRole = req.federationAuth?.role;

    // Admin actions (everything that is not peer protocol: peers, trust, DHT and relay settings, sending,
    // publishing, pinning and importing) belong to this server's owner, so they need a local caller or
    // the owner even when federation auth is off (the admin token counts once a mode is set).
    if (role === 'admin') {
      const allowed = currentRole === 'admin' || currentRole === 'local' || req.federationAuth?.isLocal || isOwner(req);
      if (!allowed) return res.status(403).json({ success: false, error: 'Admin role required' });
      return next();
    }

    if (mode === 'off') return next();

    if (role === 'peer' && !['peer', 'admin', 'local'].includes(currentRole)) {
      return res.status(403).json({ success: false, error: 'Peer role required' });
    }

    return next();
  };
  gate.federationRole = role; // read by the API explorer, like federationAllowPaths above
  return gate;
}

/**
 * Verify a peer's identity signature.
 * Peers must sign {serverId, timestamp} with their Ed25519 private key.
 * We verify using the peer's known public key to prevent identity spoofing.
 *
 * @param {string} serverId - The claimed peer server ID
 * @param {string} signature - Base58-encoded Ed25519 signature
 * @param {string} timestamp - ISO timestamp or unix ms from the request
 * @param {string} publicKey - The peer's known public key (base58)
 * @param {number} maxAgeMs - Maximum age of the signature (default: 5 minutes)
 * @returns {boolean}
 */
function verifyPeerIdentity(serverId, signature, timestamp, publicKey, maxAgeMs = 300000) {
  if (!serverId || !signature || !publicKey) return false;

  const federation = getFederationServiceLazy();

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

/**
 * Middleware to require a minimum peer trust level for memory operations.
 * Trust levels in order: unknown < seen < verified < trusted; a blocked peer is always refused.
 *
 * The requesterId is self-reported, so in every auth mode the peer must prove it with a signed
 * identity: x-federation-signature and x-federation-timestamp headers (or body fields), which peers
 * send since 0.17.0. Only FEDERATION_ALLOW_UNSIGNED_PEERS=true, with FEDERATION_AUTH_MODE off, lets
 * a request without a signature through (for older peers; the requesterId is then unproven).
 *
 * @param {string|string[]} requiredLevels - Required trust level(s), e.g., 'verified' or ['verified', 'trusted']
 * @param {Object} options - Configuration options
 * @param {boolean} options.allowAdmin - Allow admin role to bypass trust check (default: true)
 * @param {boolean} options.allowLocal - Allow local requests to bypass trust check (default: true)
 */
function requirePeerTrustLevel(requiredLevels, options = {}) {
  const allowAdmin = options.allowAdmin !== false;
  const allowLocal = options.allowLocal !== false;
  const levels = Array.isArray(requiredLevels) ? requiredLevels : [requiredLevels];

  return (req, res, next) => {
    // Allow admin to bypass if configured
    if (allowAdmin && req.federationAuth?.role === 'admin') {
      return next();
    }

    // Allow local requests to bypass if configured
    if (allowLocal && req.federationAuth?.isLocal) {
      return next();
    }

    // Get requester ID from body or header
    const requesterId = req.body?.requesterId || req.headers['x-federation-server-id'];

    if (!trustGatingEnabled()) {
      // The owner opened these routes to everyone, so nothing is proven here; a request made in a
      // blocked peer's name is still refused
      if (requesterId && isBlocked(getFederationServiceLazy().getPeer(requesterId))) {
        return res.status(403).json({ success: false, error: `Peer ${requesterId} is blocked` });
      }
      return next();
    }

    if (!requesterId) {
      return res.status(400).json({
        success: false,
        error: 'requesterId required for trust-gated operations'
      });
    }

    // Look up the peer
    const federation = getFederationServiceLazy();
    const peer = federation.getPeer(requesterId);

    if (!peer) {
      return res.status(403).json({
        success: false,
        error: `Unknown peer: ${requesterId}. Add as peer first.`
      });
    }

    // Cryptographic proof that the request comes from the peer it names
    const signature = req.headers['x-federation-signature'] || req.body?.requesterSignature;
    const unsignedAllowed = (process.env.FEDERATION_AUTH_MODE || 'off') === 'off'
      && process.env.FEDERATION_ALLOW_UNSIGNED_PEERS === 'true';
    if (signature || !unsignedAllowed) {
      if (!peer.publicKey) {
        return res.status(403).json({
          success: false,
          error: 'Peer has no public key on record — cannot verify identity'
        });
      }

      const timestamp = req.headers['x-federation-timestamp'] || req.body?.requesterTimestamp;

      if (!signature) {
        return res.status(401).json({
          success: false,
          error: 'Peer identity signature required (x-federation-signature header)'
        });
      }

      if (!verifyPeerIdentity(requesterId, signature, timestamp, peer.publicKey)) {
        return res.status(403).json({
          success: false,
          error: 'Invalid peer identity signature — requesterId does not match signing key'
        });
      }
    }

    const peerTrustLevel = peer.trustLevel || 'unknown';

    if (isBlocked(peer) || !levels.includes(peerTrustLevel)) {
      return res.status(403).json({
        success: false,
        error: `Insufficient trust level. Required: ${levels.join(' or ')}. Current: ${peerTrustLevel}`
      });
    }

    // Attach verified peer info to request for downstream use
    req.federationPeer = peer;
    return next();
  };
}

module.exports = {
  requireFederationAuth,
  requireFederationRole,
  requirePeerTrustLevel,
  peerHasTrust,
  isLoopbackAddress
};
