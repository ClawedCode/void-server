const { safeEqual } = require('../services/owner-key-service');
const { isOwner } = require('./require-owner');
const { isLocalClient, isLoopbackAddress } = require('./locality');
const { checkPeerTrust, peerHasTrust } = require('../services/federation/peer-trust');

const DEFAULT_ALLOW_PATHS = new Set(['/manifest', '/identity', '/ping']);

// Lazy load federation service to avoid circular dependencies
let federationServiceInstance = null;
function getFederationServiceLazy() {
  if (!federationServiceInstance) {
    const { getFederationService } = require('../services/federation/federation-service');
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
    // A local caller gets the admin role, so the peer address alone is not enough: isLocalClient also checks
    // forwarded clients, Host (DNS rebinding) and Origin (cross-site posts); see locality.js.
    const isLocal = allowLocal && isLocalClient(req);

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

// True for a caller who administers this server (after requireFederationAuth ran): the owner, a local
// caller, or the admin token once an auth mode is set. Also decides what the status routes show.
function isFederationAdmin(req) {
  const role = req.federationAuth?.role;
  return role === 'admin' || role === 'local' || Boolean(req.federationAuth?.isLocal) || isOwner(req);
}

function requireFederationRole(role) {
  const gate = (req, res, next) => {
    const mode = process.env.FEDERATION_AUTH_MODE || 'off';
    const currentRole = req.federationAuth?.role;

    // Admin actions (everything that is not peer protocol: peers, trust, DHT and relay settings, sending,
    // publishing, pinning and importing) belong to this server's owner, so they need a local caller or
    // the owner even when federation auth is off (the admin token counts once a mode is set).
    if (role === 'admin') {
      if (!isFederationAdmin(req)) return res.status(403).json({ success: false, error: 'Admin role required' });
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
 * Middleware to require a minimum peer trust level for memory operations.
 * Trust levels in order: unknown < seen < verified < trusted; a blocked peer is always refused.
 *
 * The requesterId is self-reported, so in every auth mode the peer must prove it: it signs the request
 * (this server as audience, the method and path, a timestamp and a nonce; see signRequest in
 * peer-trust.js) and sends x-federation-proof, x-federation-nonce and x-federation-timestamp (or the
 * requesterProof, requesterNonce and requesterTimestamp body fields). The x-federation-signature of
 * releases up to 0.17.5 names neither recipient nor request and is accepted only with
 * FEDERATION_ALLOW_LEGACY_PEERS=true. Only FEDERATION_ALLOW_UNSIGNED_PEERS=true, with
 * FEDERATION_AUTH_MODE off, lets a request without any signature through (the requesterId is then unproven).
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

    // The peer names itself and signs this request, in headers or in the body
    const { status, error, peer } = checkPeerTrust(levels, {
      requesterId: req.body?.requesterId || req.headers['x-federation-server-id'],
      proof: req.headers['x-federation-proof'] || req.body?.requesterProof,
      nonce: req.headers['x-federation-nonce'] || req.body?.requesterNonce,
      signature: req.headers['x-federation-signature'] || req.body?.requesterSignature,
      timestamp: req.headers['x-federation-timestamp'] || req.body?.requesterTimestamp,
      method: req.method,
      path: req.originalUrl.split('?')[0]
    }, getFederationServiceLazy);
    if (error) {
      return res.status(status).json({ success: false, error });
    }

    // Attach verified peer info to request for downstream use
    if (peer) req.federationPeer = peer;
    return next();
  };
}

module.exports = {
  requireFederationAuth,
  requireFederationRole,
  isFederationAdmin,
  requirePeerTrustLevel,
  peerHasTrust,
  isLoopbackAddress
};
