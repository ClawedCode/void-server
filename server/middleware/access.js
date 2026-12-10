/**
 * Access guards for sensitive endpoints.
 */

const { isLoopbackAddress } = require('./federation-auth');

// A request is local only if the peer is loopback AND every X-Forwarded-For hop is loopback.
// The Vite dev proxy runs on loopback and forwards LAN clients, so the peer address alone is not enough.
// `trust proxy` is deliberately not set.
function isLocalRequest({ address, forwardedFor }) {
  if (!isLoopbackAddress(address)) return false;
  if (forwardedFor === undefined || forwardedFor === null || forwardedFor === '') return true;
  const raw = Array.isArray(forwardedFor) ? forwardedFor.join(',') : String(forwardedFor);
  return raw.split(',').map((h) => h.trim()).every(isLoopbackAddress);
}

const fromRequest = (req) => ({
  address: req.socket?.remoteAddress || req.connection?.remoteAddress || req.ip,
  forwardedFor: req.headers?.['x-forwarded-for'],
});

const isLocalHttp = (req) => isLocalRequest(fromRequest(req));

const isLoopbackSocket = (socket) => isLocalRequest({
  address: socket?.handshake?.address ?? socket?.remoteAddress,
  forwardedFor: socket?.handshake?.headers?.['x-forwarded-for'],
});

// Local, or a matching ADMIN_TOKEN bearer header.
function requireLocalOrAdmin(req, res, next) {
  if (isLocalHttp(req)) return next();

  const adminToken = process.env.ADMIN_TOKEN;
  if (adminToken && (req.headers.authorization || '') === `Bearer ${adminToken}`) return next();

  return res.status(403).json({ success: false, error: 'Forbidden: local access or admin token required' });
}

// Local only: for actions that install software or download large files. No token bypass.
function requireLoopback(req, res, next) {
  if (isLocalHttp(req)) return next();
  return res.status(403).json({ success: false, error: 'Forbidden: this action is only available from this machine' });
}

module.exports = { requireLocalOrAdmin, requireLoopback, isLoopbackSocket, isLocalRequest, isLocalHttp };
