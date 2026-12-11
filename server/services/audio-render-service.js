/**
 * Audio render service
 *
 * Renders a library track's Tone.js code offline (headless Chromium, Tone.Offline) to a 16-bit WAV at
 * data/audio/library/<trackId>.wav, next to its metadata and code, and stores the render settings and the
 * audio check result in the track metadata (`render`). The code and options are checked before the job
 * is queued (400/422); one render runs at a time with a small queue (429 when full). Progress goes to the
 * owner's sockets as `audio-render:progress`. See docs/MEDIA.md "Audio rendering".
 */
const crypto = require('crypto')
const fsp = require('fs').promises
const path = require('path')
const { HttpError } = require('../lib/http-error')
const { assertSafeId } = require('../lib/safe-path')
const { broadcastToOwner } = require('../utils/broadcast')
const defaultLibrary = require('./audio-library-service')
const { encodeWav } = require('../lib/audio/wav')
const { assertRenderableCode, validateRenderOptions } = require('../lib/audio-render/validate')
const { checkRenderedAudio } = require('../lib/audio-render/checks')
const { createAudioRenderRunner } = require('../lib/audio-render/runner')

const MAX_PENDING = 3
const PROGRESS_EVENT = 'audio-render:progress'
const PROGRESS_INTERVAL_MS = 250
const MAX_FAILED_KEPT = 20
const CONTENT_TYPES = { wav: 'audio/wav', flac: 'audio/flac', mp3: 'audio/mpeg', ogg: 'audio/ogg', opus: 'audio/ogg', m4a: 'audio/mp4', aac: 'audio/aac' }

const createAudioRenderService = ({
  library = defaultLibrary,
  runner = null,
  broadcast = broadcastToOwner,
  maxPending = MAX_PENDING
} = {}) => {
  // The default runner launches its chromium on first use
  let pageRunner = runner
  const getRunner = () => pageRunner || (pageRunner = createAudioRenderRunner())

  const jobs = new Map() // trackId -> queued, rendering, encoding or failed job
  const queue = []
  let running = null
  let idleWaiters = []

  const publicJob = (job) => ({
    trackId: job.trackId,
    status: job.status,
    progress: job.progress,
    ...job.options,
    createdAt: job.createdAt,
    ...(job.error ? { error: job.error, line: job.line } : {})
  })

  let lastEmit = 0
  const emit = (payload) => broadcast(PROGRESS_EVENT, payload)
  const setStatus = (job, status, progress = job.progress) => {
    Object.assign(job, { status, progress })
    lastEmit = Date.now()
    emit(publicJob(job))
  }
  const setProgress = (job, progress) => {
    job.progress = progress
    if (Date.now() - lastEmit >= PROGRESS_INTERVAL_MS) setStatus(job, job.status)
  }

  // { code, ...options } -> { ok, warnings, options } or a 400/422
  const check = (input) => {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new HttpError(400, 'The request body must be a JSON object')
    const { code, ...rest } = input
    const { warnings } = assertRenderableCode(code)
    return { ok: true, warnings, options: validateRenderOptions(rest, code) }
  }

  const loadCode = async (trackId) => {
    assertSafeId(trackId, 'track id')
    const track = await library.getTrackById(trackId)
    if (!track) throw new HttpError(404, 'Track not found')
    if (typeof track.audioCode !== 'string') throw new HttpError(404, `Track has no code (expected data/audio/library/${trackId}.js)`)
    return track.audioCode
  }

  const pendingCount = () => queue.length + (running ? 1 : 0)

  const renderTrack = async (trackId, input = {}) => {
    const code = await loadCode(trackId)
    assertRenderableCode(code)
    const options = validateRenderOptions(input, code)
    const existing = jobs.get(trackId)
    if (existing && existing.status !== 'failed') throw new HttpError(409, 'This track is already being rendered')
    if (pendingCount() >= maxPending) throw new HttpError(429, `The audio render queue is full (${maxPending} renders); try again when one finishes`)

    const job = { trackId, code, options, status: 'queued', progress: 0, createdAt: new Date().toISOString() }
    jobs.set(trackId, job)
    queue.push(job)
    console.log(`🎵 Audio render queued: ${trackId}, ${options.durationSec} s at ${options.sampleRate} Hz, ${options.channels} channel(s)`)
    emit(publicJob(job))
    pump()
    return { trackId, status: 'queued', options }
  }

  const run = async (job) => {
    const { trackId, code, options } = job
    const started = Date.now()
    const file = `${trackId}.wav`
    const target = path.join(library.LIBRARY_DIR, file)
    const temp = path.join(library.LIBRARY_DIR, `.${trackId}.${crypto.randomBytes(4).toString('hex')}.wav.tmp`)
    setStatus(job, 'rendering')
    try {
      const rendered = await getRunner().render({ code, ...options }, { onProgress: (p) => setProgress(job, 0.9 * p) })
      setStatus(job, 'encoding', 0.9)
      const result = checkRenderedAudio(rendered.channelData, rendered.sampleRate, { pageErrors: rendered.pageErrors })
      const wav = encodeWav({ sampleRate: rendered.sampleRate, channelData: rendered.channelData })
      await fsp.writeFile(temp, wav)
      await fsp.rename(temp, target)
      const render = {
        file,
        format: 'wav',
        size: wav.length,
        ...options,
        sampleRate: rendered.sampleRate,
        channels: rendered.channelData.length,
        codeSha256: crypto.createHash('sha256').update(code).digest('hex'),
        renderedAt: new Date().toISOString(),
        renderMs: Date.now() - started,
        check: result
      }
      await library.updateTrackMetadata(trackId, { render })
      jobs.delete(trackId)
      const issues = result.issues.length ? ` ⚠️ ${result.issues.map(i => i.code).join(', ')}` : ''
      console.log(`✅ Audio render ${trackId} done: ${file}, ${wav.length} bytes in ${render.renderMs} ms${issues}`)
      emit({ trackId, status: 'done', progress: 1, render })
    } catch (err) {
      await fsp.rm(temp, { force: true })
      // Messages shown to the owner name files relative to the data dir
      const error = String(err.message).split(library.LIBRARY_DIR).join('data/audio/library')
      Object.assign(job, { error, line: err.line ?? null })
      console.log(`❌ Audio render ${trackId} failed: ${job.error}`)
      setStatus(job, 'failed')
      const failed = [...jobs.values()].filter(j => j.status === 'failed')
      failed.slice(0, Math.max(0, failed.length - MAX_FAILED_KEPT)).forEach(j => jobs.delete(j.trackId))
    }
  }

  const pump = () => {
    if (running) return
    const job = queue.shift()
    if (!job) {
      const waiters = idleWaiters
      idleWaiters = []
      waiters.forEach(resolve => resolve())
      return
    }
    running = job
    run(job)
      .catch(err => console.log(`❌ Audio render ${job.trackId} cleanup failed: ${err.message}`))
      .finally(() => {
        running = null
        pump()
      })
  }

  // Resolves once nothing is queued or rendering
  const idle = () => (running || queue.length ? new Promise(resolve => idleWaiters.push(resolve)) : Promise.resolve())

  // The queued, running or failed job for a track, or null (a finished render is in the track metadata)
  const status = (trackId) => {
    assertSafeId(trackId, 'track id')
    const job = jobs.get(trackId)
    return job ? publicJob(job) : null
  }

  // -> { path, contentType, name } of the track's rendered audio, or null
  const audioFile = async (trackId) => {
    assertSafeId(trackId, 'track id')
    const found = await library.findTrackAudio(trackId)
    return found ? { path: found.file, contentType: CONTENT_TYPES[found.ext], name: path.basename(found.file) } : null
  }

  const close = () => (pageRunner ? pageRunner.close() : Promise.resolve())

  return { check, renderTrack, status, audioFile, idle, close }
}

let instance = null
const getAudioRenderService = () => instance || (instance = createAudioRenderService())
const close = () => (instance ? instance.close() : Promise.resolve())

module.exports = { createAudioRenderService, getAudioRenderService, close }
