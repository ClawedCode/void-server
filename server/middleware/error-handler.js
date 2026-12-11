// Last-resort Express error handler: thrown errors and next(err) become { success: false, error }.
// 500s hide the message; other statuses (HttpError) show it, scrubbed of secrets (server/lib/scrub.js).
const { scrub } = require('../lib/scrub')

const errorHandler = (err, req, res, _next) => {
  const status = err?.statusCode || err?.status || 500
  console.error(`❌ Unhandled route error [${req.method} ${req.path}]: ${scrub(String(err?.message ?? err))}`)
  if (res.headersSent) return
  res.status(status).json({
    success: false,
    error: status === 500 ? 'Internal server error' : scrub(String(err?.message ?? err)),
    ...(status !== 500 && typeof err?.kind === 'string' && { kind: err.kind }) // AI error kind (services/ai/errors.js)
  })
}

module.exports = { errorHandler }
