// Offline audio rendering of library tracks and the audio engines (owner only; owner-gate covers /api/* and
// the router checks again).
//   POST /api/audio/render/check              { code, engine?, durationSec?, sampleRate?, channels? } -> { ok, engine, warnings, options }; 422 with lines
//   POST /api/audio/library/:trackId/render   { durationSec?, sampleRate?, channels? } -> 202 { trackId, engine, status, options }
//   GET  /api/audio/library/:trackId/render   { job }: the queued, running or failed render, or null
//   GET  /api/audio/library/:trackId/audio    the track's rendered audio file
//   GET  /api/audio/engines                   { engines: [{ id, name, license, source, version, installed, available, reason, liveSupported, state? }] }
//   POST /api/audio/engines/:engineId/install  install an opt-in engine (Strudel; the SuperCollider sandbox image); streams progress lines (SSE); local or admin token
//   DELETE /api/audio/engines/:engineId        remove an installed opt-in engine -> { engine }; local or admin token
//   GET  /api/audio/engines/:engineId/settings an engine's settings (SuperCollider: mode, program paths) -> { settings, engine }
//   PUT  /api/audio/engines/:engineId/settings change them -> { settings, engine }; local or admin token
//   GET  /api/audio/engines/:engineId/build    the installed, verified browser build for the live player (Strudel)
//   POST /api/audio/engines/:engineId/preview  { code } -> { version, warnings, samples }: what the live player needs; 422 with lines
// See docs/MEDIA.md "Audio rendering" and ADR 0015.
const express = require('express')
const { requireOwner } = require('../middleware/require-owner')
const { requireLocalOrAdmin } = require('../middleware/access')
const { HttpError } = require('../lib/http-error')
const audit = require('../services/audit-log')
const { runJob } = require('../services/ai/jobs')
const { getAudioRenderService } = require('../services/audio-render-service')

const createAudioRenderRoutes = ({ service = getAudioRenderService() } = {}) => {
  const router = express.Router()
  const { engines } = service

  // An engine that offers `capability` (install, uninstall, loadBuild, previewAssets), or a 400
  const engineWith = (id, capability) => {
    const engine = engines.get(id)
    if (typeof engine[capability] !== 'function') throw new HttpError(400, `${engine.name} does not support this`)
    return engine
  }

  router.post('/render/check', requireOwner, async (req, res) => {
    res.json({ success: true, ...(await service.check(req.body)) })
  })

  router.get('/engines', requireOwner, async (req, res) => {
    res.json({ success: true, engines: await engines.list() })
  })

  router.post('/engines/:engineId/install', requireOwner, requireLocalOrAdmin, async (req, res) => {
    const engine = engineWith(req.params.engineId, 'install')
    console.log(`📦 Audio engine install: ${engine.id}`)
    audit.record(req, 'audio.engine.install', engine.id)
    await runJob(res, req, `audio-engine:${engine.id}:install`, async (emit, signal) => {
      const status = await engine.install({ emit, signal })
      console.log(`✅ Audio engine ${engine.id} ${status.version} installed`)
    })
  })

  router.delete('/engines/:engineId', requireOwner, requireLocalOrAdmin, async (req, res) => {
    const engine = engineWith(req.params.engineId, 'uninstall')
    await engine.uninstall()
    audit.record(req, 'audio.engine.uninstall', engine.id)
    console.log(`🗑️ Audio engine ${engine.id} removed`)
    const [entry] = (await engines.list()).filter(e => e.id === engine.id)
    res.json({ success: true, engine: entry })
  })

  // The engine's entry as GET /engines lists it
  const entryOf = async (id) => (await engines.list()).find(e => e.id === id)

  router.get('/engines/:engineId/settings', requireOwner, async (req, res) => {
    const engine = engineWith(req.params.engineId, 'getSettings')
    res.json({ success: true, settings: await engine.getSettings(), engine: await entryOf(engine.id) })
  })

  // Native SuperCollider runs code with the server's permissions: like installs, only from this machine or
  // with the admin token, and audited
  router.put('/engines/:engineId/settings', requireOwner, requireLocalOrAdmin, async (req, res) => {
    const engine = engineWith(req.params.engineId, 'updateSettings')
    const settings = await engine.updateSettings(req.body)
    audit.record(req, 'audio.engine.settings', engine.id, { mode: settings.mode, sclang: !!settings.sclang, scsynth: !!settings.scsynth })
    console.log(`🎛️ Audio engine ${engine.id} settings: ${settings.mode} mode`)
    res.json({ success: true, settings, engine: await entryOf(engine.id) })
  })

  router.get('/engines/:engineId/build', requireOwner, async (req, res) => {
    const build = await engineWith(req.params.engineId, 'loadBuild').loadBuild()
    res.set({
      'Content-Type': 'text/javascript; charset=utf-8',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
      'X-Engine-Version': build.version
    })
    res.send(build.source)
  })

  router.post('/engines/:engineId/preview', requireOwner, async (req, res) => {
    const engine = engineWith(req.params.engineId, 'previewAssets')
    res.json({ success: true, ...(await engine.previewAssets(req.body?.code)) })
  })

  router.post('/library/:trackId/render', requireOwner, async (req, res) => {
    const job = await service.renderTrack(req.params.trackId, req.body)
    audit.record(req, 'audio.render', job.trackId, { ...job.options, engine: job.engine })
    res.status(202).json({ success: true, ...job })
  })

  router.get('/library/:trackId/render', requireOwner, async (req, res) => {
    res.json({ success: true, job: service.status(req.params.trackId) })
  })

  router.get('/library/:trackId/audio', requireOwner, async (req, res) => {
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
  })

  // Code errors (422) keep their line and the full list; everything else goes on to the app's error handler
  router.use((err, req, res, next) => {
    if (!err.errors) return next(err)
    res.status(err.status).json({ success: false, error: err.message, line: err.line, column: err.column, errors: err.errors })
  })

  return router
}

module.exports = { createAudioRenderRoutes }
