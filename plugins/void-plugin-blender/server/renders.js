// Renders: one Blender job each, kept as data/void-plugin-blender/renders/<id>.json (the request, status and
// results; 0600) plus <id>.png or <id>.mp4 once finished. A job works in work/<id>/ (removed afterwards):
// the validated job file, Blender's output and result.json.
//
// One render runs at a time, at most LIMITS.waiting wait behind it (429 beyond), LIMITS.kept are kept (409).
// A render goes queued -> rendering -> (encoding, for MP4) -> checking -> done | flagged | failed | cancelled.
// Every result goes through the media quality gates: a video that fails flash safety, or whose flash check
// cannot run, is "flagged" and its file is never served. Cancel takes a render off the waiting list, or kills
// the running Blender and its whole process tree. Status changes go to the owner's sockets as
// { id, status, progress? }. Renders left active by a restart are failed when the plugin loads.
const crypto = require('crypto')
const fsp = require('fs').promises
const path = require('path')
const { parseRenderRequest, frameCount } = require('./schema')
const { LIMITS: RUN_LIMITS, buildArgs, blenderEnv } = require('./blender')
const { bad, notFound, conflict, tooMany, unavailable } = require('./errors')

const LIMITS = Object.freeze({ waiting: 3, kept: 50 })
const RENDER_ID = /^render-\d{8}-[0-9a-f]{6}$/
const ACTIVE = ['queued', 'rendering', 'encoding', 'checking']
const FILE_MODE = 0o600
const OUTPUTS = { png: { ext: 'png', contentType: 'image/png' }, mp4: { ext: 'mp4', contentType: 'video/mp4' } }
// yuv420p needs even dimensions: pad odd sizes by one pixel
const MP4_ARGS = ['-vf', 'pad=ceil(iw/2)*2:ceil(ih/2)*2', '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-pix_fmt', 'yuv420p', '-movflags', '+faststart']
const SAVED_LINE = /\| Saved: '|^Saved: '/
const REFUSED = /^STUDIO_ERROR (.+)$/m

const newId = () => `render-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${crypto.randomBytes(3).toString('hex')}`

const checkId = (id) => {
  if (typeof id !== 'string' || !RENDER_ID.test(id)) throw bad('Invalid render id')
  return id
}

const lastLine = (text) => String(text).trim().split('\n').filter(Boolean).pop()?.slice(0, 300) || ''

// Blender's run result -> a plain failure reason
const runFailure = (result, timeoutMs) => {
  if (result.timedOut) return `Blender timed out after ${Math.round(timeoutMs / 1000)} s`
  if (result.overflow) return 'Blender printed more output than allowed and was stopped'
  const refused = REFUSED.exec(result.stderr)
  if (refused) return `The studio script refused the job: ${refused[1].trim()}`
  return `Blender failed (exit ${result.code ?? 'signal'}): ${lastLine(result.stderr) || lastLine(result.stdout) || 'no message'}`
}

// The quality gate results worth keeping with the render; issues as plain sentences
const summarize = (check) => check.kind === 'video'
  ? {
      kind: 'video',
      flashSafe: check.flashSafe,
      flash: { passed: check.flash.passed, maxFlashesPerSecond: check.flash.maxFlashesPerSecond, worstWindow: check.flash.worstWindow },
      score: check.score.score,
      issues: [...check.score.issues, ...check.sequence.issues.map(issue => issue.message)]
    }
  : { kind: 'image', passed: check.passed, issues: check.issues.map(issue => issue.message) }

class Cancelled extends Error {}

function createRenders ({ dir, workRoot, lib, blender, run, script, ffmpeg, media, emit, log, scrub = (text) => text, timeoutMs = RUN_LIMITS.renderTimeoutMs }) {
  const jsonPath = (id) => lib.resolveInside(dir, `${id}.json`)
  const read = (id) => lib.readJson(jsonPath(id), null)
  const patch = (id, changes) => lib.updateJson(jsonPath(id), null, (render) => ({ ...render, ...changes }), { mode: FILE_MODE })

  const ids = async () => (await fsp.readdir(dir).catch(() => []))
    .filter(name => name.endsWith('.json'))
    .map(name => name.slice(0, -5))
    .filter(id => RENDER_ID.test(id))

  // The running render: { id, handle, cancelled, progress }
  let current = null

  const setStatus = async (id, changes) => {
    const render = await patch(id, changes)
    emit({ id, status: render.status })
    return render
  }

  const ensureLive = (job) => {
    if (job.cancelled) throw new Cancelled()
  }

  // Blender -> still.png or frames/ in the work directory
  const runBlender = async (job, render, work) => {
    const found = await blender.detect()
    if (!found.available) throw unavailable(found.reason)
    const jobFile = path.join(work, 'job.json')
    await lib.writeFileAtomic(jobFile, JSON.stringify({ version: render.version, scene: render.scene, params: render.params }), { mode: FILE_MODE })
    const total = render.params.output === 'png' ? 1 : frameCount(render.params)
    job.progress = { done: 0, total }
    ensureLive(job)
    const onOutput = (line) => {
      if (!SAVED_LINE.test(line)) return
      job.progress = { done: Math.min(total, job.progress.done + 1), total }
      emit({ id: render.id, status: 'rendering', progress: job.progress })
    }
    job.handle = run(found.path, buildArgs({ script, jobFile }), { timeout: timeoutMs, env: blenderEnv(work), onOutput })
    const result = await job.handle.done
    job.handle = null
    ensureLive(job)
    if (!result.ok) throw new Error(runFailure(result, timeoutMs))
    const summary = await lib.readJson(path.join(work, 'result.json'), null)
    if (!summary) throw new Error('Blender finished without writing its result')
    return { engine: String(summary.engine), blenderVersion: found.version }
  }

  // frames/f_0001.png ... -> out (H.264 MP4)
  const encode = async (render, work, out) => {
    const frames = path.join(work, 'frames', 'f_%04d.png')
    await ffmpeg.runFfmpeg(['-v', 'error', '-y', '-framerate', String(render.params.fps), '-i', frames, ...MP4_ARGS, out])
  }

  // The quality gates -> the status and fields to record
  const gate = async (render, file) => {
    const video = render.params.output === 'mp4'
    const check = await media.check({ path: file }).then(summarize, (err) => ({ error: scrub(String(err.message)) }))
    if (check.error) {
      return video
        ? { status: 'flagged', quality: null, error: `The flash check could not run, so the video is held back: ${check.error}` }
        : { status: 'done', quality: null, qualityError: check.error }
    }
    if (video && !check.flashSafe) return { status: 'flagged', quality: check, error: 'The video fails the photosensitive flash check' }
    return { status: 'done', quality: check }
  }

  const produce = async (job, render) => {
    const work = lib.resolveInside(workRoot, render.id)
    const { ext, contentType } = OUTPUTS[render.params.output]
    const file = lib.resolveInside(dir, `${render.id}.${ext}`)
    const steps = async () => {
      const ran = await runBlender(job, render, work)
      if (render.params.output === 'mp4') {
        await setStatus(render.id, { status: 'encoding' })
        await encode(render, work, path.join(work, 'out.mp4'))
        ensureLive(job)
        await fsp.rename(path.join(work, 'out.mp4'), file)
      } else {
        await fsp.rename(path.join(work, 'still.png'), file)
      }
      await fsp.chmod(file, FILE_MODE)
      await setStatus(render.id, { status: 'checking' })
      const gated = await gate(render, file)
      ensureLive(job)
      const { size } = await fsp.stat(file)
      return { ...ran, ...gated, file: path.basename(file), contentType, size }
    }
    await fsp.mkdir(work, { recursive: true, mode: 0o700 })
    // A failed or cancelled render leaves no file; the work directory always goes
    return steps()
      .catch(async (err) => {
        await fsp.rm(file, { force: true })
        throw err
      })
      .finally(() => fsp.rm(work, { recursive: true, force: true }))
  }

  // ---- the job queue: one render at a time ----

  let chain = Promise.resolve()
  let waiting = 0

  const renderOne = async (id) => {
    const render = await read(id)
    if (!render || render.status !== 'queued') return
    const job = { id, handle: null, cancelled: false, progress: null }
    current = job
    await setStatus(id, { status: 'rendering', startedAt: new Date().toISOString() })
    const started = Date.now()
    await produce(job, render).then(
      async (result) => {
        const { status } = await setStatus(id, { ...result, renderMs: Date.now() - started, finishedAt: new Date().toISOString() })
        log.info(`${status === 'done' ? '✅' : '⚠️'} Render ${id} ${status}: ${render.scene} ${render.params.output} in ${Date.now() - started} ms`)
      },
      async (err) => {
        if (err instanceof Cancelled) {
          await setStatus(id, { status: 'cancelled', finishedAt: new Date().toISOString() })
          log.info(`🛑 Render ${id} cancelled`)
          return
        }
        const error = scrub(String(err.message))
        await setStatus(id, { status: 'failed', error, finishedAt: new Date().toISOString() })
        log.warn(`❌ Render ${id} failed: ${error}`)
      }
    ).finally(() => { current = null })
  }

  const enqueue = (id) => {
    waiting += 1
    chain = chain
      .then(() => {
        waiting -= 1
        return renderOne(id)
      })
      .catch(err => log.error(`❌ Render ${id} could not be recorded: ${err.message}`))
  }

  // ---- API ----

  // Renders a restart left active are failed, and leftover work directories removed
  const init = async () => {
    await fsp.mkdir(dir, { recursive: true, mode: 0o700 })
    await fsp.rm(workRoot, { recursive: true, force: true })
    await fsp.mkdir(workRoot, { recursive: true, mode: 0o700 })
    for (const id of await ids()) {
      const render = await read(id)
      if (ACTIVE.includes(render?.status)) await patch(id, { status: 'failed', error: 'Interrupted by a server restart; render it again' })
    }
  }

  const withProgress = (render) => (current && render && current.id === render.id && current.progress ? { ...render, progress: current.progress } : render)

  const list = async () => {
    const renders = await Promise.all((await ids()).map(read))
    return renders.filter(Boolean).map(withProgress).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
  }

  const get = async (id) => {
    const render = await read(checkId(id))
    if (!render) throw notFound('Render not found')
    return withProgress(render)
  }

  const create = async (body) => {
    const job = parseRenderRequest(body)
    const found = await blender.detect()
    if (!found.available) throw unavailable(found.reason)
    if (job.params.output === 'mp4' && !(await ffmpeg.ffmpegToolsAvailable())) {
      throw unavailable('MP4 output needs ffmpeg and ffprobe, which were not found. Install ffmpeg, or render a PNG still.')
    }
    if (waiting >= LIMITS.waiting) throw tooMany(`${LIMITS.waiting} renders are already waiting; try again when one finishes`)
    if ((await ids()).length >= LIMITS.kept) throw conflict(`At most ${LIMITS.kept} renders are kept; delete some first`)

    const render = { id: newId(), status: 'queued', ...job, createdAt: new Date().toISOString() }
    await lib.writeJsonAtomic(jsonPath(render.id), render, { mode: FILE_MODE })
    emit({ id: render.id, status: render.status })
    enqueue(render.id)
    return render
  }

  const cancel = async (id) => {
    const render = await get(id)
    if (!ACTIVE.includes(render.status)) throw conflict(`The render is ${render.status}; only a queued or running render can be cancelled`)
    if (current?.id === render.id) {
      current.cancelled = true
      current.handle?.kill()
      return { ...render, status: 'cancelled' }
    }
    return setStatus(render.id, { status: 'cancelled', finishedAt: new Date().toISOString() })
  }

  // -> { path, contentType, name } of a finished render's file (never of a flagged one)
  const fileOf = async (id) => {
    const render = await get(id)
    if (render.status === 'flagged') throw conflict('This video fails the flash check and is not offered')
    if (render.status !== 'done') throw conflict('The render has no file yet')
    return { path: lib.resolveInside(dir, render.file), contentType: render.contentType, name: render.file }
  }

  const remove = async (id) => {
    const render = await get(id)
    if (ACTIVE.includes(render.status)) throw conflict('The render is still active; cancel it first')
    if (render.file) await fsp.rm(lib.resolveInside(dir, render.file), { force: true })
    await fsp.rm(jsonPath(render.id), { force: true })
    emit({ id: render.id, status: 'deleted' })
    return render
  }

  return { init, list, get, create, cancel, fileOf, remove, idle: () => chain }
}

module.exports = { LIMITS, createRenders }
