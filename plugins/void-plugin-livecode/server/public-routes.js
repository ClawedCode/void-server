// The three routes reachable without the owner key, each listed by exact path and method in the core owner
// gate (server/middleware/owner-gate.js, PLUGIN_PUBLIC_ROUTES). All answer 404 while no session is live.
//
//   GET  /audience/status       session title and whether suggestions are open; issues the submitter cookie
//   POST /audience/suggestions  { text, name? } stored as pending for the operator, nothing else happens
//   GET  /obs/state             the session title and the latest approved suggestion, with the session's
//                               OBS token in X-Livecode-Token
//
// Each route has a per-address rate limit; suggestions also have one for all clients together.
const crypto = require('crypto')
const { COOKIE, readCookie } = require('./submitter')
const { MAX_TEXT, MAX_NAME } = require('./sanitize')

const DEFAULT_LIMITS = {
  statusPerMinute: 60,
  submitPerMinute: 5,
  submitGlobalPerMinute: 60,
  obsPerMinute: 120
}
const COOKIE_MAX_AGE_S = 30 * 24 * 60 * 60

// Constant-time comparison of the presented OBS token with the session's
const tokenMatches = (given, expected) => {
  const a = Buffer.from(String(given ?? ''))
  const b = Buffer.from(expected)
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

function createPublicRouter ({ express, store, sanitizer, submitters, lib, apiPath, limits = {}, onSuggestion }) {
  const { rateLimit, HttpError } = lib
  const max = { ...DEFAULT_LIMITS, ...limits }
  const router = express.Router()

  const limiter = (limit, extra = {}) => rateLimit({
    windowMs: 60_000,
    limit,
    standardHeaders: true,
    legacyHeaders: false,
    validate: { xForwardedForHeader: false },
    handler: (req, res) => res.status(429).json({ success: false, error: 'Too many requests; try again in a minute' }),
    ...extra
  })
  const globalSubmitLimit = limiter(max.submitGlobalPerMinute, { keyGenerator: () => 'all' })

  // The caller's submitter id from the cookie, or a new one (set on the response)
  const submitterOf = async (req, res) => {
    const ids = await submitters()
    const known = ids.read(readCookie(req.headers.cookie, COOKIE))
    if (known) return { ...known, ipHash: ids.ipHash(req.ip) }
    const issued = ids.issue()
    res.cookie(COOKIE, issued.value, {
      httpOnly: true,
      sameSite: 'strict',
      secure: req.secure,
      path: `${apiPath}/audience`,
      maxAge: COOKIE_MAX_AGE_S * 1000
    })
    return { id: issued.id, issuedAt: issued.issuedAt, ipHash: ids.ipHash(req.ip) }
  }

  const liveSession = async () => {
    const { session } = await store.read()
    if (!session) throw new HttpError(404, 'No live session')
    return session
  }

  router.get('/audience/status', limiter(max.statusPerMinute), async (req, res) => {
    const session = await liveSession()
    await submitterOf(req, res)
    res.set('Cache-Control', 'no-store')
    res.json({ success: true, session: { title: session.title, submissions: session.submissions }, limits: { text: MAX_TEXT, name: MAX_NAME } })
  })

  router.post('/audience/suggestions', limiter(max.submitPerMinute), globalSubmitLimit, async (req, res) => {
    await liveSession()
    const suggestion = sanitizer.suggestion(req.body)
    const { id: submitter, issuedAt, ipHash } = await submitterOf(req, res)
    const item = await store.submit({ ...suggestion, submitter, issuedAt, ipHash })
    onSuggestion(item)
    res.status(202).json({ success: true, status: 'pending' })
  })

  router.get('/obs/state', limiter(max.obsPerMinute), async (req, res) => {
    const session = await liveSession()
    if (!tokenMatches(req.get('x-livecode-token'), session.obsToken)) throw new HttpError(403, 'Invalid overlay token')
    const latest = session.latest && { text: session.latest.text, name: session.latest.name, approvedAt: session.latest.approvedAt }
    res.set('Cache-Control', 'no-store')
    res.json({ success: true, title: session.title, latest })
  })

  // Refusals are expected answers here (no session, closed, blocked, bad token, bad input): sent as they are,
  // without the core error handler's log line, so a closed overlay polling every few seconds stays quiet
  router.use((err, req, res, next) => {
    if (!(err instanceof HttpError) || err.status >= 500) return next(err)
    res.status(err.status).json({ success: false, error: err.message })
  })

  return router
}

module.exports = { createPublicRouter }
