// Media analysis (owner only; owner-gate covers /api/* and the router checks again). See docs/MEDIA.md.
//   POST /api/media/analysis          { path, question?, frames?, preset? } -> { frames, audio, answer, preset }
//   GET  /api/media/analysis/presets  { presets: [{ id, name, chat }] }: the presets that can see images
const express = require('express')
const { requireOwner } = require('../middleware/require-owner')
const { resolveDataFile } = require('../lib/safe-path')
const { DATA_DIR } = require('../utils/data-dir')
const { getMediaAnalysis } = require('../services/media-analysis-service')

const createMediaAnalysisRoutes = ({ dataDir = DATA_DIR, analysis = getMediaAnalysis() } = {}) => {
  const router = express.Router()
  router.use(requireOwner)

  router.get('/presets', (req, res) => res.json({ success: true, presets: analysis.visionPresets() }))

  router.post('/', async (req, res) => {
    const { path: requested, ...options } = req.body || {}
    const file = await resolveDataFile(dataDir, requested)
    res.json({ success: true, ...(await analysis.analyze(file, options)) })
  })

  // HttpError status (and code, kind) pass through; a file ffmpeg cannot use is a 422; anything else a bare 500
  router.use((err, req, res, _next) => {
    const status = err.status || (err.code === 'MEDIA_DECODE_FAILED' ? 422 : 500)
    if (status === 500) console.log(`❌ ${req.method} /api/media/analysis${req.path} failed: ${err.message}`)
    res.status(status).json({
      success: false,
      error: status === 500 ? 'Media analysis failed' : err.message,
      ...(err.status && err.code ? { code: err.code } : {}),
      ...(err.kind ? { kind: err.kind } : {})
    })
  })

  return router
}

module.exports = { createMediaAnalysisRoutes }
