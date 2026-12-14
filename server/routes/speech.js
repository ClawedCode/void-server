// Local speech to text for chat dictation: whisper.cpp on this machine (owner only; owner-gate covers /api/*
// and the router checks again). Installs and settings, like the audio engines', only from this machine or
// with the admin token.
//   GET    /api/speech                  status: engine, models, limits; available when dictation can run now
//   POST   /api/speech/transcribe       a WAV recording (16-bit PCM, mono, 16 kHz, at most 180 s) as the body -> { text, durationSec, model, mode, silent }; 400/413 audio, 429 busy, 503 not set up
//   POST   /api/speech/install          build the whisper.cpp sandbox image; streams progress lines (SSE); local or admin token
//   DELETE /api/speech/install          remove the sandbox image -> { speech }; local or admin token
//   POST   /api/speech/models/:modelId  download a pinned model into data/speech/models; streams progress lines (SSE); local or admin token
//   DELETE /api/speech/models/:modelId  remove a model file -> { speech }; local or admin token
//   GET    /api/speech/settings         mode, whisper-cli path, model, language -> { settings, speech }
//   PUT    /api/speech/settings         change them -> { settings, speech }; local or admin token
// The recording is never stored or logged. See docs/CHAT.md "Voice" and ADR 0027.
const express = require('express')
const { requireOwner } = require('../middleware/require-owner')
const { requireLocalOrAdmin } = require('../middleware/access')
const { HttpError } = require('../lib/http-error')
const audit = require('../services/audit-log')
const { runJob } = require('../services/ai/jobs')
const { getSpeechEngine } = require('../services/speech-service')
const { MAX_BODY_BYTES, MAX_SECONDS } = require('../lib/speech/wav')
const { modelById } = require('../lib/speech/models')

const TOO_LONG = `A recording is at most ${MAX_SECONDS} seconds`

// Refuses a declared size past the cap before anything is read (express.raw still caps a chunked body)
const declaredSize = (req, res, next) => next(Number(req.headers['content-length']) > MAX_BODY_BYTES ? new HttpError(413, TOO_LONG) : undefined)

const createSpeechRoutes = ({ engine = getSpeechEngine() } = {}) => {
  const router = express.Router()

  router.get('/', requireOwner, async (req, res) => {
    res.json({ success: true, speech: await engine.status() })
  })

  // The app-wide JSON parser skips this path (middleware/body-parser.js): the body is the recording, read
  // here after the owner check, up to the cap
  router.post('/transcribe', requireOwner, declaredSize, express.raw({ type: () => true, limit: MAX_BODY_BYTES }), async (req, res) => {
    const controller = new AbortController()
    // Watch the response: the request has emitted 'close' once its body was read
    const onClose = () => { if (!res.writableFinished) controller.abort() }
    res.on('close', onClose)
    const started = Date.now()
    const result = await engine.transcribe({ wav: Buffer.isBuffer(req.body) ? req.body : null, signal: controller.signal })
      .finally(() => res.off('close', onClose))
    console.log(`🎙️ Dictation: ${result.durationSec.toFixed(1)} s of audio, ${result.silent ? 'silent' : `${result.text.length} characters`} in ${Date.now() - started} ms (${result.model}, ${result.mode})`)
    res.json({ success: true, ...result })
  })

  router.post('/install', requireOwner, requireLocalOrAdmin, async (req, res) => {
    console.log('📦 whisper.cpp image build')
    audit.record(req, 'speech.install', 'whisper')
    await runJob(res, req, 'speech:whisper:install', async (emit, signal) => {
      const status = await engine.install({ emit, signal })
      console.log(`✅ whisper.cpp ${status.version} image built`)
    })
  })

  router.delete('/install', requireOwner, requireLocalOrAdmin, async (req, res) => {
    const speech = await engine.uninstall()
    audit.record(req, 'speech.uninstall', 'whisper')
    console.log('🗑️ whisper.cpp image removed')
    res.json({ success: true, speech })
  })

  router.post('/models/:modelId', requireOwner, requireLocalOrAdmin, async (req, res) => {
    const { id } = modelById(req.params.modelId)
    audit.record(req, 'speech.model.install', id)
    await runJob(res, req, `speech:model:${id}`, async (emit, signal) => {
      await engine.installModel(id, { emit, signal })
      console.log(`✅ whisper.cpp model ${id} downloaded and verified`)
    })
  })

  router.delete('/models/:modelId', requireOwner, requireLocalOrAdmin, async (req, res) => {
    const { id } = modelById(req.params.modelId)
    await engine.removeModel(id)
    audit.record(req, 'speech.model.remove', id)
    console.log(`🗑️ whisper.cpp model ${id} removed`)
    res.json({ success: true, speech: await engine.status() })
  })

  router.get('/settings', requireOwner, async (req, res) => {
    res.json({ success: true, settings: await engine.getSettings(), speech: await engine.status() })
  })

  // Native mode runs a program with the server's permissions: like installs, only from this machine or with
  // the admin token, and audited
  router.put('/settings', requireOwner, requireLocalOrAdmin, async (req, res) => {
    const settings = await engine.updateSettings(req.body)
    audit.record(req, 'speech.settings', 'whisper', { mode: settings.mode, model: settings.model, language: settings.language, whisper: !!settings.whisper })
    console.log(`🎙️ Dictation settings: ${settings.mode} mode, ${settings.model} model`)
    res.json({ success: true, settings, speech: await engine.status() })
  })

  return router
}

module.exports = { createSpeechRoutes }
