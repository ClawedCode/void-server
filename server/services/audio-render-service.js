/**
 * Audio render service
 *
 * Renders a library track's code offline to a 16-bit WAV at data/audio/library/<trackId>.wav, next to its
 * metadata and code, and stores the render settings and the audio check result in the track metadata
 * (`render`). The track's `engine` (Tone.js unless it says otherwise) checks and renders the code
 * (lib/audio-render/engines.js); everything after the audio exists is the same for every engine. The code
 * and options are checked before the job is queued (400/422, 503 when the engine is not installed); one
 * render runs at a time with a small queue (429 when full). Progress goes to the owner's sockets as
 * `audio-render:progress`. See docs/MEDIA.md "Audio rendering".
 */
const crypto = require('crypto')
const fsp = require('fs').promises
const path = require('path')
const { HttpError } = require('../lib/http-error')
const { assertSafeId } = require('../lib/safe-path')
const { broadcastToOwner } = require('../utils/broadcast')
const defaultLibrary = require('./audio-library-service')
const { encodeWav, parseWav } = require('../lib/audio/wav')
const { checkError, validateRenderOptions } = require('../lib/audio-render/validate')
const { checkRenderedAudio } = require('../lib/audio-render/checks')
const { DEFAULT_ENGINE, engineOf, createEngineRegistry } = require('../lib/audio-render/engines')
const { createToneEngine } = require('../lib/audio-render/tone-engine')
const { getAudioEngines } = require('./audio-engine-service')
const { createSerialQueue, createStatusReporter } = require('../lib/serial-queue')

const MAX_PENDING = 3
const PROGRESS_EVENT = 'audio-render:progress'
const PROGRESS_INTERVAL_MS = 250
const MAX_FAILED_KEPT = 20

// engines: an engine registry (engines.js); `runner` alone stands for a Tone.js-only server (tests)
const createAudioRenderService = ({
  library = defaultLibrary,
  runner = null,
  engines = runner ? createEngineRegistry([createToneEngine({ runner })]) : getAudioEngines(),
  broadcast = broadcastToOwner,
  maxPending = MAX_PENDING
} = {}) => {
  // Aborted on close(), so a running render stops with the server
  const stopping = new AbortController()

  const publicJob = (job) => ({
    trackId: job.trackId,
    engine: job.engine,
    status: job.status,
    progress: job.progress,
    ...job.options,
    createdAt: job.createdAt,
    ...(job.error ? { error: job.error, line: job.line } : {})
  })

  const emit = (payload) => broadcast(PROGRESS_EVENT, payload)
  const { setStatus, setProgress } = createStatusReporter({ emit, publicJob, intervalMs: PROGRESS_INTERVAL_MS })

  // The engine's static checks; a RenderCodeError (422) when the code cannot render
  const assertRenderable = async (engine, code) => {
    const result = await engine.check(code)
    if (!result.ok) throw checkError(result)
    return result
  }

  // { code, engine?, ...options } -> { ok, engine, warnings, options } or a 400/422. Checks never run the
  // code, so they work while the engine is not installed.
  const check = async (input) => {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new HttpError(400, 'The request body must be a JSON object')
    const { code, engine: engineId = DEFAULT_ENGINE, ...rest } = input
    const engine = engines.get(engineId)
    const { warnings } = await assertRenderable(engine, code)
    return { ok: true, engine: engine.id, warnings, options: validateRenderOptions(rest, code) }
  }

  const loadTrack = async (trackId) => {
    assertSafeId(trackId, 'track id')
    const track = await library.getTrackById(trackId)
    if (!track) throw new HttpError(404, 'Track not found')
    if (defaultLibrary.needsReview(track)) throw new HttpError(409, 'This track came from a peer and is waiting for review: approve it in the library first')
    if (typeof track.audioCode !== 'string') throw new HttpError(404, `Track has no code (expected data/audio/library/${trackId}.js)`)
    return track
  }

  // The track's engine, ready to render: 503 with the reason when it is not installed here
  const readyEngine = async (id) => {
    const engine = engines.get(id)
    const status = await engine.status()
    if (!status.available) throw new HttpError(503, status.reason || `${engine.name} is not available`)
    return { engine, version: status.version || null }
  }

  const renderTrack = async (trackId, input = {}) => {
    const track = await loadTrack(trackId)
    const code = track.audioCode
    const { engine, version } = await readyEngine(engineOf(track))
    await assertRenderable(engine, code)
    const options = validateRenderOptions(input, code)
    const existing = queue.jobs.get(trackId)
    if (existing && existing.status !== 'failed') throw new HttpError(409, 'This track is already being rendered')
    if (queue.isFull()) throw new HttpError(429, `The audio render queue is full (${maxPending} renders); try again when one finishes`)

    // Where the code came from, from the stored metadata and the code; an engine may refuse it (native SuperCollider)
    const origin = defaultLibrary.codeOrigin(track, code)
    const refused = engine.refusal ? await engine.refusal(origin) : null
    if (refused) throw new HttpError(403, refused)
    const job = { trackId, engine: engine.id, engineVersion: version, code, origin, options, status: 'queued', progress: 0, createdAt: new Date().toISOString() }
    queue.add(job)
    console.log(`🎵 Audio render queued: ${trackId} (${engine.name}), ${options.durationSec} s at ${options.sampleRate} Hz, ${options.channels} channel(s)`)
    emit(publicJob(job))
    queue.pump()
    return { trackId, engine: engine.id, status: 'queued', options }
  }

  // An engine's result as Float32 channels: a WAV path is read, then deleted
  const channelsOf = async (rendered) => {
    if (!rendered.wavPath) return rendered
    const bytes = await fsp.readFile(rendered.wavPath).finally(() => fsp.rm(rendered.wavPath, { force: true }))
    const wav = parseWav(bytes, { keepChannels: true })
    return { sampleRate: wav.sampleRate, channelData: wav.channelData, pageErrors: rendered.pageErrors || [], warnings: rendered.warnings }
  }

  const run = async (job) => {
    const { trackId, code, options } = job
    const started = Date.now()
    const file = `${trackId}.wav`
    const target = path.join(library.LIBRARY_DIR, file)
    const temp = path.join(library.LIBRARY_DIR, `.${trackId}.${crypto.randomBytes(4).toString('hex')}.wav.tmp`)
    setStatus(job, 'rendering')
    try {
      const engine = engines.get(job.engine)
      const rendered = await channelsOf(await engine.render({
        code,
        origin: job.origin,
        ...options,
        signal: stopping.signal,
        onProgress: (p) => setProgress(job, 0.9 * p)
      }))
      setStatus(job, 'encoding', 0.9)
      const result = checkRenderedAudio(rendered.channelData, rendered.sampleRate, { pageErrors: rendered.pageErrors || [] })
      const wav = encodeWav({ sampleRate: rendered.sampleRate, channelData: rendered.channelData })
      await fsp.writeFile(temp, wav)
      await fsp.rename(temp, target)
      const render = {
        file,
        format: 'wav',
        engine: job.engine,
        ...(job.engineVersion ? { engineVersion: job.engineVersion } : {}),
        size: wav.length,
        ...options,
        sampleRate: rendered.sampleRate,
        channels: rendered.channelData.length,
        codeSha256: crypto.createHash('sha256').update(code).digest('hex'),
        renderedAt: new Date().toISOString(),
        renderMs: Date.now() - started,
        check: result,
        // What the engine noticed without failing (SuperCollider: score entries after the end, a short render)
        ...(rendered.warnings?.length ? { warnings: rendered.warnings.map(({ code: warning, message }) => ({ code: warning, message })) } : {})
      }
      await library.updateTrackMetadata(trackId, { render })
      queue.jobs.delete(trackId)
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
    }
  }

  // Finished renders leave the Map (they live in the track metadata); the newest failures stay listed
  const queue = createSerialQueue({
    run,
    key: (job) => job.trackId,
    maxPending,
    keep: { when: (job) => job.status === 'failed', max: MAX_FAILED_KEPT },
    onError: (job, err) => console.log(`❌ Audio render ${job.trackId} cleanup failed: ${err.message}`)
  })

  // The queued, running or failed job for a track, or null (a finished render is in the track metadata)
  const status = (trackId) => {
    assertSafeId(trackId, 'track id')
    const job = queue.jobs.get(trackId)
    return job ? publicJob(job) : null
  }

  // -> { path, contentType, name } of the track's rendered audio, or null
  const audioFile = async (trackId) => {
    assertSafeId(trackId, 'track id')
    const found = await library.findTrackAudio(trackId)
    return found ? { path: found.file, contentType: defaultLibrary.AUDIO_CONTENT_TYPES[found.ext], name: path.basename(found.file) } : null
  }

  const close = () => {
    stopping.abort()
    return engines.close()
  }

  return { check, renderTrack, status, audioFile, engines, idle: queue.idle, close }
}

let instance = null
const getAudioRenderService = () => instance || (instance = createAudioRenderService())
const close = () => (instance ? instance.close() : Promise.resolve())

module.exports = { createAudioRenderService, getAudioRenderService, close }
