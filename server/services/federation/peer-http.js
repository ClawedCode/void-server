// Outbound HTTP to another server: a peer, a bootstrap node or the relay hub's REST API. Every such
// request goes through peerRequest(), the one place for the base URL, the signed identity headers,
// the timeout, the status and JSON check and the cap on how much of an answer is read.
const { FEDERATION_MAX_BODY_SIZE } = require('../../middleware/body-parser');

const DEFAULT_TIMEOUT_MS = 10000;

/**
 * True for a peer known only through the relay hub (endpoint `relay://<serverId>`). Such a peer has
 * no address this server can open a connection to, and nothing is requested from it through the hub:
 * see "Relay-only peers" in docs/FEDERATION.md.
 */
const isRelayOnly = (endpoint) => /^relay:\/\//i.test(String(endpoint || '').trim());

/** What the owner is told when `action` ('direct sync', 'verification'...) is tried on a relay-only peer. */
const relayOnlyError = (action) => `This peer is reachable only through the relay; ${action} needs a reachable address`;

/** A peer endpoint without surrounding spaces or trailing slashes, ready to have a path appended. */
const peerBaseUrl = (endpoint) => String(endpoint || '').trim().replace(/\/+$/, '');

/**
 * Identity headers for a trust-gated request: {serverId, timestamp} signed with this server's
 * Ed25519 key, which the receiving peer checks against the public key it holds for us.
 */
function signedIdentityHeaders(federation) {
  const timestamp = Date.now();
  const signature = federation.sign({ serverId: federation.identity.serverId, timestamp });
  return {
    'x-federation-server-id': federation.identity.serverId,
    'x-federation-signature': signature,
    'x-federation-timestamp': String(timestamp)
  };
}

/** JSON from another server: { value } when it parses, null when it does not. */
const parseJson = (text) => {
  try {
    return { value: JSON.parse(text) };
  } catch {
    return null;
  }
};

// The response body as text, or null once it passes maxBytes (the rest is left unread)
async function readCapped(response, maxBytes) {
  if (Number(response.headers.get('content-length')) > maxBytes) {
    await response.body?.cancel();
    return null;
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body || []) {
    size += chunk.length;
    if (size > maxBytes) return null; // leaving the loop cancels the stream
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function send(endpoint, path, { body, headers, signedBy, timeout, maxBytes, json }) {
  const hasBody = body !== undefined;
  const response = await fetch(`${peerBaseUrl(endpoint)}${path}`, {
    method: hasBody ? 'POST' : 'GET',
    headers: {
      ...(hasBody && { 'Content-Type': 'application/json' }),
      ...(signedBy && signedIdentityHeaders(signedBy)),
      ...headers
    },
    ...(hasBody && { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(timeout)
  });
  const { status } = response;

  if (response.ok && !json) {
    await response.body?.cancel();
    return { ok: true, status };
  }

  const text = await readCapped(response, maxBytes);
  if (!response.ok) {
    return { ok: false, status, error: `HTTP ${status}${response.statusText ? ` ${response.statusText}` : ''}`, text: text || '' };
  }
  if (text === null) return { ok: false, status, error: `Answer is larger than ${maxBytes} bytes` };

  const parsed = parseJson(text);
  return parsed ? { ok: true, status, data: parsed.value } : { ok: false, status, error: 'Answer is not JSON' };
}

/**
 * One request to `path` on the server at `endpoint`. Never rejects, and never contacts a relay-only peer.
 * Resolves { ok: true, status, data } for a 2xx answer that is JSON within the size cap, otherwise
 * { ok: false, status, error } (status 0 when the server was not reached or timed out), with the
 * answer's `text` when it was an HTTP error.
 * @param {string} endpoint - The server's base URL
 * @param {string} path - Path to request, starting with '/'
 * @param {object} [options]
 * @param {*} [options.body] - Sent as JSON in a POST; without it the request is a GET
 * @param {object} [options.headers] - Extra headers
 * @param {object} [options.signedBy] - The federation service whose signed identity headers to send
 * @param {number} [options.timeout] - Milliseconds for the whole exchange (default 10 s)
 * @param {number} [options.maxBytes] - Largest answer to read (default FEDERATION_MAX_BODY_SIZE)
 * @param {boolean} [options.json] - false when only reachability matters: any 2xx is ok, the body is not read
 */
function peerRequest(endpoint, path, options = {}) {
  if (isRelayOnly(endpoint)) return Promise.resolve({ ok: false, status: 0, error: relayOnlyError('a direct request') });

  const { timeout = DEFAULT_TIMEOUT_MS, maxBytes = FEDERATION_MAX_BODY_SIZE, json = true } = options;
  return send(endpoint, path, { ...options, timeout, maxBytes, json })
    .catch(err => ({ ok: false, status: 0, error: err.message }));
}

module.exports = {
  peerRequest,
  peerBaseUrl,
  isRelayOnly,
  relayOnlyError,
  signedIdentityHeaders,
  parseJson
};
