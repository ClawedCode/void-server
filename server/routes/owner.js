// Owner key routes: loopback key fetch, key verification (unlock screen), rotation and status.
const express = require('express')
const rateLimit = require('express-rate-limit')
const ownerKey = require('../services/owner-key-service')
const { requireOwner, isOwner, isLoopback } = require('../middleware/require-owner')
const { revokeOwnerSockets } = require('../utils/broadcast')

const router = express.Router()

const verifyLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res) => {
    console.log(`⚠️ Owner key verify rate limit exceeded for ${req.ip}`)
    res.status(429).json({ success: false, error: 'Too many attempts. Try again in a minute.' })
  }
})

router.get('/key', (req, res) => {
  if (!isLoopback(req)) {
    return res.status(403).json({ success: false, error: 'Owner key is only available from this machine' })
  }
  res.json({ key: ownerKey.getKey() })
})

router.post('/verify', verifyLimiter, (req, res) => {
  res.json({ valid: ownerKey.verifyKey(req.body?.key) })
})

router.post('/rotate', requireOwner, (req, res) => {
  const key = ownerKey.rotateKey()
  revokeOwnerSockets()
  console.log('🔑 Owner key rotated')
  res.json({ key })
})

router.get('/status', (req, res) => {
  res.json({ owner: isOwner(req) })
})

module.exports = router
