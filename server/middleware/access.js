/**
 * Access guards for sensitive endpoints.
 */

const { isLoopbackAddress } = require('./federation-auth');

const requestIp = (req) => req.ip || req.connection?.remoteAddress;

const isLoopbackSocket = (socket) => isLoopbackAddress(socket?.remoteAddress);

// Loopback, or a matching ADMIN_TOKEN bearer header.
function requireLocalOrAdmin(req, res, next) {
  if (isLoopbackAddress(requestIp(req))) return next();

  const adminToken = process.env.ADMIN_TOKEN;
  if (adminToken && (req.headers.authorization || '') === `Bearer ${adminToken}`) return next();

  return res.status(403).json({ success: false, error: 'Forbidden: local access or admin token required' });
}

// Loopback only: for actions that install software or download large files. No token bypass.
function requireLoopback(req, res, next) {
  if (isLoopbackAddress(requestIp(req))) return next();
  return res.status(403).json({ success: false, error: 'Forbidden: this action is only available from this machine' });
}

module.exports = { requireLocalOrAdmin, requireLoopback, isLoopbackSocket };
