// Outbound HTTP for image generation adapters: the caller's AbortSignal, a byte cap on every response, the shared
// request log lines (server/lib/http-client.js) and one mapping from failures to ImagegenError kinds:
//   auth (401/403), rate-limit (429), upstream (5xx or a backend-reported failure), rejected (other 4xx),
//   timeout, aborted, network (unreachable), bad-response (not JSON, not an image, too large).
// Messages are scrubbed of registered secrets and never include a credential or an auth failure's response body.
const { HttpError } = require('../../lib/http-error')
const { scrub } = require('../../lib/scrub')
const { logRequest, logResponse } = require('../../lib/http-client')
const { sniffImageType } = require('../ai/images')

const MAX_DETAIL = 200
const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp']
const MAX_IMAGE_BYTES = 25 * 1024 * 1024
// A JSON reply may carry up to four base64 images.
const MAX_JSON_BYTES = 4 * Math.ceil((MAX_IMAGE_BYTES * 4) / 3) + 1024 * 1024

class ImagegenError extends HttpError {
  constructor(kind, message, status = kind === 'timeout' ? 504 : 502) {
    super(status, scrub(message))
    this.name = 'ImagegenError'
    this.kind = kind
  }
}

const clip = (text) => {
  const flat = String(text ?? '').replace(/\s+/g, ' ').trim()
  return flat.length > MAX_DETAIL ? `${flat.slice(0, MAX_DETAIL)}…` : flat
}

// A short reason from an error body: { error: { message } }, { error: '...' }, { detail }, { message } or the text.
const detailOf = (text) => {
  let body = null
  try {
    body = JSON.parse(text)
  } catch {
    return clip(text)
  }
  const reason = body?.error?.message || body?.error || body?.detail || body?.message || body?.errors
  return clip(typeof reason === 'string' ? reason : JSON.stringify(reason ?? body))
}

const statusError = (label, status, text) => {
  if (status === 401 || status === 403) return new ImagegenError('auth', `${label} rejected the API key or credentials (HTTP ${status})`)
  const detail = detailOf(text)
  const suffix = detail ? `: ${detail}` : ''
  if (status === 429) return new ImagegenError('rate-limit', `${label} hit a rate limit (HTTP 429); try again later${suffix}`)
  if (status >= 500) return new ImagegenError('upstream', `${label} failed (HTTP ${status})${suffix}`)
  return new ImagegenError('rejected', `${label} rejected the request (HTTP ${status})${suffix}`)
}

// A thrown fetch/read error -> ImagegenError, decided by the signal (fetch's own error varies across Node versions).
const transportError = (label, url, signal, err) => {
  if (err instanceof ImagegenError) return err
  if (signal?.aborted) {
    return signal.reason?.name === 'TimeoutError'
      ? new ImagegenError('timeout', `${label} timed out`)
      : new ImagegenError('aborted', `${label} request was cancelled`)
  }
  return new ImagegenError('network', `${label} is unreachable at ${new URL(url).origin} (${err?.cause?.code || err?.code || err?.message || 'fetch failed'})`)
}

// The body as a Buffer, refusing to read past maxBytes.
const readCapped = async (res, label, maxBytes) => {
  const declared = Number(res.headers.get('content-length'))
  const tooLarge = () => new ImagegenError('bad-response', `${label} sent a response larger than ${Math.round(maxBytes / (1024 * 1024))} MiB`)
  if (declared > maxBytes) {
    await res.body?.cancel()
    throw tooLarge()
  }
  const chunks = []
  let total = 0
  for await (const chunk of res.body ?? []) {
    total += chunk.length
    if (total > maxBytes) throw tooLarge()
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

/**
 * One request. Resolves the body (parsed JSON, or a Buffer with { binary: true }); rejects with an ImagegenError.
 * @param {string} url
 * @param {object} options { label, signal, method, headers, json (a body to send as JSON), binary, maxBytes }
 */
const request = async (url, { label, signal, method = 'GET', headers = {}, json, binary = false, maxBytes } = {}) => {
  const started = Date.now()
  logRequest(method, url)
  const init = { method, signal, headers: { ...headers, ...(json !== undefined && { 'content-type': 'application/json' }) } }
  if (json !== undefined) init.body = JSON.stringify(json)
  const fail = (err) => {
    const mapped = transportError(label, url, signal, err)
    logResponse(method, url, 0, Date.now() - started, mapped)
    throw mapped
  }
  const res = await fetch(url, init).catch(fail)
  const body = await readCapped(res, label, maxBytes ?? (binary ? MAX_IMAGE_BYTES : MAX_JSON_BYTES)).catch(fail)
  logResponse(method, url, res.status, Date.now() - started)
  if (!res.ok) throw statusError(label, res.status, body.toString('utf8'))
  if (binary) return body
  try {
    return JSON.parse(body.toString('utf8'))
  } catch {
    throw new ImagegenError('bad-response', `${label} sent a reply that is not JSON`)
  }
}

// Bytes -> { buffer, mime } for PNG, JPEG or WebP; anything else is a bad response.
const imageFrom = (buffer, label) => {
  const mime = sniffImageType(buffer)
  if (!IMAGE_TYPES.includes(mime)) throw new ImagegenError('bad-response', `${label} returned data that is not a PNG, JPEG or WebP image`)
  if (buffer.length > MAX_IMAGE_BYTES) throw new ImagegenError('bad-response', `${label} returned an image larger than 25 MiB`)
  return { buffer, mime }
}

const imageFromBase64 = (text, label) => {
  if (typeof text !== 'string' || !text) throw new ImagegenError('bad-response', `${label} returned an empty image`)
  return imageFrom(Buffer.from(text.replace(/^data:[^;,]*;base64,/i, ''), 'base64'), label)
}

// An operator-supplied base URL: http or https only, no credentials, no query or fragment; returned without a trailing slash.
const normalizeBaseUrl = (value) => {
  if (typeof value !== 'string' || !value.trim()) throw new HttpError(400, 'Set a base URL (http:// or https://)')
  let url
  try {
    url = new URL(value.trim())
  } catch {
    throw new HttpError(400, 'The base URL is not a valid URL')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new HttpError(400, 'The base URL must start with http:// or https://')
  if (url.username || url.password) throw new HttpError(400, 'The base URL must not contain a user name or password')
  if (url.search || url.hash) throw new HttpError(400, 'The base URL must not contain a query or fragment')
  return `${url.origin}${url.pathname}`.replace(/\/+$/, '')
}

module.exports = { ImagegenError, request, transportError, imageFrom, imageFromBase64, normalizeBaseUrl, MAX_IMAGE_BYTES, IMAGE_TYPES }
