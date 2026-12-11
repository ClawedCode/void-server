// Browser error reports (owner only, like every /api route; owner-gate covers it and the router checks again).
//   POST /api/client-errors   { message, stack?, source?, line?, col?, url?, userAgent?, time? } -> 202
//   GET  /api/client-errors   recent reports grouped by fingerprint (Logs → Browser)
// The client sends with fetch + keepalive and its owner credential. A navigator.sendBeacon request
// cannot carry the Authorization header, so it gets 401 here like any unauthenticated request.
const express = require('express')
const rateLimit = require('express-rate-limit')
const { requireOwner } = require('../middleware/require-owner')
const { asyncRoute } = require('../lib/http-error')
const { createClientErrorLog } = require('../services/client-errors')

const MAX_BODY_BYTES = 16 * 1024
const INTEGER = /^\d{1,4}$/

const createClientErrorRoutes = ({
  clientErrors = createClientErrorLog(),
  rateLimit: { windowMs = 60_000, limit = 60 } = {},
  maxBodyBytes = MAX_BODY_BYTES
} = {}) => {
  const router = express.Router()
  router.use(requireOwner)

  const limiter = rateLimit({
    windowMs,
    limit,
    standardHeaders: true,
    legacyHeaders: false,
    validate: { xForwardedForHeader: false },
    handler: (req, res) => res.status(429).json({ success: false, error: 'Too many error reports; try again in a minute' })
  })

  // The app-wide JSON parser accepts up to 100 kB; reports get a tighter cap. Content-Length covers
  // ordinary requests, the parsed size covers chunked ones.
  const sizeCap = (req, res, next) => {
    const declared = Number(req.headers['content-length'])
    const parsed = req.body === undefined ? 0 : Buffer.byteLength(JSON.stringify(req.body))
    if (declared > maxBodyBytes || parsed > maxBodyBytes) {
      return res.status(413).json({ success: false, error: `Report too large (max ${maxBodyBytes} bytes)` })
    }
    next()
  }

  router.post('/', limiter, sizeCap, asyncRoute(async (req, res) => {
    const result = await clientErrors.record(req.body)
    res.status(202).json({ success: true, ...result })
  }))

  router.get('/', asyncRoute(async (req, res) => {
    const { limit } = req.query
    if (limit !== undefined && (!INTEGER.test(String(limit)) || Number(limit) < 1)) {
      return res.status(400).json({ success: false, error: 'limit must be a positive integer' })
    }
    res.json({ success: true, ...(await clientErrors.list(limit === undefined ? {} : { limit: Number(limit) })) })
  }))

  // HttpError status (400) passes through; anything else is a 500 without internals.
  router.use((err, req, res, _next) => {
    const status = err.status || 500
    if (status === 500) console.log(`❌ ${req.method} /api/client-errors failed: ${err.message}`)
    res.status(status).json({ success: false, error: status === 500 ? 'Could not record the error report' : err.message })
  })

  return router
}

module.exports = { createClientErrorRoutes }
