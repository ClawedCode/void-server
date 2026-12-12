// Owner key routes: loopback key fetch, key verification (unlock screen), rotation and status.
const express = require('express')
const rateLimit = require('express-rate-limit')
const ownerKey = require('../services/owner-key-service')
const ownerPassword = require('../services/owner-password-service')
const { requireOwner, isOwner, isKeyHolder, ownerSession } = require('../middleware/require-owner')
const { isLocalClient } = require('../middleware/locality')
const { revokeOwnerSockets, revokeSessionSockets } = require('../utils/broadcast')
const { verboseErrorHandler } = require('../middleware/error-handler')
const audit = require('../services/audit-log')

const router = express.Router()
// Audit entries name the caller as they were when the request arrived (rotation and sign-out end credentials).
router.use(audit.captureActor)

const verifyLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  // Without TRUST_PROXY the limiter keys on the peer address on purpose: clients behind a
  // same-host proxy (Vite dev sends X-Forwarded-For) share one bucket, the conservative choice.
  validate: { xForwardedForHeader: false },
  handler: (req, res) => {
    console.log(`⚠️ Owner key verify rate limit exceeded for ${req.ip}`)
    res.status(429).json({ success: false, error: 'Too many attempts. Try again in a minute.' })
  }
})

// Auto-unlock for a browser on this machine: loopback client (no non-loopback proxied client), a loopback
// Host header (DNS rebinding) and, when sent, a loopback Origin and a same-origin (or none) Sec-Fetch-Site.
router.get('/key', (req, res) => {
  if (!isLocalClient(req)) {
    return res.status(403).json({ success: false, error: 'Owner key is only available from this machine' })
  }
  res.json({ key: ownerKey.getKey() })
})

router.post('/verify', verifyLimiter, (req, res) => {
  res.json({ valid: ownerKey.verifyKey(req.body?.key) })
})

// Only the key holder may rotate: a password session must never be able to obtain the root key.
router.post('/rotate', requireOwner, (req, res) => {
  if (!isKeyHolder(req)) {
    return res.status(403).json({ success: false, error: 'Rotating the owner key requires the owner key itself' })
  }
  const key = ownerKey.rotateKey()
  revokeOwnerSockets(socket => !socket.data.sessionId)
  audit.record(req, 'owner.key.rotate')
  console.log('🔑 Owner key rotated')
  res.json({ key })
})

router.get('/status', (req, res) => {
  res.json({ owner: isOwner(req), passwordSet: ownerPassword.isPasswordSet() })
})

// ---- Owner password: lets other devices on the network sign in as the owner ----

const loginLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  validate: { xForwardedForHeader: false },
  handler: (req, res) => {
    console.log(`⚠️ Owner password login rate limit exceeded for ${req.ip}`)
    res.status(429).json({ success: false, error: 'Too many attempts. Try again in a minute.' })
  }
})

// Short human label for the sessions list, e.g. "iPhone · Safari".
const deviceLabel = (ua = '') => {
  const device = [[/iPhone/, 'iPhone'], [/iPad/, 'iPad'], [/Android/, 'Android'], [/Macintosh|Mac OS X/, 'Mac'],
    [/Windows/, 'Windows'], [/CrOS/, 'ChromeOS'], [/Linux/, 'Linux']].find(([re]) => re.test(ua))?.[1]
  const browser = [[/Edg\//, 'Edge'], [/Firefox\//, 'Firefox'], [/Chrome\//, 'Chrome'], [/Safari\//, 'Safari']]
    .find(([re]) => re.test(ua))?.[1]
  return [device, browser].filter(Boolean).join(' · ') || 'Unknown device'
}

const passwordField = (value) => (typeof value === 'string' ? value : '')

router.post('/login', loginLimiter, async (req, res) => {
  if (!ownerPassword.isPasswordSet()) {
    return res.status(409).json({ success: false, error: 'No owner password is set. Set one in Settings on the server machine.' })
  }
  if (!await ownerPassword.verifyPassword(passwordField(req.body?.password))) {
    console.log(`⚠️ Owner password login failed from ${req.ip}`)
    return res.status(401).json({ success: false, error: 'Incorrect password' })
  }
  const { token, session } = ownerPassword.createSession(deviceLabel(req.headers['user-agent']))
  console.log(`🔑 Owner signed in with password: ${session.label} (${session.id})`)
  audit.record({ auditActor: { type: 'session', id: session.id, label: session.label } }, 'owner.login', session.id)
  res.json({ success: true, token, expiresAt: session.expiresAt })
})

router.post('/logout', requireOwner, (req, res) => {
  const session = ownerSession(req)
  if (session) {
    ownerPassword.revokeSession(session.id)
    revokeSessionSockets([session.id])
    console.log(`🔑 Owner session signed out: ${session.label} (${session.id})`)
    audit.record(req, 'owner.session.signout', session.id)
  }
  res.json({ success: true })
})

// Set or change the password. Changing needs the current one; other devices are signed out.
router.put('/password', requireOwner, async (req, res) => {
  const hadPassword = ownerPassword.isPasswordSet()
  if (hadPassword && !await ownerPassword.verifyPassword(passwordField(req.body?.currentPassword))) {
    return res.status(403).json({ success: false, error: 'Current password is incorrect' })
  }
  const newPassword = req.body?.newPassword
  if (typeof newPassword !== 'string' || newPassword.length < ownerPassword.MIN_LENGTH || newPassword.length > ownerPassword.MAX_LENGTH) {
    return res.status(400).json({ success: false, error: `Password must be ${ownerPassword.MIN_LENGTH}-${ownerPassword.MAX_LENGTH} characters` })
  }
  await ownerPassword.setPassword(newPassword)
  const revoked = ownerPassword.revokeAllSessions({ exceptId: ownerSession(req)?.id })
  revokeSessionSockets(revoked)
  console.log(`🔑 Owner password ${hadPassword ? 'changed' : 'set'}${revoked.length ? `; signed out ${revoked.length} device(s)` : ''}`)
  audit.record(req, hadPassword ? 'owner.password.change' : 'owner.password.set', null, { revokedSessions: revoked.length })
  res.json({ success: true, passwordSet: true, revoked: revoked.length })
})

// Remove the password: password sign-in is disabled and every device session ends.
router.delete('/password', requireOwner, async (req, res) => {
  if (!await ownerPassword.verifyPassword(passwordField(req.body?.currentPassword))) {
    return res.status(403).json({ success: false, error: 'Current password is incorrect' })
  }
  ownerPassword.clearPassword()
  const revoked = ownerPassword.revokeAllSessions()
  revokeSessionSockets(revoked)
  console.log(`🔑 Owner password removed; signed out ${revoked.length} device(s)`)
  audit.record(req, 'owner.password.remove', null, { revokedSessions: revoked.length })
  res.json({ success: true, passwordSet: false, revoked: revoked.length })
})

router.get('/sessions', requireOwner, (req, res) => {
  const currentId = ownerSession(req)?.id
  res.json({ sessions: ownerPassword.listSessions().map(s => ({ ...s, current: s.id === currentId })) })
})

// Sign out every other device (the caller's own session, if any, is kept).
router.delete('/sessions', requireOwner, (req, res) => {
  const revoked = ownerPassword.revokeAllSessions({ exceptId: ownerSession(req)?.id })
  revokeSessionSockets(revoked)
  console.log(`🔑 Signed out ${revoked.length} owner device session(s)`)
  audit.record(req, 'owner.session.revoke-all', null, { revokedSessions: revoked.length })
  res.json({ success: true, revoked: revoked.length })
})

router.delete('/sessions/:id', requireOwner, (req, res) => {
  if (!ownerPassword.revokeSession(req.params.id)) {
    return res.status(404).json({ success: false, error: 'Session not found' })
  }
  revokeSessionSockets([req.params.id])
  console.log(`🔑 Owner device session revoked (${req.params.id})`)
  audit.record(req, 'owner.session.revoke', req.params.id)
  res.json({ success: true })
})

// The sign-in and password forms show why they failed, so unexpected errors keep their (scrubbed) message.
router.use(['/login', '/password'], verboseErrorHandler)

module.exports = router
