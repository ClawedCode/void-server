// Rendered media (owner only; owner-gate covers /api/* and the router checks again).
//   POST   /api/media/renders           render input (docs/MEDIA.md)  202 { id, status }; 422 with line for code errors
//   GET    /api/media/renders           { renders }: queued, running, failed and finished renders, newest first
//   GET    /api/media/renders/:id       { render }: metadata, status and progress
//   GET    /api/media/renders/:id/file  the rendered file
//   DELETE /api/media/renders/:id       cancels a queued or running render, or deletes a finished one
const express = require('express')
const { requireOwner } = require('../middleware/require-owner')
const { asyncRoute, HttpError } = require('../lib/http-error')
const audit = require('../services/audit-log')
const { getMediaRenderService } = require('../services/media-render-service')

const createMediaRenderRoutes = ({ service = getMediaRenderService() } = {}) => {
  const router = express.Router()
  router.use(requireOwner)

  router.post('/', asyncRoute(async (req, res) => {
    const job = await service.start(req.body)
    const { kind, format } = req.body
    audit.record(req, 'media.render.create', job.id, { kind, format })
    res.status(202).json({ success: true, ...job })
  }))

  router.get('/', asyncRoute(async (req, res) => {
    res.json({ success: true, renders: await service.list() })
  }))

  router.get('/:id', asyncRoute(async (req, res) => {
    const render = await service.get(req.params.id)
    if (!render) throw new HttpError(404, 'Render not found')
    res.json({ success: true, render })
  }))

  router.get('/:id/file', asyncRoute(async (req, res) => {
    const file = await service.file(req.params.id)
    if (!file) throw new HttpError(404, 'Render file not found')
    res.sendFile(file.path, {
      headers: {
        'Content-Type': file.contentType,
        'Content-Disposition': `inline; filename="${file.name}"`,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store'
      }
    })
  }))

  router.delete('/:id', asyncRoute(async (req, res) => {
    if (!(await service.remove(req.params.id))) throw new HttpError(404, 'Render not found')
    audit.record(req, 'media.render.delete', req.params.id)
    res.json({ success: true })
  }))

  // HttpError status passes through (422 code errors keep their line); anything else is a bare 500
  router.use((err, req, res, _next) => {
    const status = err.status || 500
    if (status === 500) console.log(`❌ ${req.method} /api/media/renders${req.path} failed: ${err.message}`)
    res.status(status).json({
      success: false,
      error: status === 500 ? 'Render request failed' : err.message,
      ...(err.line !== undefined ? { line: err.line, column: err.column } : {}),
      ...(err.errors ? { errors: err.errors } : {})
    })
  })

  return router
}

module.exports = { createMediaRenderRoutes }
