// Media quality checks (owner only; owner-gate covers /api/* and the router checks again).
//   POST /api/media/quality/glsl   { source }  { ok, issues }: static checks of a fragment shader
//   POST /api/media/quality/video  { path }    { flash, score, sequence } for a video inside the data dir
const express = require('express')
const path = require('path')
const { requireOwner } = require('../middleware/require-owner')
const { createErrorHandler } = require('../middleware/error-handler')
const { HttpError } = require('../lib/http-error')
const { resolveDataFile } = require('../lib/safe-path')
const { DATA_DIR } = require('../utils/data-dir')
const defaultFfmpeg = require('../services/ffmpeg-service')
const { ffmpegToolsAvailable } = defaultFfmpeg
const defaultQuality = require('../lib/media-quality')

const createMediaQualityRoutes = ({ dataDir = DATA_DIR, ffmpeg = defaultFfmpeg, quality = defaultQuality } = {}) => {
  const router = express.Router()
  router.use(requireOwner)
  // One video at a time: decoding is CPU heavy
  let busy = false

  router.post('/glsl', (req, res) => {
    const { source } = req.body || {}
    if (typeof source !== 'string' || !source.trim()) throw new HttpError(400, 'source must be a non-empty string')
    res.json({ success: true, ...quality.checkGlslSource(source) })
  })

  router.post('/video', async (req, res) => {
    const file = await resolveDataFile(dataDir, (req.body || {}).path)
    if (!(await ffmpegToolsAvailable(ffmpeg))) {
      throw new HttpError(503, 'Video checks need ffmpeg and ffprobe, which were not found. Install ffmpeg (it includes ffprobe) and try again.')
    }
    if (busy) throw new HttpError(429, 'A video check is already running; try again when it finishes')
    busy = true
    const result = await quality.analyzeVideo(file).finally(() => { busy = false })
    console.log(`🎬 Video quality ${path.basename(file)}: flash ${result.flash.passed ? 'passed' : 'failed'}, score ${result.score.score}`)
    res.json({ success: true, ...result })
  })

  // HttpError status passes through; a file ffmpeg cannot use is a 422; anything else a bare 500
  router.use(createErrorHandler({ fallback: 'Media quality check failed', statusByCode: { MEDIA_DECODE_FAILED: 422 } }))

  return router
}

module.exports = { createMediaQualityRoutes }
