// Owner-only API under /api/animation. Creating, approving, rejecting, exporting and deleting
// creations, and starting or cancelling an AI review, are audited (plugin.animation.creation.*) with
// ids and options, never code.
const { importHtml } = require('./html-import')

const PREVIEWS_PER_MINUTE = 30

function createRouter ({ express, workspace, reviewer, reviewPresets, fakeReview = false, ipfs, lib, audit, requireOwner }) {
  const { asyncRoute, assertSafeId, rateLimit, createErrorHandler } = lib
  const router = express.Router()
  router.use(requireOwner)

  const previewLimiter = rateLimit({
    windowMs: 60_000,
    limit: PREVIEWS_PER_MINUTE,
    standardHeaders: true,
    legacyHeaders: false,
    validate: { xForwardedForHeader: false },
    handler: (req, res) => res.status(429).json({ success: false, error: 'Too many previews; try again in a minute' })
  })

  router.get('/status', asyncRoute(async (req, res) => {
    res.json({
      success: true,
      skills: workspace.skills().length,
      invalidSkills: workspace.invalidSkills(),
      assets: workspace.assets(),
      assetErrors: workspace.assetErrors(),
      profiles: workspace.profiles(),
      fakeReview,
      ipfs: await ipfs.status()
    })
  }))

  router.get('/skills', (req, res) => res.json({ success: true, skills: workspace.skills() }))
  router.get('/skills/:id', (req, res) => res.json({ success: true, skill: workspace.skill(req.params.id) }))
  router.get('/assets', (req, res) => res.json({ success: true, assets: workspace.assets() }))

  router.post('/vary', (req, res) => res.json({ success: true, ...workspace.vary(req.body || {}) }))

  router.post('/preview', previewLimiter, asyncRoute(async (req, res) => {
    res.json({ success: true, ...(await workspace.preview(req.body || {})) })
  }))

  // The composed code (params, seed and assets filled in) for a skill, an edited example or imported HTML
  router.post('/compose', (req, res) => res.json({ success: true, ...workspace.compose(req.body || {}) }))

  router.post('/import/check', (req, res) => {
    const { code, width, height, pattern, notes } = importHtml(req.body?.html)
    res.json({ success: true, code, width, height, pattern, notes })
  })

  router.get('/creations', asyncRoute(async (req, res) => {
    res.json({ success: true, creations: await workspace.list() })
  }))

  router.post('/creations', asyncRoute(async (req, res) => {
    const creation = await workspace.create(req.body || {})
    audit(req, 'creation.create', creation.id, { source: creation.source, skillId: creation.skillId, format: creation.settings.format, renderId: creation.renderId })
    res.status(202).json({ success: true, creation })
  }))

  router.get('/creations/:id', asyncRoute(async (req, res) => {
    res.json({ success: true, creation: await workspace.get(assertSafeId(req.params.id)) })
  }))

  // The presets the owner can pick for a review: { vision: [{ id, name, chat }], coder: [{ id, name, vision, chat }] }
  router.get('/review/presets', (req, res) => res.json({ success: true, ...reviewPresets() }))

  router.post('/creations/:id/review', asyncRoute(async (req, res) => {
    const creation = await reviewer.start(assertSafeId(req.params.id), req.body || {})
    const { rounds, reviewPreset, coderPreset } = creation.review
    audit(req, 'creation.review.start', creation.id, { rounds, reviewPreset, coderPreset })
    res.status(202).json({ success: true, creation })
  }))

  router.post('/creations/:id/review/cancel', asyncRoute(async (req, res) => {
    const creation = await reviewer.cancel(assertSafeId(req.params.id))
    if (!creation) return res.status(404).json({ success: false, error: 'Creation not found' })
    audit(req, 'creation.review.cancel', creation.id, {})
    res.json({ success: true, creation })
  }))

  // ?version=n serves an earlier round of an AI review
  router.get('/creations/:id/file', asyncRoute(async (req, res) => {
    const { version } = req.query
    if (version !== undefined && !/^[1-9]\d{0,2}$/.test(String(version))) return res.status(400).json({ success: false, error: 'version must be a version number' })
    const file = await workspace.file(assertSafeId(req.params.id), version === undefined ? undefined : Number(version))
    if (!file) return res.status(404).json({ success: false, error: 'The rendered file is not available' })
    res.sendFile(file.path, {
      headers: {
        'Content-Type': file.contentType,
        'Content-Disposition': `inline; filename="${file.name}"`,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store'
      }
    })
  }))

  for (const action of ['approve', 'reject']) {
    router.post(`/creations/:id/${action}`, asyncRoute(async (req, res) => {
      const creation = await workspace.act(assertSafeId(req.params.id), action)
      audit(req, `creation.${action}`, creation.id, {})
      res.json({ success: true, creation })
    }))
  }

  router.post('/creations/:id/export', asyncRoute(async (req, res) => {
    const creation = await workspace.export(assertSafeId(req.params.id))
    audit(req, 'creation.export', creation.id, { cid: creation.cid })
    res.json({ success: true, creation })
  }))

  router.delete('/creations/:id', asyncRoute(async (req, res) => {
    const id = assertSafeId(req.params.id)
    // A review that finishes while the cancel waits answers 409; the delete goes ahead either way
    if (reviewer.isRunning(id)) {
      await reviewer.cancel(id).catch((err) => {
        if (err.status !== 409) throw err
      })
    }
    const creation = await workspace.remove(id)
    audit(req, 'creation.delete', creation.id, { renderId: creation.renderId })
    res.json({ success: true })
  }))

  // The core error path (status from the error, scrubbed messages); a 500 says 'Animation request failed', and a
  // 422 render error keeps its line, origin and reasons
  router.use(createErrorHandler({
    fallback: 'Animation request failed',
    fields: (err) => ({
      ...(err.line !== undefined ? { line: err.line, origin: err.origin ?? null } : {}),
      ...(err.reasons ? { reasons: err.reasons } : {}),
      ...(err.errors ? { errors: err.errors } : {})
    })
  }))

  return router
}

module.exports = { createRouter }
