// Which addresses a federation server will send a request to (SSRF protection). One validator, used
// where an endpoint is taken in (announcements, find-node answers, bootstrap lists) and again where it
// is used (the HTTP client), so an endpoint stored before a rule existed is still refused.
//
// The host is judged here as written: a literal address by its range, a name by its form. A name is
// not resolved here; the HTTP client (http.js) checks every address it resolves to when it connects.
'use strict'

const net = require('net')

const ipv4ToInt = (ip) => ip.split('.').reduce((n, part) => n * 256 + Number(part), 0)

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
].map(([first, bits]) => ({ first: ipv4ToInt(first), size: 2 ** (32 - bits) }))

const isNonPublicIPv4Int = (n) => NON_PUBLIC_IPV4.some(({ first, size }) => n >= first && n < first + size)

/** The eight 16-bit groups of an IPv6 address (`::` expanded, a trailing dotted quad as two groups) */
function ipv6Groups(ip) {
  let text = ip.split('%')[0] // without a zone ID
  const lastColon = text.lastIndexOf(':')
  const tail = text.slice(lastColon + 1)
  if (tail.includes('.')) {
    const n = ipv4ToInt(tail)
    text = `${text.slice(0, lastColon + 1)}${Math.floor(n / 65536).toString(16)}:${(n % 65536).toString(16)}`
  }
  const [head, rest] = text.split('::')
  const left = head ? head.split(':') : []
  const right = rest ? rest.split(':') : []
  const gap = rest === undefined ? [] : new Array(8 - left.length - right.length).fill('0')
  return [...left, ...gap, ...right].map(group => parseInt(group, 16))
}

/**
 * True for an IPv6 address that is not a public one. Public means global unicast (2000::/3); an
 * address that carries an IPv4 address (IPv4-mapped ::ffff:a.b.c.d, 6to4 2002::/16) is judged by
 * that address. Everything else is refused: loopback (::1), unspecified (::), link-local
 * (fe80::/10), unique-local (fc00::/7), site-local, multicast, NAT64 and IPv4-compatible forms.
 */
function isNonPublicIPv6(ip) {
  const g = ipv6Groups(ip)
  const carried = (high, low) => isNonPublicIPv4Int(high * 65536 + low)
  if (g.slice(0, 5).every(group => group === 0) && g[5] === 0xffff) return carried(g[6], g[7])
  if (g[0] === 0x2002) return carried(g[1], g[2])
  return (g[0] & 0xe000) !== 0x2000
}

// Names that stay on this machine or this network: reserved for local use, or seen on private networks
const LOCAL_SUFFIXES = ['localhost', 'local', 'localdomain', 'internal', 'intranet', 'private', 'lan', 'home', 'corp', 'home.arpa']

/** A URL hostname without IPv6 brackets or a trailing dot */
const bareHost = (hostname) => hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '')

/**
 * True when `hostname` (as `new URL()` reports it) is not a public address: a loopback, private,
 * link-local, unique-local or unspecified literal, `localhost`, a single-label name (`neo4j`, a
 * machine on the LAN) or a name under a local-only suffix. The URL parser has already turned
 * decimal, hex, octal and short IPv4 forms (`2130706433`, `0x7f.1`, `0177.0.0.1`) into dotted quads.
 */
function isPrivateHost(hostname) {
  const host = bareHost(String(hostname || '').toLowerCase())
  if (!host) return true

  const ipType = net.isIP(host)
  if (ipType === 4) return isNonPublicIPv4Int(ipv4ToInt(host))
  if (ipType === 6) return isNonPublicIPv6(host)

  return !host.includes('.') || LOCAL_SUFFIXES.some(suffix => host.endsWith(`.${suffix}`))
}

const parseUrl = (text) => (URL.canParse(text) ? new URL(text) : null)

/**
 * True when the operator listed this URL in the allowlist: an entry is a host
 * (`192.168.1.20`, `nas.local`), matching any port, or an origin (`http://192.168.1.20:4420`),
 * matching exactly.
 */
function isAllowlisted(url, allowlist) {
  return allowlist.some(entry => {
    if (entry.includes('://')) return parseUrl(entry)?.origin === url.origin
    return bareHost(entry.toLowerCase()) === bareHost(url.hostname)
  })
}

/**
 * Check a peer, bootstrap node or relay endpoint. Resolves nothing and contacts nothing.
 * Returns { ok: true, origin, allowPrivate } or { ok: false, reason }. `origin` (scheme, host and
 * port) is what to store and what to send requests to: any path, query or fragment is dropped.
 * `allowPrivate` tells requestChecked whether the host's name may resolve to a non-public address
 * (only when the options allow private hosts or the allowlist names this one).
 *
 * Refused: anything but http(s), a URL with a user name or password, and a host that is not public
 * (see isPrivateHost). A private host is let through only by `options.allowPrivate` or an entry in
 * `options.allowlist`: settings of the server's own operator, never something another server sent.
 * @param {string} endpoint
 * @param {{allowPrivate?: boolean, allowlist?: string[]}} [options]
 */
function validateEndpoint(endpoint, { allowPrivate = false, allowlist = [] } = {}) {
  if (!endpoint || typeof endpoint !== 'string') {
    return { ok: false, reason: 'endpoint required' }
  }

  const url = parseUrl(endpoint.trim())
  if (!url) {
    return { ok: false, reason: 'invalid endpoint URL' }
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { ok: false, reason: 'unsupported endpoint protocol' }
  }

  if (url.username || url.password) {
    return { ok: false, reason: 'endpoint must not contain credentials' }
  }

  const privateAllowed = allowPrivate || isAllowlisted(url, allowlist)
  if (!privateAllowed && isPrivateHost(url.hostname)) {
    return { ok: false, reason: 'endpoint not allowed' }
  }

  return { ok: true, origin: url.origin, allowPrivate: privateAllowed }
}

/** True when two stored endpoints name the same server address (same origin, or the same text for relay://...) */
function sameEndpoint(a, b) {
  const key = (endpoint) => {
    const text = String(endpoint || '').trim()
    const url = parseUrl(text)
    return url && url.origin !== 'null' ? url.origin : text
  }
  return key(a) === key(b)
}

module.exports = {
  validateEndpoint,
  isPrivateHost,
  sameEndpoint
}
