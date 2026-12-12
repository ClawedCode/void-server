// The one Express error path: a sync throw, next(err) and a rejected async handler (forwarded by lib/async-routes.js,
// loaded here so any app or router using this handler gets it) all end up here as { success: false, error }.
// - An error with a status (HttpError, body-parser) keeps it and shows its message; anything else is a 500.
// - A 500 says 'Internal server error', unless the handler was made with showUnexpected (verboseErrorHandler).
// - A corrupt ai-providers.json (code CONFIG_CORRUPT) keeps its code and message, so the client can say what to fix.
// - Every message shown or logged is scrubbed of secrets (lib/scrub.js) and the home directory.
// - A response that already started (an SSE stream) is ended instead of left hanging.
// The log line names the request id (middleware/request-id.js) so it matches the X-Request-Id header.
// A router that needs more mounts its own createErrorHandler({ ... }) last (see the options below), never a
// handwritten one, so it keeps all of the above.
require('../lib/async-routes')
const { scrub } = require('../lib/scrub')
const { redactHome } = require('../services/ai/jobs')

const safeMessage = (err) => scrub(redactHome(String(err?.message ?? err)))

const statusOf = (err, statusByCode) => {
  const status = Number(err?.statusCode || err?.status || statusByCode[err?.code])
  return Number.isInteger(status) && status >= 400 && status <= 599 ? status : 500
}

// Options:
// - showUnexpected: every 500 shows its scrubbed message.
// - fallback: the message a hidden 500 shows instead of 'Internal server error'.
// - statusByCode: a status for an error without one, by err.code (e.g. { MEDIA_DECODE_FAILED: 422 }).
// - expose(err): true for a 500 that shows its scrubbed message (e.g. an HttpError(500) the route threw on purpose).
// - fields(err): extra body fields (e.g. a code error's line and column).
const createErrorHandler = ({
  showUnexpected = false,
  fallback = 'Internal server error',
  statusByCode = {},
  expose = () => false,
  fields = () => ({})
} = {}) => (err, req, res, _next) => {
  const status = statusOf(err, statusByCode)
  const message = safeMessage(err)
  const id = req.id ? ` (request ${req.id})` : ''
  console.error(`❌ Unhandled route error [${req.method} ${req.baseUrl ?? ''}${req.path}]${id}: ${message}`)
  if (res.headersSent) {
    if (!res.writableEnded) res.end()
    return
  }
  const corrupt = err?.code === 'CONFIG_CORRUPT'
  res.status(status).json({
    success: false,
    ...(corrupt && { code: 'CONFIG_CORRUPT' }),
    error: status !== 500 || showUnexpected || corrupt || expose(err) ? message : fallback,
    ...(status !== 500 && typeof err?.kind === 'string' && { kind: err.kind }), // AI error kind (services/ai/errors.js)
    ...fields(err)
  })
}

const errorHandler = createErrorHandler()

// For routes whose pages show why an action failed (AI settings, chat, prompt runs, owner login and password, the
// audit log, backup snapshots): an unexpected error keeps its scrubbed message instead of a generic one. Mount it
// at the end of the router (or on those paths) so it only answers for its own routes.
const verboseErrorHandler = createErrorHandler({ showUnexpected: true })

module.exports = { createErrorHandler, errorHandler, verboseErrorHandler }
