// Sample files for Strudel tracks in data/audio/samples/ (owner only; owner-gate covers /api/* and the
// router checks again).
//   GET    /api/audio/samples          { samples: [{ name, ref, size, modifiedAt, type, contentType, usable, problem, usedBy }], limits }
//   PUT    /api/audio/samples/:name    the file's bytes as the body -> 201 { sample }; 400 name, 409 name taken, 413 too large, 415 not audio
//   GET    /api/audio/samples/:name    the file, for listening
//   DELETE /api/audio/samples/:name    -> { name, usedBy }; 409 { usedBy } when a track uses it, unless ?force=true
// See docs/MEDIA.md "Samples" and docs/DATA.md "Audio samples".
const express = require('express')
const { requireOwner } = require('../middleware/require-owner')
const { HttpError } = require('../lib/http-error')
const { createErrorHandler } = require('../middleware/error-handler')
const audit = require('../services/audit-log')
const { getAudioSamples, MAX_SAMPLE_FILE_BYTES, EXTENSIONS } = require('../services/audio-samples-service')

const LIMITS = { maxFileBytes: MAX_SAMPLE_FILE_BYTES, extensions: EXTENSIONS }
const TOO_LARGE = `A sample file is at most ${MAX_SAMPLE_FILE_BYTES / 1024 / 1024} MiB`

// Refuses a declared size past the cap before anything is read (express.raw still caps a chunked body)
const declaredSize = (req, res, next) => next(Number(req.headers['content-length']) > MAX_SAMPLE_FILE_BYTES ? new HttpError(413, TOO_LARGE) : undefined)

// A delete refused because tracks use the file says which; every other error goes on to the app's handler
const inUseHandler = createErrorHandler({ fields: (err) => ({ usedBy: err.usedBy }) })

const createAudioSampleRoutes = ({ samples = getAudioSamples() } = {}) => {
  const router = express.Router()

  router.get('/samples', requireOwner, async (req, res) => {
    res.json({ success: true, samples: await samples.list(), limits: LIMITS })
  })

  // The app-wide JSON parser skips this path (middleware/body-parser.js): the body is the file, read here
  // after the owner check, up to the cap
  router.put('/samples/:name', requireOwner, declaredSize, express.raw({ type: () => true, limit: MAX_SAMPLE_FILE_BYTES }), async (req, res) => {
    const sample = await samples.add(req.params.name, req.body)
    audit.record(req, 'audio.sample.upload', sample.name, { bytes: sample.size, type: sample.type })
    console.log(`🥁 Sample uploaded: ${sample.name} (${sample.size} bytes, ${sample.type})`)
    res.status(201).json({ success: true, sample })
  })

  router.get('/samples/:name', requireOwner, async (req, res) => {
    const sample = await samples.get(req.params.name)
    res.sendFile(sample.path, {
      headers: {
        'Content-Type': sample.contentType,
        'Content-Disposition': 'inline',
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store'
      }
    })
  })

  router.delete('/samples/:name', requireOwner, async (req, res) => {
    const removed = await samples.remove(req.params.name, { force: req.query.force === 'true' })
    audit.record(req, 'audio.sample.delete', removed.name, { usedBy: removed.usedBy.length })
    console.log(`🗑️ Sample deleted: ${removed.name}${removed.usedBy.length ? ` (used by ${removed.usedBy.length} tracks)` : ''}`)
    res.json({ success: true, ...removed })
  })

  router.use((err, req, res, next) => (err.usedBy ? inUseHandler(err, req, res, next) : next(err)))

  return router
}

module.exports = { createAudioSampleRoutes }
