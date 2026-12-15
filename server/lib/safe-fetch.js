// A GET for a public web page that cannot be turned against this machine or its network (SSRF). Used by the
// `web` plugin capability (server/services/plugin-api/plugin-web.js); see "Web fetches" in docs/SECURITY.md.
//
// - Where: http or https on the default port, no user name or password, and a host that is public as written
//   (utils/endpoint-validation.isPrivateHost) and as resolved: every address the name resolves to must be public,
//   checked in the connection's own DNS lookup, so the address connected to is the address checked (a name that
//   resolves to a private address, or rebinds to one between a check and the connection, is refused).
// - Redirects: followed by hand, at most 5, each hop checked like the first.
// - Size: the decoded body is read up to maxBytes (gzip, deflate and br are decoded as they stream, so a small
//   compressed answer cannot inflate past the cap); a declared content-length over the cap is refused unread.
// - Time: one deadline for the whole exchange, redirects and body included.
//
// Rejects with a SafeFetchError whose `code` says why (invalid-url, refused, redirect-refused, too-large, timeout,
// too-many-redirects, unsupported-encoding, network). An HTTP error status is not a rejection: the result says ok: false.
const http = require('http')
const https = require('https')
const dns = require('dns')
const net = require('net')
const zlib = require('zlib')
const { isPrivateHost } = require('../utils/endpoint-validation')

const DEFAULT_MAX_BYTES = 2 * 1024 * 1024
const DEFAULT_TIMEOUT_MS = 15_000
const MAX_REDIRECTS = 5

class SafeFetchError extends Error {
  constructor (code, message) {
    super(message)
    this.name = 'SafeFetchError'
    this.code = code
  }
}

const fail = (code, message) => { throw new SafeFetchError(code, message) }

const DECODERS = {
  gzip: () => zlib.createGunzip(),
  'x-gzip': () => zlib.createGunzip(),
  deflate: () => zlib.createInflate(),
  br: () => zlib.createBrotliDecompress()
}

/**
 * @param {object} [deps]
 * @param {Function} [deps.lookup] - dns.lookup-compatible resolver
 * @param {Function} [deps.isAllowedAddress] - (ip) => boolean; default: public addresses only
 * @param {boolean} [deps.defaultPortsOnly] - false lets a URL name a port (tests against a loopback server)
 */
function createSafeFetch ({ lookup = dns.lookup, isAllowedAddress = (ip) => !isPrivateHost(ip), defaultPortsOnly = true } = {}) {
  // The URL as a request target, or a SafeFetchError saying why it is refused
  const checkUrl = (raw) => {
    const url = typeof raw === 'string' && URL.canParse(raw) ? new URL(raw) : (raw instanceof URL ? raw : null)
    if (!url) fail('invalid-url', 'Not a valid URL')
    if (url.protocol !== 'http:' && url.protocol !== 'https:') fail('invalid-url', 'Only http and https URLs can be fetched')
    if (url.username || url.password) fail('invalid-url', 'A URL with a user name or password is not fetched')
    if (defaultPortsOnly && url.port !== '') fail('refused', 'Only the default http and https ports can be fetched')
    const host = url.hostname.replace(/^\[|\]$/g, '')
    if (net.isIP(host) ? !isAllowedAddress(host) : isPrivateHost(host)) fail('refused', 'That host is not a public address')
    url.hash = ''
    return url
  }

  // dns.lookup for the connection: every resolved address must be allowed, or the connection fails
  const checkedLookup = (hostname, options, callback) => {
    const opts = typeof options === 'object' && options !== null ? options : { family: options }
    lookup(hostname, { ...opts, all: true }, (err, addresses) => {
      if (err) return callback(err)
      const list = Array.isArray(addresses) ? addresses : []
      if (!list.length) return callback(new SafeFetchError('network', 'The host has no address'))
      if (list.some(a => !isAllowedAddress(a.address))) {
        return callback(new SafeFetchError('refused', 'That host resolves to an address that is not public'))
      }
      return opts.all ? callback(null, list) : callback(null, list[0].address, list[0].family)
    })
  }

  // One request; resolves the response (not yet read)
  const send = (url, headers, signal) => new Promise((resolve, reject) => {
    const transport = url.protocol === 'https:' ? https : http
    const req = transport.request(url, { method: 'GET', headers, lookup: checkedLookup, signal, agent: false }, resolve)
    req.on('error', reject)
    req.end()
  })

  // The decoded body, at most maxBytes, or a too-large / unsupported-encoding rejection
  const readBody = (res, maxBytes) => new Promise((resolve, reject) => {
    const declared = Number(res.headers['content-length'])
    const encoding = String(res.headers['content-encoding'] || 'identity').trim().toLowerCase()
    if (encoding === 'identity' && declared > maxBytes) {
      res.destroy()
      return reject(new SafeFetchError('too-large', `The page is larger than ${maxBytes} bytes`))
    }
    let stream = res
    if (encoding !== 'identity' && encoding !== '') {
      const decoder = DECODERS[encoding]
      if (!decoder) {
        res.destroy()
        return reject(new SafeFetchError('unsupported-encoding', `Unsupported content encoding: ${encoding.slice(0, 40)}`))
      }
      stream = res.pipe(decoder())
      res.on('error', err => stream.destroy(err))
    }
    const chunks = []
    let size = 0
    stream.on('data', chunk => {
      size += chunk.length
      if (size > maxBytes) {
        stream.destroy()
        res.destroy()
        reject(new SafeFetchError('too-large', `The page is larger than ${maxBytes} bytes`))
        return
      }
      chunks.push(chunk)
    })
    stream.on('error', err => reject(err))
    stream.on('end', () => resolve(Buffer.concat(chunks)))
  })

  /**
   * GET `rawUrl`. Resolves { ok, status, url (after redirects), contentType, etag, lastModified, body (Buffer) }.
   * `redirectHosts` holds redirects to those host names (`*.example.org` for any subdomain of example.org); a
   * redirect elsewhere fails with `redirect-refused`. Without it any public host may be redirected to.
   * @param {string} rawUrl
   * @param {{ headers?: object, maxBytes?: number, timeoutMs?: number, signal?: AbortSignal, redirectHosts?: string[] }} [options]
   */
  const safeFetch = async (rawUrl, { headers = {}, maxBytes = DEFAULT_MAX_BYTES, timeoutMs = DEFAULT_TIMEOUT_MS, signal, redirectHosts = null } = {}) => {
    let url = checkUrl(rawUrl)
    const deadline = AbortSignal.timeout(timeoutMs)
    const combined = signal ? AbortSignal.any([deadline, signal]) : deadline
    const requestHeaders = { 'accept-encoding': 'gzip, deflate, br', ...headers }

    const run = async () => {
      for (let hop = 0; ; hop++) {
        const res = await send(url, requestHeaders, combined)
        const { statusCode: status = 0 } = res
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume()
          if (hop >= MAX_REDIRECTS) fail('too-many-redirects', `More than ${MAX_REDIRECTS} redirects`)
          const next = URL.canParse(res.headers.location, url) ? new URL(res.headers.location, url) : null
          if (!next) fail('invalid-url', 'The page redirected to an invalid URL')
          if (redirectHosts && !hostMatches(next.hostname, redirectHosts)) {
            fail('redirect-refused', `The page redirected to another site (${next.hostname.slice(0, 100)})`)
          }
          url = checkUrl(next)
          continue
        }
        const body = await readBody(res, maxBytes)
        return {
          ok: status >= 200 && status < 300,
          status,
          url: url.href,
          contentType: String(res.headers['content-type'] || ''),
          etag: res.headers.etag || null,
          lastModified: res.headers['last-modified'] || null,
          body
        }
      }
    }

    return run().catch(err => {
      if (err instanceof SafeFetchError) throw err
      if (err?.cause instanceof SafeFetchError) throw err.cause
      if (deadline.aborted) throw new SafeFetchError('timeout', `No complete answer within ${timeoutMs} ms`)
      if (signal?.aborted) throw new SafeFetchError('aborted', 'The fetch was cancelled')
      throw new SafeFetchError('network', `The page could not be fetched (${err?.code || err?.name || 'error'})`)
    })
  }

  return { safeFetch, checkUrl }
}

// True when `hostname` is one of `hosts`, or a subdomain of a `*.`-prefixed entry (case ignored)
function hostMatches (hostname, hosts) {
  const host = hostname.toLowerCase()
  return hosts.some((entry) => {
    const h = String(entry).toLowerCase()
    return h.startsWith('*.') ? host.endsWith(h.slice(1)) && host.length > h.length - 1 : host === h
  })
}

module.exports = { createSafeFetch, SafeFetchError, DEFAULT_MAX_BYTES, DEFAULT_TIMEOUT_MS, MAX_REDIRECTS }
