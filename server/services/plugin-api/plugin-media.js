/**
 * Plugin Media
 *
 * ctx.services.media for plugins that declare the "media" capability: the shared code-to-video
 * renderer (docs/MEDIA.md) and its quality gates. Renders a plugin starts are tagged with
 * source "plugin:<name>", and get/file/remove only see the plugin's own renders. render and still
 * answer 503 while the Renders feature is off. Starting and deleting renders is audited under the
 * plugin's name. analyze asks the shared media analysis (docs/MEDIA.md, Analysis) about one of the
 * plugin's renders or a file in its own data directory, tagged with the plugin in the usage ledger and
 * with the answer through the "plugins" output-policy surface. check runs the quality gates on a file the
 * plugin made itself (inside its own data directory): the frame checks for a PNG, flash safety, the score and
 * the sequence checks for a video. It never downloads ffmpeg.
 */
const fsp = require('fs').promises
const path = require('path')
const { HttpError } = require('../../lib/http-error')
const { resolveDataFile } = require('../../lib/safe-path')
const { ffmpegToolsAvailable } = require('../ffmpeg-service')

const FEATURE = 'renders'
const VIDEO_EXTENSIONS = ['.mp4', '.webm', '.mov', '.mkv', '.gif']

function createPluginMedia({ service, quality, ffmpeg, analysis, isEnabled, audit, pluginName, dataDir }) {
  const source = `plugin:${pluginName}`
  const req = { auditActor: { type: 'plugin', label: pluginName } }

  const assertEnabled = () => {
    if (!isEnabled(FEATURE)) throw new HttpError(503, 'Renders are turned off (Settings › Features)')
  }

  // The render, or null when it does not exist or another plugin (or the owner) started it
  const get = async (id) => {
    const render = await service.get(id)
    return render && render.source === source ? render : null
  }

  // input: the render input of POST /api/media/renders. -> { id, status: 'queued' }
  const render = async (input) => {
    assertEnabled()
    const job = await service.start(input, { source })
    audit.record(req, 'media.render.create', job.id, { kind: input.kind, format: input.format })
    return job
  }

  // The black/blank/contrast check of one decoded frame: { passed, issues, metrics }
  const frameCheck = (frame) => {
    const { passed, issues } = quality.assessFrameSequence([frame], { requireMotion: false })
    return { passed, issues, metrics: quality.analyzeFrame(frame) }
  }

  // One png frame in memory: { png, check } where check is the frame check, or null when the frame could
  // not be decoded
  const still = async (input) => {
    assertEnabled()
    const png = await service.still(input)
    const frame = await Promise.resolve().then(() => quality.decodePng(png)).catch(() => null)
    return { png, check: frame ? frameCheck(frame) : null }
  }

  // A PNG or video inside the plugin's data directory through the quality gates.
  // PNG -> { kind: 'image', passed, issues, metrics }; video -> { kind: 'video', flashSafe, flash, score, sequence }.
  // 400/404 for a path outside or missing, 415 for another type, 422 when it cannot be decoded, 503 without ffmpeg.
  const check = async ({ path: requested } = {}) => {
    const file = await resolveDataFile(dataDir, requested)
    const ext = path.extname(file).toLowerCase()
    if (ext === '.png') {
      const frame = await fsp.readFile(file).then(quality.decodePng).catch(() => {
        throw new HttpError(422, `${path.basename(file)} is not a PNG the frame checks can decode`)
      })
      return { kind: 'image', ...frameCheck(frame) }
    }
    if (!VIDEO_EXTENSIONS.includes(ext)) throw new HttpError(415, 'Only PNG images and videos can be checked')
    if (!(await ffmpegToolsAvailable(ffmpeg))) {
      throw new HttpError(503, 'Video checks need ffmpeg and ffprobe, which were not found. Install ffmpeg (it includes ffprobe) and try again.')
    }
    const result = await quality.analyzeVideo(file).catch((err) => {
      throw err.code === 'MEDIA_DECODE_FAILED' ? new HttpError(422, err.message) : err
    })
    return { kind: 'video', flashSafe: result.flash.passed, ...result }
  }

  const file = async (id) => ((await get(id)) ? service.file(id) : null)

  const remove = async (id) => {
    if (!(await get(id))) return false
    const removed = await service.remove(id)
    if (removed) audit.record(req, 'media.render.delete', id)
    return removed
  }

  // target: { renderId } (a finished render of this plugin) or { path } (inside the plugin's data directory),
  // plus the analysis options { question, frames, preset }. -> { frames, audio, answer, preset }
  const analyze = async ({ renderId, path, ...options } = {}) => {
    if ((renderId === undefined) === (path === undefined)) throw new HttpError(400, 'Send either renderId or path')
    let target = null
    if (renderId !== undefined) {
      const found = await file(renderId)
      if (!found) throw new HttpError(404, 'The render is not finished, or not one of this plugin\'s')
      target = found.path
    } else {
      target = await resolveDataFile(dataDir, path)
    }
    return analysis().analyze(target, options, { tag: { feature: 'plugin', plugin: pluginName }, surface: 'plugins' })
  }

  return {
    render,
    still,
    get,
    file,
    remove,
    analyze,
    visionPresets: () => analysis().visionPresets(),
    checkGlsl: (code) => quality.checkGlslSource(code),
    check
  }
}

module.exports = { createPluginMedia }
