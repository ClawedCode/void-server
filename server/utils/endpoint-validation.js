// Which addresses this server will send a federation request to. One validator, used where an
// endpoint is taken in (owner routes, bootstrap lists, DHT announcements and answers) and again
// where it is used (peer-http.js), so an endpoint that was stored before a rule existed is still
// refused. See "SSRF protection" in docs/FEDERATION.md.
//
// The host is judged as written: a literal address by its range, a name by its form. A name is not
// resolved, so one that resolves to a private address is not caught here.
const net = require('net');

const ipv4ToInt = (ip) => ip.split('.').reduce((n, part) => n * 256 + Number(part), 0);

// Not reachable over the public internet: [first address, prefix length]
const NON_PUBLIC_IPV4 = [
  ['0.0.0.0', 8],       // unspecified, "this network"
  ['10.0.0.0', 8],      // private
  ['100.64.0.0', 10],   // carrier-grade NAT
  ['127.0.0.0', 8],     // loopback
  ['169.254.0.0', 16],  // link-local (cloud metadata services live here)
  ['172.16.0.0', 12],   // private
  ['192.0.0.0', 24],    // IETF protocol assignments
  ['192.168.0.0', 16],  // private
  ['198.18.0.0', 15],   // benchmarking
  ['224.0.0.0', 3]      // multicast, reserved, broadcast (224.0.0.0 to 255.255.255.255)
].map(([first, bits]) => ({ first: ipv4ToInt(first), size: 2 ** (32 - bits) }));

const isNonPublicIPv4Int = (n) => NON_PUBLIC_IPV4.some(({ first, size }) => n >= first && n < first + size);

/** The eight 16-bit groups of an IPv6 address (`::` expanded, a trailing dotted quad as two groups) */
function ipv6Groups(ip) {
  let text = ip.split('%')[0]; // without a zone ID
  const lastColon = text.lastIndexOf(':');
  const tail = text.slice(lastColon + 1);
  if (tail.includes('.')) {
    const n = ipv4ToInt(tail);
    text = `${text.slice(0, lastColon + 1)}${Math.floor(n / 65536).toString(16)}:${(n % 65536).toString(16)}`;
  }
  const [head, rest] = text.split('::');
  const left = head ? head.split(':') : [];
  const right = rest ? rest.split(':') : [];
  const gap = rest === undefined ? [] : new Array(8 - left.length - right.length).fill('0');
  return [...left, ...gap, ...right].map(group => parseInt(group, 16));
}

/**
 * True for an IPv6 address that is not a public one. Public means global unicast (2000::/3); an
 * address that carries an IPv4 address (IPv4-mapped ::ffff:a.b.c.d, 6to4 2002::/16) is judged by
 * that address. Everything else is refused: loopback (::1), unspecified (::), link-local
 * (fe80::/10), unique-local (fc00::/7), site-local, multicast, NAT64 and IPv4-compatible forms.
 */
function isNonPublicIPv6(ip) {
  const g = ipv6Groups(ip);
  const carried = (high, low) => isNonPublicIPv4Int(high * 65536 + low);
  if (g.slice(0, 5).every(group => group === 0) && g[5] === 0xffff) return carried(g[6], g[7]);
  if (g[0] === 0x2002) return carried(g[1], g[2]);
  return (g[0] & 0xe000) !== 0x2000;
}

// Names that stay on this machine or this network: reserved for local use, or seen on private networks
const LOCAL_SUFFIXES = ['localhost', 'local', 'localdomain', 'internal', 'intranet', 'private', 'lan', 'home', 'corp', 'home.arpa'];

/** A URL hostname without IPv6 brackets or a trailing dot */
const bareHost = (hostname) => hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');

/**
 * True when `hostname` (as `new URL()` reports it) is not a public address: a loopback, private,
 * link-local, unique-local or unspecified literal, `localhost`, a single-label name (`neo4j`, a
 * machine on the LAN) or a name under a local-only suffix. The URL parser has already turned
 * decimal, hex, octal and short IPv4 forms (`2130706433`, `0x7f.1`, `0177.0.0.1`) into dotted quads.
 */
function isPrivateHost(hostname) {
  const host = bareHost(String(hostname || '').toLowerCase());
  if (!host) return true;

  const ipType = net.isIP(host);
  if (ipType === 4) return isNonPublicIPv4Int(ipv4ToInt(host));
  if (ipType === 6) return isNonPublicIPv6(host);

  return !host.includes('.') || LOCAL_SUFFIXES.some(suffix => host.endsWith(`.${suffix}`));
}

const parseUrl = (text) => (URL.canParse(text) ? new URL(text) : null);

/**
 * True when the owner listed this URL in FEDERATION_ENDPOINT_ALLOWLIST: an entry is a host
 * (`192.168.1.20`, `nas.local`), matching any port, or an origin (`http://192.168.1.20:4420`),
 * matching exactly.
 */
function isAllowlisted(url, allowlist) {
  return allowlist.some(entry => {
    if (entry.includes('://')) return parseUrl(entry)?.origin === url.origin;
    return bareHost(entry.toLowerCase()) === bareHost(url.hostname);
  });
}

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
  if (!endpoint || typeof endpoint !== 'string') {
    return { ok: false, reason: 'endpoint required' };
  }

  const url = parseUrl(endpoint.trim());
  if (!url) {
    return { ok: false, reason: 'invalid endpoint URL' };
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { ok: false, reason: 'unsupported endpoint protocol' };
  }

  if (url.username || url.password) {
    return { ok: false, reason: 'endpoint must not contain credentials' };
  }

  const allowPrivate = options.allowPrivate || process.env.FEDERATION_ALLOW_PRIVATE_ENDPOINTS === 'true';
  if (!allowPrivate && isPrivateHost(url.hostname) && !isAllowlisted(url, envAllowlist())) {
    return { ok: false, reason: 'endpoint not allowed' };
  }

  return { ok: true, origin: url.origin };
}

/** True when two stored endpoints name the same server address (same origin, or the same text for relay://...) */
function sameEndpoint(a, b) {
  const key = (endpoint) => {
    const text = String(endpoint || '').trim();
    const url = parseUrl(text);
    return url && url.origin !== 'null' ? url.origin : text;
  };
  return key(a) === key(b);
}

module.exports = {
  validateFederationEndpoint,
  isPrivateHost,
  sameEndpoint
};
