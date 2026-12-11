// Image generation (owner only; the owner gate covers /api/* and the router checks again). See docs/IMAGEGEN.md.
//   GET    /api/imagegen/config            -> { config }
//   PUT    /api/imagegen/config            { defaultAdapter?, adapters?: { <id>: settings } } -> { config } (audited)
//   GET    /api/imagegen/adapters          -> { adapters: [{ id, label, kind, paramSpec, sizes, enabled, defaults, health }], defaultAdapter }
//   POST   /api/imagegen/generate          { adapter?, prompt, ...params } -> 202 { job } (audited; 429 when the queue is full)
//   GET    /api/imagegen/jobs/:id          -> { job }
//   GET    /api/imagegen/images?limit=     -> { images } (sidecars, newest first)
//   GET    /api/imagegen/images/:id        -> { image }
//   GET    /api/imagegen/images/:id/file   the image bytes as stored
//   DELETE /api/imagegen/images/:id        (audited)
// Settings and adapters stay reachable while the feature is off, so the owner can set a generator up; the rest is
// gated by the "imagegen" feature (services/feature-registry.js).
const express = require('express')
const { requireOwner } = require('../middleware/require-owner')
const { asyncRoute, HttpError } = require('../lib/http-error')
const { assertSafeId } = require('../lib/safe-path')
const { parseLimit } = require('../lib/pagination')
const { errorHandler } = require('../middleware/error-handler')
const { getImagegenService } = require('../services/imagegen/service')

const MAX_LIST = 200
const DEFAULT_LIST = 60

const createImagegenRoutes = ({ service = getImagegenService(), audit = require('../services/audit-log') } = {}) => {
  const router = express.Router()
  router.use(requireOwner)

  router.get('/config', asyncRoute(async (req, res) => {
    res.json({ success: true, config: await service.getConfig() })
  }))

  router.put('/config', asyncRoute(async (req, res) => {
    const { config, changed } = await service.saveConfig(req.body)
    const enabled = Object.keys(config.adapters).filter(id => config.adapters[id].enabled)
    await audit.record(req, 'imagegen.config.update', null, { defaultAdapter: config.defaultAdapter, enabled, changed })
    console.log(`✏️ Image generation settings saved (enabled: ${enabled.join(', ') || 'none'})`)
    res.json({ success: true, config })
  }))

  router.get('/adapters', asyncRoute(async (req, res) => {
    res.json({ success: true, ...(await service.listAdapters()) })
  }))

  router.post('/generate', asyncRoute(async (req, res) => {
    res.status(202).json({ success: true, job: await service.submit(req.body, { req }) })
  }))

  router.get('/jobs/:id', (req, res) => {
    const job = service.getJob(assertSafeId(req.params.id, 'job id'))
    if (!job) throw new HttpError(404, 'Job not found')
    res.json({ success: true, job })
  })

  router.get('/images', asyncRoute(async (req, res) => {
    const limit = parseLimit(req.query.limit, { fallback: DEFAULT_LIST, max: MAX_LIST })
    res.json({ success: true, images: await service.images.list({ limit }) })
  }))

  router.get('/images/:id', asyncRoute(async (req, res) => {
    const image = await service.images.get(req.params.id)
    if (!image) throw new HttpError(404, 'Image not found')
    res.json({ success: true, image })
  }))

  router.get('/images/:id/file', asyncRoute(async (req, res) => {
    const file = await service.images.read(req.params.id)
    if (!file) throw new HttpError(404, 'Image not found')
    res.set({
      'Content-Type': file.mime,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, max-age=31536000, immutable',
      'Content-Disposition': 'inline'
    })
    res.send(file.buffer)
  }))

  router.delete('/images/:id', asyncRoute(async (req, res) => {
    if (!await service.images.remove(req.params.id)) throw new HttpError(404, 'Image not found')
    await audit.record(req, 'imagegen.image.delete', req.params.id, {})
    console.log(`🗑️ Generated image deleted: ${req.params.id}`)
    res.json({ success: true })
  }))

  router.use(errorHandler)
  return router
}

module.exports = { createImagegenRoutes }
