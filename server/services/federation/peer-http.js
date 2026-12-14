// Outbound HTTP to another server: a peer, a bootstrap node or the relay hub's REST API. Every such
// request goes through peerRequest(), the one place for the check on where the request may go, the
// signed identity headers, the timeout, the status and JSON check and the cap on how much of an
// answer is read. The request itself is @clawedcode/federation-bootstrap's requestChecked().
const { requestChecked, isRelayOnly, parseJson } = require('@clawedcode/federation-bootstrap');
const { FEDERATION_MAX_BODY_SIZE } = require('../../middleware/body-parser');
const { validateFederationEndpoint } = require('../../utils/endpoint-validation');
const { getRelayUrl } = require('./bootstrap-nodes');
const { signRequest, legacyPeersAllowed } = require('./peer-trust');

/** What the owner is told when `action` ('direct sync', 'verification'...) is tried on a relay-only peer. */
const relayOnlyError = (action) => `This peer is reachable only through the relay; ${action} needs a reachable address`;

/**
 * Identity headers for a trust-gated request to the peer `audience` (its server ID): this server's
 * signature over the request itself (recipient, method, path, time and a nonce, see signRequest in
 * peer-trust.js), which the receiving peer checks against the public key it holds for us. With
 * FEDERATION_ALLOW_LEGACY_PEERS=true the {serverId, timestamp} signature of older releases goes along.
 */
function signedIdentityHeaders(federation, { audience, method, path }) {
  const { serverId } = federation.identity;
  const { proof, nonce, timestamp } = signRequest(federation, { audience, method, path: path.split('?')[0] });
  return {
    'x-federation-server-id': serverId,
    'x-federation-timestamp': String(timestamp),
    'x-federation-nonce': nonce,
    'x-federation-proof': proof,
    ...(legacyPeersAllowed() && { 'x-federation-signature': federation.sign({ serverId, timestamp }) })
  };
}

/**
 * One request to `path` on the server at `endpoint`. Never rejects, and never contacts a relay-only
 * peer or an address the endpoint check refuses (utils/endpoint-validation.js): the check runs here,
 * on every request, so it also covers an endpoint that was stored before it was made. The request
 * goes to the endpoint's origin and a redirect is not followed.
 * Resolves { ok: true, status, data } for a 2xx answer that is JSON within the size cap (with `raw`,
 * { ok: true, status, bytes } for any 2xx answer within the cap), otherwise
 * { ok: false, status, error } (status 0 when the request was refused, the server was not reached
 * or it timed out), with the answer's `text` when it was an HTTP error.
 * @param {string} endpoint - The server's base URL
 * @param {string} path - Path to request, starting with '/'
 * @param {object} [options]
 * @param {*} [options.body] - Sent as JSON in a POST; without it the request is a GET
 * @param {object} [options.headers] - Extra headers
 * @param {object} [options.signedBy] - The federation service whose signed identity headers to send; needs `audience`
 * @param {string} [options.audience] - Server ID of the peer the signed request is for
 * @param {number} [options.timeout] - Milliseconds for the whole exchange (default 10 s)
 * @param {number} [options.maxBytes] - Largest answer to read (default FEDERATION_MAX_BODY_SIZE)
 * @param {boolean} [options.json] - false when only reachability matters: any 2xx is ok, the body is not read
 * @param {boolean} [options.raw] - true for the answer's bytes (a Buffer), read up to maxBytes and not parsed
 */
function peerRequest(endpoint, path, options = {}) {
  if (isRelayOnly(endpoint)) return Promise.resolve({ ok: false, status: 0, error: relayOnlyError('a direct request') });
  if (options.signedBy && !options.audience) return Promise.resolve({ ok: false, status: 0, error: 'A signed request needs the server ID of the peer it is for' });
  return checkedRequest(validateFederationEndpoint(endpoint), path, options);
}

/**
 * One request to the relay hub's REST API, answered like peerRequest(). The hub's address is this
 * server's own setting (RELAY_URL), not something another server supplied, so it may be a private
 * address, such as a hub run on this machine during development.
 */
function relayRequest(path, options = {}) {
  return checkedRequest(validateFederationEndpoint(getRelayUrl(), { allowPrivate: true }), path, options);
}

// The request with this server's defaults: the federation body cap, and signed identity headers for
// `signedBy` (made only for a target the endpoint check let through; a failure to sign resolves as an error)
function checkedRequest(target, path, { signedBy, audience, headers, ...options }) {
  const method = options.body === undefined ? 'GET' : 'POST';
  return Promise.resolve()
    .then(() => requestChecked(target, path, {
      ...options,
      maxBytes: options.maxBytes ?? FEDERATION_MAX_BODY_SIZE,
      headers: { ...(target.ok && signedBy && signedIdentityHeaders(signedBy, { audience, method, path })), ...headers }
    }))
    .catch(err => ({ ok: false, status: 0, error: err.message }));
}

module.exports = {
  peerRequest,
  relayRequest,
  isRelayOnly,
  relayOnlyError,
  signedIdentityHeaders,
  parseJson
};
