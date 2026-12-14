// Outbound HTTP to another federation server. One request function: the endpoint check, the timeout,
// no redirects (a redirect would send the request on to an address nothing has checked), the status
// and JSON check, and a cap on how much of an answer is read. It never rejects.
'use strict'

const DEFAULT_TIMEOUT_MS = 10000
const DEFAULT_MAX_BYTES = 5 * 1024 * 1024

/** Thrown by readCapped when a response body passes its byte cap. */
class BodyTooLargeError extends Error {
  constructor(maxBytes) {
    super(`larger than ${maxBytes} bytes`)
    this.name = 'BodyTooLargeError'
    this.maxBytes = maxBytes
  }
}

/**
 * A response body as a Buffer, refusing to read past maxBytes: a declared content-length over the cap
 * is refused without reading, otherwise the read stops (and the stream is cancelled) at the first byte
 * over it. Rejects with BodyTooLargeError; any other stream error (an abort, a reset) rejects as it is.
 * @param {{ headers?: Headers, body?: AsyncIterable }} response - a fetch Response (or a body with headers)
 * @param {number} maxBytes
 */
const readCapped = async (response, maxBytes) => {
  if (Number(response.headers?.get('content-length')) > maxBytes) {
    await response.body?.cancel?.()
    throw new BodyTooLargeError(maxBytes)
  }
  const chunks = []
  let size = 0
  for await (const chunk of response.body || []) {
    size += chunk.length
    if (size > maxBytes) throw new BodyTooLargeError(maxBytes) // leaving the loop cancels the stream
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

/** readCapped as UTF-8 text, or null (rather than a rejection) when the body is over the cap. */
const readCappedText = (response, maxBytes) => readCapped(response, maxBytes)
  .then(buffer => buffer.toString('utf8'), err => (err instanceof BodyTooLargeError ? null : Promise.reject(err)))

/** JSON from another server: { value } when it parses, null when it does not (so a literal `null` is told apart). */
const parseJson = (text) => {
  try {
    return { value: JSON.parse(text) }
  } catch {
    return null
  }
}

async function send(origin, path, { body, headers, timeout, maxBytes, json, raw }) {
  const hasBody = body !== undefined
  const response = await fetch(`${origin}${path}`, {
    method: hasBody ? 'POST' : 'GET',
    headers: { ...(hasBody && { 'Content-Type': 'application/json' }), ...headers },
    ...(hasBody && { body: JSON.stringify(body) }),
    redirect: 'manual',
    signal: AbortSignal.timeout(timeout)
  })
  const { status } = response

  if (status >= 300 && status < 400) {
    await response.body?.cancel()
    return { ok: false, status, error: `HTTP ${status}: redirects are not followed` }
  }
  if (response.ok && raw) {
    const bytes = await readCapped(response, maxBytes).catch(err => (err instanceof BodyTooLargeError ? null : Promise.reject(err)))
    return bytes ? { ok: true, status, bytes } : { ok: false, status, error: `Answer is larger than ${maxBytes} bytes` }
  }
  if (response.ok && !json) {
    await response.body?.cancel()
    return { ok: true, status }
  }

  const text = await readCappedText(response, maxBytes)
  if (!response.ok) {
    return { ok: false, status, error: `HTTP ${status}${response.statusText ? ` ${response.statusText}` : ''}`, text: text || '' }
  }
  if (text === null) return { ok: false, status, error: `Answer is larger than ${maxBytes} bytes` }

  const parsed = parseJson(text)
  return parsed ? { ok: true, status, data: parsed.value } : { ok: false, status, error: 'Answer is not JSON' }
}

/**
 * One request to `path` on the server whose endpoint check gave `target` ({ ok, origin } or
 * { ok: false, reason }, see validateEndpoint). Never rejects.
 * Resolves { ok: true, status, data } for a 2xx answer that is JSON within the size cap (with `raw`,
 * { ok: true, status, bytes } for any 2xx answer within the cap), otherwise { ok: false, status, error }
 * (status 0 when the request was refused, the server was not reached or it timed out), with the
 * answer's `text` when it was an HTTP error.
 * @param {{ok: boolean, origin?: string, reason?: string}} target
 * @param {string} path - Path to request, starting with '/'
 * @param {object} [options]
 * @param {*} [options.body] - Sent as JSON in a POST; without it the request is a GET
 * @param {object} [options.headers] - Extra headers
 * @param {number} [options.timeout] - Milliseconds for the whole exchange (default 10 s)
 * @param {number} [options.maxBytes] - Largest answer to read (default 5 MiB)
 * @param {boolean} [options.json] - false when only reachability matters: any 2xx is ok, the body is not read
 * @param {boolean} [options.raw] - true for the answer's bytes (a Buffer), read up to maxBytes and not parsed
 */
function requestChecked(target, path, options = {}) {
  if (!target.ok) return Promise.resolve({ ok: false, status: 0, error: `Request refused: ${target.reason}` })

  const { timeout = DEFAULT_TIMEOUT_MS, maxBytes = DEFAULT_MAX_BYTES, json = true } = options
  return send(target.origin, path, { ...options, timeout, maxBytes, json })
    .catch(err => ({ ok: false, status: 0, error: err.message }))
}

module.exports = {
  DEFAULT_TIMEOUT_MS,
  DEFAULT_MAX_BYTES,
  BodyTooLargeError,
  readCapped,
  readCappedText,
  parseJson,
  requestChecked
}
