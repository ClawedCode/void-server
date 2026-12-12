// Network exposure report (GET /api/system/exposure): where the server listens, which non-loopback
// interfaces that reaches, whether an HTTPS front end is in place, the owner sign-in state, federation,
// and plain-language warnings. Only booleans and counts describe credentials: no key, token or password
// (nor its length) is ever part of the report. Every input is injectable for tests.
const os = require('os')
const { parseTrustProxy } = require('../middleware/require-owner')

const V4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/

const classifyV4 = ([a, b]) => {
  if (a === 127) return 'loopback'
  if (a === 100 && b >= 64 && b <= 127) return 'tailscale' // CGNAT range Tailscale assigns from
  if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254)) return 'lan'
  return 'public'
}

const classifyV6 = (address) => {
  const lower = address.toLowerCase()
  if (lower === '::1') return 'loopback'
  if (lower.startsWith('fd7a:115c:a1e0:')) return 'tailscale'
  if (/^fe[89ab]/.test(lower) || /^f[cd]/.test(lower)) return 'lan' // link-local, unique local
  return 'public'
}

// loopback, tailscale (tailnet addresses), lan (private and link-local) or public.
const classifyAddress = (address) => {
  const v4 = V4.exec(String(address))
  return v4 ? classifyV4(v4.slice(1).map(Number)) : classifyV6(String(address))
}

const isWildcard = (bind) => bind === '0.0.0.0' || bind === '::'

// The non-loopback interface addresses a server bound to `bind` answers on. Node's '0.0.0.0' is IPv4 only;
// '::' takes both families.
const listeningInterfaces = (interfaces, bind) => Object.entries(interfaces || {}).flatMap(([name, addrs]) =>
  (addrs || [])
    .filter(a => !a.internal && classifyAddress(a.address) !== 'loopback')
    .filter(a => (bind === '::' ? true : bind === '0.0.0.0' ? a.family === 'IPv4' : a.address === bind))
    .map(a => ({ name, address: a.address, family: a.family, kind: classifyAddress(a.address) })))

const list = (ifaces) => ifaces.map(i => i.address).join(', ')

const buildWarnings = ({ port, reachable, tls, federation, trustProxy, tailscale }) => {
  const warnings = []
  const add = (id, level, message, hint) => warnings.push({ id, level, message, hint })
  const lanOrPublic = reachable.interfaces.filter(i => i.kind === 'lan' || i.kind === 'public')
  const publicIfaces = reachable.interfaces.filter(i => i.kind === 'public')

  if (publicIfaces.length) {
    add('public-address', 'warn',
      `Listening on a public address (${list(publicIfaces)}): unless a firewall blocks port ${port}, anyone on the internet can reach the sign-in page.`,
      `Block port ${port} in your firewall or router and reach the server through Tailscale instead.`)
  }
  if (lanOrPublic.length && !tls.detected) {
    add('lan-plain-http', 'warn',
      'Listening on the LAN without HTTPS: a password sign-in from another device travels unencrypted.',
      'Turn on Tailscale HTTPS in Settings › General, or put an HTTPS reverse proxy in front and set TRUST_PROXY=loopback.')
  }
  if (lanOrPublic.length && tls.detected) {
    add('lan-http-still-open', 'info',
      `HTTPS is available${tls.tailscaleUrl ? ` at ${tls.tailscaleUrl}` : ''}, but plain HTTP still answers on ${list(lanOrPublic)}.`,
      'Sign in from other devices through the HTTPS address only.')
  }
  if (typeof trustProxy === 'number' && lanOrPublic.length) {
    add('trust-proxy-hops', 'warn',
      `TRUST_PROXY is a hop count (${trustProxy}) while port ${port} is reachable directly: a client on the network can forge X-Forwarded-For.`,
      'Use TRUST_PROXY=loopback (or the proxy\'s address), or firewall the port so only the proxy reaches it.')
  }
  if (federation.enabled && federation.authMode === 'off' && reachable.beyondLoopback) {
    add('federation-open', 'warn',
      'The federation peer API answers unauthenticated callers on the network (FEDERATION_AUTH_MODE=off).',
      'Set FEDERATION_AUTH_MODE and tokens to lock it down (other void-servers send no token, so they are shut out too: docs/FEDERATION.md, Auth modes and tokens), or turn federation off in Settings › Features.')
  }
  if (tailscale.funnel) {
    add('tailscale-funnel', 'warn',
      'Tailscale Funnel publishes this server on the public internet, not only to your tailnet.',
      'Turn Funnel off with `tailscale funnel` unless you mean to publish it.')
  }
  return warnings
}

// A short label for an environment value that is not a secret (modes), clipped.
const modeLabel = (value, fallback) => String(value || fallback).trim().slice(0, 32) || fallback

const createExposureService = ({
  interfaces = () => os.networkInterfaces(),
  listenAddress = () => null,
  port = Number(process.env.PORT) || 4401,
  bindHost = '0.0.0.0',
  env = process.env,
  owner = require('./owner-password-service'),
  isFederationEnabled = () => require('./feature-registry').getFeatureRegistry().isEnabled('federation'),
  tailscaleStatus
}) => {
  const report = async () => {
    const bound = listenAddress()
    const bind = { address: bound?.address ?? bindHost, port: bound?.port ?? port }
    const ifaces = listeningInterfaces(interfaces(), bind.address)
    const reachable = {
      beyondLoopback: ifaces.length > 0,
      lan: ifaces.some(i => i.kind === 'lan'),
      tailnet: ifaces.some(i => i.kind === 'tailscale'),
      public: ifaces.some(i => i.kind === 'public'),
      interfaces: ifaces
    }
    const tailscale = await tailscaleStatus()
    const trustProxy = parseTrustProxy(env.TRUST_PROXY)
    const tls = {
      detected: tailscale.state === 'on' || trustProxy !== false,
      tailscaleServe: tailscale.state === 'on',
      tailscaleUrl: tailscale.state === 'on' ? tailscale.url : null,
      trustProxy: trustProxy !== false
    }
    const auth = {
      ownerPasswordSet: owner.isPasswordSet(),
      activeSessions: owner.listSessions().length,
      adminTokenSet: Boolean(env.ADMIN_TOKEN)
    }
    const federation = {
      enabled: isFederationEnabled(),
      mode: modeLabel(env.FEDERATION_MODE, 'relay'),
      authMode: modeLabel(env.FEDERATION_AUTH_MODE, 'off')
    }
    return {
      bind: { ...bind, allInterfaces: isWildcard(bind.address) },
      reachable,
      tls,
      auth,
      federation,
      tailscale: { state: tailscale.state, message: tailscale.message },
      warnings: buildWarnings({ port: bind.port, reachable, tls, federation, trustProxy, tailscale }),
      checkedAt: new Date().toISOString()
    }
  }

  return { report }
}

module.exports = { createExposureService, classifyAddress, listeningInterfaces }
