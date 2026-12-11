// Mounted only when startup migrations failed. Data APIs answer 503 so nothing reads or writes data
// in a half-migrated layout (a service creating fresh defaults would hide data a migration has not
// moved yet). Owner sign-in, PM2 logs and restart, and version/update stay up so the owner can see
// what went wrong and recover from the browser; pages and /health are not API paths.
const { isApiPath } = require('./owner-gate')

const STILL_AVAILABLE = [/^\/api\/owner(\/|$)/, /^\/api\/pm2(\/|$)/, /^\/api\/version(\/|$)/]

const createDegradedGate = (reason) => (req, res, next) => {
  const p = req.path.toLowerCase()
  if (!isApiPath(p) || STILL_AVAILABLE.some(pattern => pattern.test(p))) return next()
  res.status(503).json({
    success: false,
    degraded: true,
    error: `Data migrations did not complete (${reason}), so the server is in degraded mode. See the server log, fix the cause, run "npm run migrations", then restart.`
  })
}

module.exports = { createDegradedGate }
