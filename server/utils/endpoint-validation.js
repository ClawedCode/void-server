// Which addresses this server will send a federation request to. One validator, used where an
// endpoint is taken in (owner routes, bootstrap lists, DHT announcements and answers) and again
// where it is used (peer-http.js), so an endpoint that was stored before a rule existed is still
// refused. See "SSRF protection" in docs/FEDERATION.md.
//
// The rules live in @clawedcode/federation-bootstrap (packages/federation-bootstrap/src/endpoints.js);
// this file adds the owner's settings from the environment.
const { validateEndpoint, isPrivateHost, sameEndpoint } = require('@clawedcode/federation-bootstrap');

const envAllowlist = () => (process.env.FEDERATION_ENDPOINT_ALLOWLIST || '').split(',').map(s => s.trim()).filter(Boolean);

/**
 * Check a peer, bootstrap node or relay endpoint. Resolves nothing and contacts nothing.
 * Returns { ok: true, origin } or { ok: false, reason }. `origin` (scheme, host and port) is
 * what to store and what to send requests to: any path, query or fragment is dropped.
 *
 * Refused: anything but http(s), a URL with a user name or password, and a host that is not public
 * (see isPrivateHost). A private host is let through only by the owner's own settings:
 * FEDERATION_ALLOW_PRIVATE_ENDPOINTS=true, an entry in FEDERATION_ENDPOINT_ALLOWLIST, or
 * `options.allowPrivate`, which a caller passes only for an endpoint that is itself this server's
 * configuration (RELAY_URL) and never for one that came from another server.
 * @param {string} endpoint
 * @param {{allowPrivate?: boolean}} [options]
 */
function validateFederationEndpoint(endpoint, options = {}) {
  return validateEndpoint(endpoint, {
    allowPrivate: Boolean(options.allowPrivate) || process.env.FEDERATION_ALLOW_PRIVATE_ENDPOINTS === 'true',
    allowlist: envAllowlist()
  });
}

module.exports = {
  validateFederationEndpoint,
  isPrivateHost,
  sameEndpoint
};
