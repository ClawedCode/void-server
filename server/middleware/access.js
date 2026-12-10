/**
 * Access guards for sensitive endpoints.
 */

const { isLoopbackAddress } = require('./federation-auth');
const versionService = require('../services/version-service');

const LOOPBACK_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
// Host header characters: names, IPv4, bracketed IPv6 and a port. Anything else (userinfo, paths) is refused.
const HOST_HEADER_RE = /^[A-Za-z0-9.\-[\]:]+$/;

const isLoopbackHostname = (hostname) => LOOPBACK_HOSTNAMES.has(String(hostname).toLowerCase());

// Hostname of a Host header with the port stripped; '[::1]:4420' → '[::1]', a bare '::1' stays '::1'.
function hostHeaderName(host) {
  if (typeof host !== 'string' || !HOST_HEADER_RE.test(host)) return null;
  if (host === '::1') return host;
  return URL.canParse(`http://${host}`) ? new URL(`http://${host}`).hostname : null;
}

// An absent Origin passes (curl, API clients); a present one must parse and name a loopback host. 'null' fails.
function originIsLocal(origin) {
  if (origin === undefined) return true;
  if (typeof origin !== 'string' || !URL.canParse(origin)) return false;
  const url = new URL(origin);
  return (url.protocol === 'http:' || url.protocol === 'https:') && isLoopbackHostname(url.hostname);
}

// IPv4 private ranges (RFC 1918), plain or IPv4-mapped. Used only for the Docker bridge (R33).
function isPrivateAddress(ip) {
  if (typeof ip !== 'string') return false;
  const v4 = ip.startsWith('::ffff:') ? ip.slice('::ffff:'.length) : ip;
  const parts = v4.split('.');
  if (parts.length !== 4 || !parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) <= 255)) return false;
  const [a, b] = parts.map(Number);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

/**
 * A request is local only if ALL of these hold:
 *  - the peer is loopback (or, with allowPrivatePeer, an RFC 1918 address: the Docker bridge);
 *  - every X-Forwarded-For hop is loopback (the Vite dev proxy forwards LAN clients from loopback);
 *  - the Host header names a loopback host (defeats DNS rebinding);
 *  - an Origin header, when present, names a loopback host (defeats cross-site pages; CORS doesn't stop simple POSTs
 *    or WebSockets).
 * `trust proxy` is deliberately not set.
 */
function isLocalRequest({ address, forwardedFor, host, origin }, { allowPrivatePeer = false } = {}) {
  if (!isLoopbackAddress(address) && !(allowPrivatePeer && isPrivateAddress(address))) return false;
  if (forwardedFor !== undefined && forwardedFor !== null && forwardedFor !== '') {
    const raw = Array.isArray(forwardedFor) ? forwardedFor.join(',') : String(forwardedFor);
    if (!raw.split(',').map((h) => h.trim()).every(isLoopbackAddress)) return false;
  }
  const hostname = hostHeaderName(host);
  if (!hostname || !isLoopbackHostname(hostname)) return false;
  return originIsLocal(origin);
}

const fromRequest = (req) => ({
  address: req.socket?.remoteAddress || req.connection?.remoteAddress || req.ip,
  forwardedFor: req.headers?.['x-forwarded-for'],
  host: req.headers?.host,
  origin: req.headers?.origin,
});

const isLocalHttp = (req) => isLocalRequest(fromRequest(req));

const isLoopbackSocket = (socket) => isLocalRequest({
  address: socket?.handshake?.address ?? socket?.remoteAddress,
  forwardedFor: socket?.handshake?.headers?.['x-forwarded-for'],
  host: socket?.handshake?.headers?.host,
  origin: socket?.handshake?.headers?.origin,
});

const forbiddenLocalOrAdmin = (res) =>
  res.status(403).json({ success: false, error: 'Forbidden: local access or admin token required' });

const hasAdminToken = (req) => {
  const adminToken = process.env.ADMIN_TOKEN;
  return !!adminToken && (req.headers.authorization || '') === `Bearer ${adminToken}`;
};

// Local, or a matching ADMIN_TOKEN bearer header. Guards /api/ai preset and assignment edits (R33): inside Docker the
// browser arrives from the bridge gateway, so a private-range peer also counts as local there. Host and Origin checks
// still apply.
function requireLocalOrAdmin(req, res, next) {
  if (isLocalRequest(fromRequest(req), { allowPrivatePeer: versionService.isDocker() }) || hasAdminToken(req)) return next();
  return forbiddenLocalOrAdmin(res);
}

// Same, but never relaxed in Docker. Plugin install/update/config can run code, so a LAN client forging Host must not
// reach it.
function requireLocalOrAdminStrict(req, res, next) {
  if (isLocalHttp(req) || hasAdminToken(req)) return next();
  return forbiddenLocalOrAdmin(res);
}

// Local only: for actions that install software or download large files. No token bypass, no Docker relaxation.
function requireLoopback(req, res, next) {
  if (isLocalHttp(req)) return next();
  return res.status(403).json({ success: false, error: 'Forbidden: this action is only available from this machine' });
}

module.exports = {
  requireLocalOrAdmin, requireLocalOrAdminStrict, requireLoopback, isLoopbackSocket, isLocalRequest, isLocalHttp,
  isPrivateAddress, hostHeaderName,
};
