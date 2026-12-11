// Media quality checks (owner only; owner-gate covers /api/* and the router checks again).
//   POST /api/media/quality/glsl   { source }  { ok, issues }: static checks of a fragment shader
//   POST /api/media/quality/video  { path }    { flash, score, sequence } for a video inside the data dir
const express = require('express')
const fsp = require('fs').promises
const path = require('path')
const { requireOwner } = require('../middleware/require-owner')
const { asyncRoute, HttpError } = require('../lib/http-error')
const { resolveInside, isInside } = require('../lib/safe-path')
const { DATA_DIR } = require('../utils/data-dir')
const defaultFfmpeg = require('../services/ffmpeg-service')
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

  // Relative to the data dir (or absolute inside it); symlinks must not lead out of it
  const resolveVideo = async (requested) => {
    if (typeof requested !== 'string' || !requested.trim()) throw new HttpError(400, 'path must be a non-empty string')
    const candidate = resolveInside(dataDir, requested)
    const real = await fsp.realpath(candidate).catch(() => { throw new HttpError(404, 'File not found') })
    if (!isInside(await fsp.realpath(dataDir), real)) throw new HttpError(400, 'Path escapes data directory')
    if (!(await fsp.stat(real)).isFile()) throw new HttpError(400, 'path must name a file')
    return real
  }

  // isFfmpegAvailable never downloads; getFfprobePath is only reached once ffmpeg is known to exist
  const toolsAvailable = async () =>
    (await ffmpeg.isFfmpegAvailable()) && ffmpeg.getFfprobePath().then(() => true, () => false)

  router.post('/video', asyncRoute(async (req, res) => {
    const file = await resolveVideo((req.body || {}).path)
    if (!(await toolsAvailable())) {
      throw new HttpError(503, 'Video checks need ffmpeg and ffprobe, which were not found. Install ffmpeg (it includes ffprobe) and try again.')
    }
    if (busy) throw new HttpError(429, 'A video check is already running; try again when it finishes')
    busy = true
    const result = await quality.analyzeVideo(file).finally(() => { busy = false })
    console.log(`🎬 Video quality ${path.basename(file)}: flash ${result.flash.passed ? 'passed' : 'failed'}, score ${result.score.score}`)
    res.json({ success: true, ...result })
  }))

  // HttpError status passes through; a file ffmpeg cannot use is a 422; anything else a bare 500
  router.use((err, req, res, _next) => {
    const status = err.status || (err.code === 'MEDIA_DECODE_FAILED' ? 422 : 500)
    if (status === 500) console.log(`❌ ${req.method} /api/media/quality${req.path} failed: ${err.message}`)
    res.status(status).json({ success: false, error: status === 500 ? 'Media quality check failed' : err.message })
  })

  return router
}

module.exports = { createMediaQualityRoutes }
