/**
 * Media render service
 *
 * Renders GLSL, canvas or three.js code to MP4, WebM, GIF or PNG: validated input, a preflight that
 * loads the code and draws its first frame (code errors come back to the caller as 422s), then a
 * queued job that steps virtual time frame by frame in the sandboxed browser and pipes PNG frames
 * into ffmpeg. Output is built in data/media/renders/.tmp/<id>/ and renamed into
 * data/media/renders/<id>.<ext>, with <id>.json metadata (input minus code, code hash, size,
 * duration and the media-quality results). One job renders at a time. still() renders one PNG
 * frame in memory without a job (previews); see docs/MEDIA.md.
 */
const crypto = require('crypto')
const fsp = require('fs').promises
const path = require('path')
const { HttpError } = require('../lib/http-error')
const { assertSafeId, resolveDataFile } = require('../lib/safe-path')
const { readJson, writeJsonAtomic } = require('../lib/atomic-json')
const { DATA_DIR } = require('../utils/data-dir')
const { broadcastToOwner } = require('../utils/broadcast')
const defaultFfmpeg = require('./ffmpeg-service')
const defaultQuality = require('../lib/media-quality')
const { validateRenderInput } = require('../lib/media-render/validate')
const { FORMATS, encodeArgs, gifPaletteArgs, gifEncodeArgs, startEncoder } = require('../lib/media-render/encode')
const { createHarnessRunner } = require('../lib/media-render/runner')

const MAX_PENDING = 4
const MAX_FAILED_KEPT = 20
const PROGRESS_EVENT = 'media-render:progress'
const PROGRESS_INTERVAL_MS = 250
const RECORD_FILE = /^[A-Za-z0-9_-]+\.json$/

const newId = () => `${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}`

// The frame a png shows, or a video's first frame: [index, seconds]
const firstFrame = (params) => params.format === 'png'
  ? [Math.round(params.atSec * params.fps), params.atSec]
  : [0, 0]

const createMediaRenderService = ({
  dataDir = DATA_DIR,
  runner = null,
  ffmpeg = defaultFfmpeg,
  quality = defaultQuality,
  broadcast = broadcastToOwner,
  maxPending = MAX_PENDING
} = {}) => {
  const rendersDir = path.join(dataDir, 'media', 'renders')
  const tmpRoot = path.join(rendersDir, '.tmp')
  // The default runner launches its chromium on first use
  let harness = runner
  const getRunner = () => harness || (harness = createHarnessRunner())

  const jobs = new Map() // queued, rendering, encoding and failed jobs; done renders live on disk
  const queue = []
  let running = null
  let idleWaiters = []
  let staleTempCleared = false

  const recordPath = (id) => path.join(rendersDir, `${id}.json`)
  // Messages shown to the owner name files relative to the data dir
  const publicMessage = (err) => String(err.message).split(dataDir).join('data')

  const publicJob = (job) => ({
    ...job.meta,
    id: job.id,
    status: job.status,
    progress: job.progress,
    ...(job.error ? { error: job.error, line: job.line } : {})
  })

  let lastProgressEmit = 0
  const emit = (payload) => broadcast(PROGRESS_EVENT, payload)
  const setStatus = (job, status, progress = job.progress) => {
    Object.assign(job, { status, progress })
    lastProgressEmit = Date.now()
    emit(publicJob(job))
  }
  const setProgress = (job, progress) => {
    job.progress = progress
    if (Date.now() - lastProgressEmit >= PROGRESS_INTERVAL_MS) setStatus(job, job.status)
  }

  const pendingCount = () => queue.length + (running ? 1 : 0)
  const assertRoom = () => {
    if (pendingCount() >= maxPending) throw new HttpError(429, `The render queue is full (${maxPending} renders); try again when one finishes`)
  }

  // isFfmpegAvailable never downloads; getFfprobePath is only reached once ffmpeg is known to exist
  const toolsAvailable = async () =>
    (await ffmpeg.isFfmpegAvailable()) && ffmpeg.getFfprobePath().then(() => true, () => false)

  const checkAudio = async (file) => {
    const { stdout } = await ffmpeg.runFfprobe([
      '-v', 'error', '-protocol_whitelist', 'file', '-select_streams', 'a:0',
      '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', `file:${file}`
    ]).catch(() => { throw new HttpError(422, `Could not read the audio file ${path.basename(file)}`) })
    if (!stdout.trim()) throw new HttpError(422, `${path.basename(file)} has no audio stream`)
  }

  // Loads the code and draws its first frame (the PNG), so code errors reach the caller before queueing
  const preflight = (params) => getRunner()
    .open(params, (h) => h.frame(...firstFrame(params)))
    .catch((err) => {
      if (err instanceof HttpError) throw err
      throw new HttpError(503, `Renderer unavailable: ${String(err.message).split('\n')[0]}`)
    })

  // options.source: who asked (e.g. "plugin:void-plugin-x"), kept in the record
  const start = async (input, { source = null } = {}) => {
    const params = validateRenderInput(input)
    assertRoom()
    // Mistakes in the request (audio path, code errors) are reported before a missing ffmpeg
    const audioPath = params.audio ? await resolveDataFile(dataDir, params.audio, 'audio') : null
    await preflight(params)
    if (params.format !== 'png' && !(await toolsAvailable())) {
      throw new HttpError(503, 'Video output needs ffmpeg and ffprobe, which were not found. Install ffmpeg (it includes ffprobe) and try again.')
    }
    if (audioPath) await checkAudio(audioPath)
    assertRoom()

    const { code, ...rest } = params
    const job = {
      id: newId(),
      status: 'queued',
      progress: 0,
      params,
      audioPath,
      meta: {
        ...rest,
        codeSha256: crypto.createHash('sha256').update(code).digest('hex'),
        ...(source ? { source } : {}),
        createdAt: new Date().toISOString()
      }
    }
    jobs.set(job.id, job)
    queue.push(job)
    console.log(`🎞️ Render ${job.id} queued: ${params.kind} -> ${params.format} ${params.width}x${params.height}, ${params.frames} frame(s)`)
    emit(publicJob(job))
    pump()
    return { id: job.id, status: job.status }
  }

  // One png frame rendered in memory (a preview): no job, no file. -> PNG Buffer
  const still = async (input) => {
    const params = validateRenderInput(input)
    if (params.format !== 'png') throw new HttpError(400, 'A still must use format png')
    return preflight(params)
  }

  const renderFrames = async (job, onFrame) => {
    const { params } = job
    await getRunner().open(params, async (h) => {
      if (params.format === 'png') return onFrame(await h.frame(...firstFrame(params)))
      for (let n = 0; n < params.frames; n++) {
        if (job.cancelled) throw new Error('Render cancelled')
        await onFrame(await h.frame(n, n / params.fps))
        setProgress(job, (n + 1) / params.frames)
      }
    })
  }

  const renderVideo = async (job, dir, output) => {
    const { format, fps } = job.params
    const bin = await ffmpeg.getFfmpegPath()
    const encoded = format === 'gif' ? path.join(dir, 'frames.mkv') : output
    const encoder = startEncoder(bin, encodeArgs({ format, fps, output: encoded, audio: job.audioPath }))
    job.encoder = encoder
    await renderFrames(job, (png) => encoder.write(png)).catch((err) => {
      encoder.kill()
      throw err
    })
    setStatus(job, 'encoding')
    await encoder.finish()
    if (format === 'gif') {
      const palette = path.join(dir, 'palette.png')
      await ffmpeg.runFfmpeg(gifPaletteArgs({ input: encoded, palette }))
      await ffmpeg.runFfmpeg(gifEncodeArgs({ input: encoded, palette, output }))
    }
  }

  // Quality results for a finished video; a failed analysis is reported, never fatal
  const analyze = async (file) => {
    const info = await quality.probeVideo(file).catch(() => null)
    const result = await quality.analyzeVideo(file).then(
      (q) => ({ quality: q, flashSafe: q.flash.passed }),
      (err) => ({ quality: null, flashSafe: null, qualityError: publicMessage(err) })
    )
    return { duration: info ? info.duration : null, outputWidth: info ? info.width : null, outputHeight: info ? info.height : null, ...result }
  }

  const run = async (job) => {
    const { format, width, height } = job.params
    const { ext, contentType } = FORMATS[format]
    const dir = path.join(tmpRoot, job.id)
    const output = path.join(dir, `${job.id}.${ext}`)
    const started = Date.now()
    setStatus(job, 'rendering')
    try {
      if (!staleTempCleared) {
        staleTempCleared = true
        await fsp.rm(tmpRoot, { recursive: true, force: true })
      }
      await fsp.mkdir(dir, { recursive: true })
      if (format === 'png') {
        await renderFrames(job, (png) => fsp.writeFile(output, png))
        setStatus(job, 'encoding', 1)
      } else {
        await renderVideo(job, dir, output)
      }
      const results = format === 'png'
        ? { duration: null, outputWidth: width, outputHeight: height, quality: null, flashSafe: null }
        : await analyze(output)
      const file = `${job.id}.${ext}`
      await fsp.rename(output, path.join(rendersDir, file))
      const { size } = await fsp.stat(path.join(rendersDir, file))
      const record = {
        ...job.meta,
        id: job.id,
        file,
        contentType,
        size,
        ...results,
        finishedAt: new Date().toISOString(),
        renderMs: Date.now() - started
      }
      await writeJsonAtomic(recordPath(job.id), record)
      jobs.delete(job.id)
      const flash = record.flashSafe === false ? ' ⚠️ fails the flash check' : ''
      console.log(`✅ Render ${job.id} done: ${file}, ${size} bytes in ${record.renderMs} ms${flash}`)
      emit({ ...record, status: 'done', progress: 1 })
    } catch (err) {
      if (job.cancelled) return
      Object.assign(job, { error: publicMessage(err), line: err.line ?? null })
      console.log(`❌ Render ${job.id} failed: ${job.error}`)
      setStatus(job, 'failed')
      const failed = [...jobs.values()].filter(j => j.status === 'failed')
      failed.slice(0, Math.max(0, failed.length - MAX_FAILED_KEPT)).forEach(j => jobs.delete(j.id))
    } finally {
      await fsp.rm(dir, { recursive: true, force: true })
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
    job.finished = run(job)
      .catch(err => console.log(`❌ Render ${job.id} cleanup failed: ${err.message}`))
      .finally(() => {
        running = null
        pump()
      })
  }

  // Resolves once nothing is queued or rendering
  const idle = () => (running || queue.length ? new Promise(resolve => idleWaiters.push(resolve)) : Promise.resolve())

  const readRecord = (id) => readJson(recordPath(id), null).catch(() => null)

  const list = async () => {
    const names = await fsp.readdir(rendersDir).catch((err) => {
      if (err.code === 'ENOENT') return []
      throw err
    })
    const records = await Promise.all(names.filter(n => RECORD_FILE.test(n)).map(n => readRecord(n.slice(0, -5))))
    const done = records.filter(Boolean).map(r => ({ ...r, status: 'done', progress: 1 }))
    return [...[...jobs.values()].map(publicJob), ...done]
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
  }

  const get = async (id) => {
    assertSafeId(id)
    const job = jobs.get(id)
    if (job) return publicJob(job)
    const record = await readRecord(id)
    return record ? { ...record, status: 'done', progress: 1 } : null
  }

  // -> { path, contentType, name } for a finished render, or null
  const file = async (id) => {
    assertSafeId(id)
    const record = await readRecord(id)
    const format = record && FORMATS[record.format]
    if (!format) return null
    const name = `${id}.${format.ext}`
    const full = path.join(rendersDir, name)
    const exists = await fsp.stat(full).then(s => s.isFile(), () => false)
    return exists ? { path: full, contentType: format.contentType, name } : null
  }

  // Cancels a queued or running job, or deletes a finished render. False when the id is unknown.
  const remove = async (id) => {
    assertSafeId(id)
    const job = jobs.get(id)
    if (job && job.status === 'queued') queue.splice(queue.indexOf(job), 1)
    if (job && job === running) {
      job.cancelled = true
      if (job.encoder) job.encoder.kill()
      await job.finished
    }
    jobs.delete(id)
    const names = [`${id}.json`, ...Object.values(FORMATS).map(f => `${id}.${f.ext}`)]
    const removed = await Promise.all(names.map(name => fsp.rm(path.join(rendersDir, name)).then(() => true, () => false)))
    const found = Boolean(job) || removed.some(Boolean)
    if (found) {
      console.log(`🗑️ Render ${id} deleted`)
      emit({ id, deleted: true })
    }
    return found
  }

  const close = () => (harness ? harness.close() : Promise.resolve())

  return { start, still, list, get, file, remove, idle, close }
}

let instance = null
const getMediaRenderService = () => instance || (instance = createMediaRenderService())
const close = () => (instance ? instance.close() : Promise.resolve())

module.exports = { createMediaRenderService, getMediaRenderService, close }
