// Outbound HTTP to another server: a peer, a bootstrap node or the relay hub's REST API. Every such
// request goes through peerRequest(), the one place for the check on where the request may go, the
// signed identity headers, the timeout, the status and JSON check and the cap on how much of an
// answer is read.
const { FEDERATION_MAX_BODY_SIZE } = require('../../middleware/body-parser');
const { readCapped, readCappedText, BodyTooLargeError, parseJson } = require('../../lib/http-client');
const { validateFederationEndpoint } = require('../../utils/endpoint-validation');
const { getRelayUrl } = require('./bootstrap-nodes');
const { signRequest, legacyPeersAllowed } = require('./peer-trust');

const DEFAULT_TIMEOUT_MS = 10000;

/**
 * True for a peer known only through the relay hub (endpoint `relay://<serverId>`). Such a peer has
 * no address this server can open a connection to, and nothing is requested from it through the hub:
 * see "Relay-only peers" in docs/FEDERATION.md.
 */
const isRelayOnly = (endpoint) => /^relay:\/\//i.test(String(endpoint || '').trim());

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

async function send(origin, path, { body, headers, signedBy, audience, timeout, maxBytes, json, raw }) {
  const hasBody = body !== undefined;
  const method = hasBody ? 'POST' : 'GET';
  const response = await fetch(`${origin}${path}`, {
    method,
    headers: {
      ...(hasBody && { 'Content-Type': 'application/json' }),
      ...(signedBy && signedIdentityHeaders(signedBy, { audience, method, path })),
      ...headers
    },
    ...(hasBody && { body: JSON.stringify(body) }),
    // A redirect would send the request on to an address nothing has checked
    redirect: 'manual',
    signal: AbortSignal.timeout(timeout)
  });
  const { status } = response;

  if (status >= 300 && status < 400) {
    await response.body?.cancel();
    return { ok: false, status, error: `HTTP ${status}: redirects are not followed` };
  }
  if (response.ok && raw) {
    const bytes = await readCapped(response, maxBytes).catch(err => (err instanceof BodyTooLargeError ? null : Promise.reject(err)));
    return bytes ? { ok: true, status, bytes } : { ok: false, status, error: `Answer is larger than ${maxBytes} bytes` };
  }
  if (response.ok && !json) {
    await response.body?.cancel();
    return { ok: true, status };
  }

  const text = await readCappedText(response, maxBytes);
  if (!response.ok) {
    return { ok: false, status, error: `HTTP ${status}${response.statusText ? ` ${response.statusText}` : ''}`, text: text || '' };
  }
  if (text === null) return { ok: false, status, error: `Answer is larger than ${maxBytes} bytes` };

  const parsed = parseJson(text);
  return parsed ? { ok: true, status, data: parsed.value } : { ok: false, status, error: 'Answer is not JSON' };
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

function checkedRequest(target, path, options) {
  if (!target.ok) return Promise.resolve({ ok: false, status: 0, error: `Request refused: ${target.reason}` });

  const { timeout = DEFAULT_TIMEOUT_MS, maxBytes = FEDERATION_MAX_BODY_SIZE, json = true } = options;
  return send(target.origin, path, { ...options, timeout, maxBytes, json })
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
