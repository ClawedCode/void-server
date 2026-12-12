// "Is this request from this machine?" Every answer the server gives lives here, as named predicates.
//
// | Predicate                  | Peer address                              | X-Forwarded-For, Forwarded, X-Real-IP | Host     | Origin            | Sec-Fetch-Site             |
// |----------------------------|-------------------------------------------|---------------------------------------|----------|-------------------|----------------------------|
// | isLoopbackAddress(ip)      | the given address                         | -                                     | -        | -                 | -                          |
// | isLoopbackClient(req)      | socket; with TRUST_PROXY, req.ip instead  | every entry loopback (no TRUST_PROXY) | -        | -                 | -                          |
// | isLocalClient(req)         | as isLoopbackClient                       | as isLoopbackClient                   | loopback | loopback, if sent | same-origin/none, if sent  |
// | isLocalRequest(parts) etc. | socket only, never req.ip (strict)        | every entry loopback, always          | loopback | loopback, if sent | same-origin/none, if sent  |
//
// isLocalClient: the federation local role and the owner key auto-unlock (GET /api/owner/key). It follows
// TRUST_PROXY so a same-host reverse proxy can be configured (docs/REMOTE-ACCESS.md).
// isLocalRequest (via isLocalHttp, isLoopbackSocket): requireLoopback, requireLocalOrAdmin (which may also
// take a private-range peer in Docker), the sign-in terminal socket and MCP over HTTP. TRUST_PROXY cannot
// widen it: forwarding headers can only deny.
// Sec-Fetch-Site: browsers send it on every request, including a GET without Origin. The app (built, behind
// the Vite dev proxy, or its plugin pages) calls its own origin, so it sends same-origin; a typed URL sends
// none. Another site, another port on localhost (same-site) or an opaque-origin frame (cross-site) is not
// local. Clients that do not send it (curl, the CLI, MCP clients, older browsers) are judged as before.

// Bare address in 127.0.0.0/8, ::1 or IPv4-mapped 127.0.0.0/8.
const LOOPBACK = /^(127(\.\d{1,3}){3}|::1|::ffff:127(\.\d{1,3}){3})$/
const isLoopbackAddress = (ip) => typeof ip === 'string' && LOOPBACK.test(ip)

// IPv4 private ranges (RFC 1918), plain or IPv4-mapped. Used only for the Docker bridge (R33).
function isPrivateAddress(ip) {
  if (typeof ip !== 'string') return false
  const v4 = ip.startsWith('::ffff:') ? ip.slice('::ffff:'.length) : ip
  const parts = v4.split('.')
  if (parts.length !== 4 || !parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) <= 255)) return false
  const [a, b] = parts.map(Number)
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
}

// TRUST_PROXY -> Express 'trust proxy' setting, or false when proxies are not trusted.
// Safe values: an address list such as "loopback" (trusts only a proxy on this machine).
// A hop count ("1") is only safe when the port is reachable solely through that proxy.
// "true" is refused: it trusts the left-most, client-controlled X-Forwarded-For entry.
const parseTrustProxy = (value) => {
  const raw = (value ?? '').trim()
  if (raw === '' || /^(false|0)$/i.test(raw)) return false
  if (/^true$/i.test(raw)) {
    throw new Error('TRUST_PROXY=true is unsafe (client-controlled X-Forwarded-For); use "loopback", an address list, or a hop count')
  }
  return /^\d+$/.test(raw) ? Number(raw) : raw
}

// Bare IP from a Forwarded for= value (RFC 7239 quotes IPv6, brackets it and may add a port).
const forwardedForAddress = (value) => {
  const unquoted = value.replace(/^"|"$/g, '')
  const bracketed = /^\[([^\]]+)\]/.exec(unquoted)
  if (bracketed) return bracketed[1]
  return /^\d{1,3}(\.\d{1,3}){3}:\d+$/.test(unquoted) ? unquoted.split(':')[0] : unquoted
}

// Every client address a proxy reported via X-Forwarded-For, Forwarded (for=) or X-Real-IP. X-Forwarded-For
// and X-Real-IP entries must be bare addresses, as Express reads them.
const forwardedAddresses = (headers = {}) => {
  const list = (name) => [].concat(headers[name] ?? []).join(',')
  const forwarded = [...list('forwarded').matchAll(/for=("[^"]*"|[^;,\s]+)/gi)].map(m => forwardedForAddress(m[1]))
  return [...list('x-forwarded-for').split(','), ...forwarded, ...list('x-real-ip').split(',')]
    .map(a => a.trim())
    .filter(Boolean)
}

// Host header characters: names, IPv4, bracketed IPv6 and a port. Anything else (userinfo, paths) is refused.
const HOST_HEADER_RE = /^[A-Za-z0-9.\-[\]:]+$/
const LOOPBACK_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?$/i
const LOOPBACK_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]', '::1'])

// Hostname of a Host header with the port stripped; '[::1]:4420' → '[::1]', a bare '::1' stays '::1'.
function hostHeaderName(host) {
  if (typeof host !== 'string' || !HOST_HEADER_RE.test(host)) return null
  if (host === '::1') return host
  return URL.canParse(`http://${host}`) ? new URL(`http://${host}`).hostname : null
}

// The Host header names this machine literally (localhost, 127.0.0.1 or [::1], optional valid port); blocks
// DNS-rebinding pages that reach 127.0.0.1 under their own name. Reads the raw header: req.hostname would
// honor X-Forwarded-Host under trust proxy.
const isLoopbackHostHeader = (host) => typeof host === 'string' && LOOPBACK_HOST.test(host) && hostHeaderName(host) !== null

const isLoopbackHost = (req) => isLoopbackHostHeader(req.headers?.host)

// An absent Origin passes (curl, API clients); a present one must parse and name a loopback host. 'null' fails.
function originIsLocal(origin) {
  if (origin === undefined) return true
  if (typeof origin !== 'string' || !URL.canParse(origin)) return false
  const url = new URL(origin)
  return (url.protocol === 'http:' || url.protocol === 'https:') && LOOPBACK_HOSTNAMES.has(url.hostname)
}

// An absent Sec-Fetch-Site passes (not a browser, or an old one); a present one must be exactly one of these.
const LOCAL_FETCH_SITES = new Set(['same-origin', 'none'])
const fetchSiteIsLocal = (site) => site === undefined || LOCAL_FETCH_SITES.has(site)

// Address only, no Host or Origin. With TRUST_PROXY, Express derives req.ip from the trusted proxy chain.
// Without it, the peer must be loopback and any proxy-reported client must be loopback too: a same-host
// proxy (Vite dev server, nginx) otherwise makes every LAN client look local.
const isLoopbackClient = (req) => {
  if (parseTrustProxy(process.env.TRUST_PROXY) !== false) return isLoopbackAddress(req.ip)
  if (!isLoopbackAddress(req.socket?.remoteAddress)) return false
  return forwardedAddresses(req.headers).every(isLoopbackAddress)
}

// A browser or script on this machine: loopback client, loopback Host and, when sent, a loopback Origin
// (a page on another site can POST to 127.0.0.1 without a CORS preflight) and a local Sec-Fetch-Site.
const isLocalClient = (req) => isLoopbackClient(req) && isLoopbackHost(req) &&
  originIsLocal(req.headers?.origin) && fetchSiteIsLocal(req.headers?.['sec-fetch-site'])

/**
 * Strict: a request is local only if ALL of these hold:
 *  - the socket peer is loopback (or, with allowPrivatePeer, an RFC 1918 address: the Docker bridge);
 *    req.ip and TRUST_PROXY are never consulted;
 *  - every proxy-reported client (X-Forwarded-For, Forwarded, X-Real-IP) is loopback (the Vite dev proxy
 *    forwards LAN clients from loopback);
 *  - the Host header names a loopback host (defeats DNS rebinding); the bare '::1' form is also taken;
 *  - an Origin header, when present, names a loopback host (defeats cross-site pages; CORS doesn't stop
 *    simple POSTs or WebSockets);
 *  - a Sec-Fetch-Site header, when present, is same-origin or none (defeats a GET without Origin from
 *    another site, another localhost port or an opaque-origin frame).
 */
function isLocalRequest({ address, headers }, { allowPrivatePeer = false } = {}) {
  const h = headers ?? {}
  if (!isLoopbackAddress(address) && !(allowPrivatePeer && isPrivateAddress(address))) return false
  if (!forwardedAddresses(h).every(isLoopbackAddress)) return false
  if (h.host !== '::1' && !isLoopbackHostHeader(h.host)) return false
  return originIsLocal(h.origin) && fetchSiteIsLocal(h['sec-fetch-site'])
}

const isLocalHttp = (req, options) => isLocalRequest({ address: req.socket?.remoteAddress, headers: req.headers }, options)

const isLoopbackSocket = (socket) => isLocalRequest({
  address: socket?.handshake?.address ?? socket?.remoteAddress,
  headers: socket?.handshake?.headers
})

module.exports = {
  isLoopbackAddress,
  isPrivateAddress,
  parseTrustProxy,
  hostHeaderName,
  isLoopbackHostHeader,
  isLoopbackHost,
  isLoopbackClient,
  isLocalClient,
  isLocalHttp,
  isLoopbackSocket
}
