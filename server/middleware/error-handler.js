// The one Express error path: a sync throw, next(err) and a rejected async handler (forwarded by lib/async-routes.js,
// loaded here so any app or router using this handler gets it) all end up here as { success: false, error }.
// - An error with a status (HttpError, body-parser) keeps it and shows its message; anything else is a 500.
// - A 500 says 'Internal server error', unless the handler was made with showUnexpected (verboseErrorHandler).
// - A corrupt ai-providers.json (code CONFIG_CORRUPT) keeps its code and message, so the client can say what to fix.
// - Every message shown or logged is scrubbed of secrets (lib/scrub.js) and the home directory.
// - A response that already started (an SSE stream) is ended instead of left hanging.
// The log line names the request id (middleware/request-id.js) so it matches the X-Request-Id header.
require('../lib/async-routes')
const { scrub } = require('../lib/scrub')
const { redactHome } = require('../services/ai/jobs')

const safeMessage = (err) => scrub(redactHome(String(err?.message ?? err)))

const statusOf = (err) => {
  const status = Number(err?.statusCode || err?.status)
  return Number.isInteger(status) && status >= 400 && status <= 599 ? status : 500
}

const createErrorHandler = ({ showUnexpected = false } = {}) => (err, req, res, _next) => {
  const status = statusOf(err)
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
    error: status !== 500 || showUnexpected || corrupt ? message : 'Internal server error',
    ...(status !== 500 && typeof err?.kind === 'string' && { kind: err.kind }) // AI error kind (services/ai/errors.js)
  })
}

const errorHandler = createErrorHandler()

// For routes whose pages show why an action failed (AI settings, chat, prompt runs, owner login and password, the
// audit log, backup snapshots): an unexpected error keeps its scrubbed message instead of a generic one. Mount it
// at the end of the router (or on those paths) so it only answers for its own routes.
const verboseErrorHandler = createErrorHandler({ showUnexpected: true })

module.exports = { errorHandler, verboseErrorHandler }
