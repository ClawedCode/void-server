// The `web` plugin capability (ctx.services.web): fetch a public web page as text, through the SSRF-safe fetch
// (server/lib/safe-fetch.js).
//
//   fetch(url, { accept, maxBytes, timeoutMs, signal, redirectHosts, secretUrl }) -> { ok, status, url, contentType, etag, lastModified, text }
//
// Only GET, only public http(s) addresses on the default ports (checked again after DNS and on every redirect),
// only text answers (text/*, JSON, XML, XHTML), at most 5 MiB (2 MiB by default) within 30 s (15 s by default). The
// request carries a User-Agent naming void-server and the plugin, and no cookies or credentials: a plugin cannot
// add headers beyond `accept`. Each plugin may make 60 fetches a minute, 4 at a time. Errors are HttpErrors with
// the fetch's `code` (invalid-url 400, refused 403, redirect-refused 403 (a redirect to a host outside
// `redirectHosts`), too-large 413, unsupported-type 415, rate-limited 429,
// timeout 504, anything else 502). An HTTP error status is not an error: `ok` is false and `status` says which.
// `secretUrl: true` marks an address that is itself a secret (a calendar feed with a token in it): the request log
// line names only its host.
const { HttpError } = require('../../lib/http-error')
const { createSafeFetch, SafeFetchError } = require('../../lib/safe-fetch')
const { logResponse } = require('../../lib/http-client')

const DEFAULT_MAX_BYTES = 2 * 1024 * 1024
const MAX_BYTES = 5 * 1024 * 1024
const DEFAULT_TIMEOUT_MS = 15_000
const MIN_TIMEOUT_MS = 1_000
const MAX_TIMEOUT_MS = 30_000
const PER_MINUTE = 60
const IN_FLIGHT = 4
const DEFAULT_ACCEPT = 'text/html, application/xhtml+xml, text/plain;q=0.9, */*;q=0.1'
const PROJECT_URL = 'https://github.com/ClawedCode/void-server'

const STATUS_BY_CODE = { 'invalid-url': 400, refused: 403, 'redirect-refused': 403, 'too-large': 413, timeout: 504 }
// A redirectHosts entry: a host name with at least one dot (optionally *. for its subdomains), or an IPv6 literal
const HOST_ENTRY = /^(?:\*\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)+$|^\[[0-9a-f:.]+\]$/i

// Answers a plugin may read as text
const isTextType = (contentType) => {
  const type = contentType.split(';')[0].trim().toLowerCase()
  return type.startsWith('text/') || /^application\/(?:[\w.+-]+\+)?(?:json|xml)$/.test(type) || type === 'application/xhtml+xml'
}

const charsetOf = (contentType) => /charset\s*=\s*"?([\w.:-]{1,40})/i.exec(contentType)?.[1]?.toLowerCase() || 'utf-8'

// A decoder for the declared charset; utf-8 when Node does not know the label
const decoderFor = (charset) => {
  try {
    return new TextDecoder(charset)
  } catch {
    return new TextDecoder('utf-8')
  }
}

const intIn = (value, fallback, min, max, name) => {
  if (value === undefined) return fallback
  if (!Number.isInteger(value) || value < min || value > max) throw new HttpError(400, `web.fetch: ${name} must be a whole number from ${min} to ${max}`)
  return value
}

/**
 * @param {string} pluginName
 * @param {{ safeFetch?: Function, version?: string, log?: Function, now?: () => number }} [deps]
 */
function createPluginWeb (pluginName, { safeFetch = createSafeFetch().safeFetch, version = '', log = logResponse, now = Date.now } = {}) {
  const shortName = pluginName.replace(/^void-plugin-/, '')
  const userAgent = `void-server${version ? `/${version}` : ''} (${shortName} plugin; +${PROJECT_URL})`
  let window = { start: 0, count: 0 }
  let inFlight = 0

  const take = () => {
    const t = now()
    if (t - window.start >= 60_000) window = { start: t, count: 0 }
    if (window.count >= PER_MINUTE) throw Object.assign(new HttpError(429, `web.fetch: at most ${PER_MINUTE} fetches a minute`), { code: 'rate-limited' })
    if (inFlight >= IN_FLIGHT) throw Object.assign(new HttpError(429, `web.fetch: at most ${IN_FLIGHT} fetches at a time`), { code: 'rate-limited' })
    window.count++
  }

  const fetchText = async (url, { accept = DEFAULT_ACCEPT, maxBytes, timeoutMs, signal, redirectHosts, secretUrl = false } = {}) => {
    if (typeof url !== 'string' || url.length > 2048) throw Object.assign(new HttpError(400, 'web.fetch: url must be text of at most 2048 characters'), { code: 'invalid-url' })
    if (typeof accept !== 'string' || accept.length > 200 || /[\r\n]/.test(accept)) throw new HttpError(400, 'web.fetch: accept must be one header value of at most 200 characters')
    const limits = {
      maxBytes: intIn(maxBytes, DEFAULT_MAX_BYTES, 1, MAX_BYTES, 'maxBytes'),
      timeoutMs: intIn(timeoutMs, DEFAULT_TIMEOUT_MS, MIN_TIMEOUT_MS, MAX_TIMEOUT_MS, 'timeoutMs')
    }
    if (redirectHosts !== undefined && (!Array.isArray(redirectHosts) || !redirectHosts.length || redirectHosts.length > 10 ||
      !redirectHosts.every(h => typeof h === 'string' && h.length <= 253 && HOST_ENTRY.test(h)))) {
      throw new HttpError(400, 'web.fetch: redirectHosts must be 1-10 host names, each optionally starting with *.')
    }
    take()
    inFlight++
    const started = now()
    const result = await safeFetch(url, { ...limits, signal, ...(redirectHosts && { redirectHosts }), headers: { 'user-agent': userAgent, accept } })
      .catch(err => {
        if (!(err instanceof SafeFetchError)) throw err
        throw Object.assign(new HttpError(STATUS_BY_CODE[err.code] || 502, err.message), { code: err.code })
      })
      .finally(() => { inFlight-- })
    log('GET', secretUrl ? `${new URL(result.url).origin}/` : result.url, result.status, now() - started)
    if (result.ok && !isTextType(result.contentType)) {
      throw Object.assign(new HttpError(415, `Not a text page (${result.contentType.split(';')[0].slice(0, 60) || 'no content type'})`), { code: 'unsupported-type' })
    }
    const { body, ...meta } = result
    return { ...meta, text: decoderFor(charsetOf(result.contentType)).decode(body) }
  }

  return { fetch: fetchText, userAgent }
}

module.exports = { createPluginWeb, isTextType, DEFAULT_MAX_BYTES, MAX_BYTES, PER_MINUTE, IN_FLIGHT }
