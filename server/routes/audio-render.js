// Offline audio rendering of library tracks (owner only; owner-gate covers /api/* and the router checks again).
//   POST /api/audio/render/check              { code, durationSec?, sampleRate?, channels? } -> { ok, warnings, options }; 422 with lines
//   POST /api/audio/library/:trackId/render   { durationSec?, sampleRate?, channels? } -> 202 { trackId, status, options }
//   GET  /api/audio/library/:trackId/render   { job }: the queued, running or failed render, or null
//   GET  /api/audio/library/:trackId/audio    the track's rendered audio file
// See docs/MEDIA.md "Audio rendering".
const express = require('express')
const { requireOwner } = require('../middleware/require-owner')
const { asyncRoute, HttpError } = require('../lib/http-error')
const audit = require('../services/audit-log')
const { getAudioRenderService } = require('../services/audio-render-service')

const createAudioRenderRoutes = ({ service = getAudioRenderService() } = {}) => {
  const router = express.Router()

  router.post('/render/check', requireOwner, asyncRoute(async (req, res) => {
    res.json({ success: true, ...service.check(req.body) })
  }))

  router.post('/library/:trackId/render', requireOwner, asyncRoute(async (req, res) => {
    const job = await service.renderTrack(req.params.trackId, req.body)
    audit.record(req, 'audio.render', job.trackId, job.options)
    res.status(202).json({ success: true, ...job })
  }))

  router.get('/library/:trackId/render', requireOwner, asyncRoute(async (req, res) => {
    res.json({ success: true, job: service.status(req.params.trackId) })
  }))

  router.get('/library/:trackId/audio', requireOwner, asyncRoute(async (req, res) => {
    const file = await service.audioFile(req.params.trackId)
    if (!file) throw new HttpError(404, 'Track has no audio file')
    res.sendFile(file.path, {
      headers: {
        'Content-Type': file.contentType,
        'Content-Disposition': `inline; filename="${file.name}"`,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store'
      }
    })
  }))

  // Code errors (422) keep their line and the full list; everything else goes on to the app's error handler
  router.use((err, req, res, next) => {
    if (!err.errors) return next(err)
    res.status(err.status).json({ success: false, error: err.message, line: err.line, column: err.column, errors: err.errors })
  })

  return router
}

module.exports = { createAudioRenderRoutes }
