// Owner-only API under /api/animation. Creating, approving, rejecting, exporting and deleting
// creations are audited (plugin.animation.creation.*) with ids, never code.
const { importHtml } = require('./html-import')

const PREVIEWS_PER_MINUTE = 30

function createRouter ({ express, workspace, ipfs, lib, audit, requireOwner, log }) {
  const { asyncRoute, assertSafeId, rateLimit } = lib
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

  router.get('/creations/:id/file', asyncRoute(async (req, res) => {
    const file = await workspace.file(assertSafeId(req.params.id))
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
    const creation = await workspace.remove(assertSafeId(req.params.id))
    audit(req, 'creation.delete', creation.id, { renderId: creation.renderId })
    res.json({ success: true })
  }))

  // Status from err.status (422 render errors keep line, origin and the reasons); anything else is a bare 500
  router.use((err, req, res, _next) => {
    const status = err.status || err.statusCode || 500
    if (status === 500) log.error(`❌ ${req.method} ${req.path} failed: ${err.message}`)
    res.status(status).json({
      success: false,
      error: status === 500 ? 'Animation request failed' : err.message,
      ...(err.line !== undefined ? { line: err.line, origin: err.origin ?? null } : {}),
      ...(err.reasons ? { reasons: err.reasons } : {}),
      ...(err.errors ? { errors: err.errors } : {})
    })
  })

  return router
}

module.exports = { createRouter }
