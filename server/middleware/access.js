/**
 * Access guards for sensitive endpoints. The locality predicates themselves live in ./locality.
 */

const { isLocalHttp, isLoopbackSocket, isPrivateAddress, hostHeaderName } = require('./locality');
const { hasAdminToken } = require('./require-owner');
const versionService = require('../services/version-service');

const forbiddenLocalOrAdmin = (res) =>
  res.status(403).json({ success: false, error: 'Forbidden: local access or admin token required' });

// Local (the strict check, see locality.js), or a matching ADMIN_TOKEN bearer header. Guards /api/ai preset
// and assignment edits (R33): inside Docker the browser arrives from the bridge gateway, so a private-range
// peer also counts as local there. Host and Origin checks still apply.
function requireLocalOrAdmin(req, res, next) {
  if (isLocalHttp(req, { allowPrivatePeer: versionService.isDocker() }) || hasAdminToken(req)) return next();
  return forbiddenLocalOrAdmin(res);
}

// Local only: for actions that install software or download large files. No token bypass, no Docker relaxation.
function requireLoopback(req, res, next) {
  if (isLocalHttp(req)) return next();
  return res.status(403).json({ success: false, error: 'Forbidden: this action is only available from this machine' });
}

module.exports = {
  requireLocalOrAdmin, requireLoopback,
  // Locality helpers live in ./locality; re-exported from their earlier home
  isLoopbackSocket, isPrivateAddress, hostHeaderName,
};
