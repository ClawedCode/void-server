/**
 * Plugin Media
 *
 * ctx.services.media for plugins that declare the "media" capability: the shared code-to-video
 * renderer (docs/MEDIA.md) and its quality gates. Renders a plugin starts are tagged with
 * source "plugin:<name>", and get/file/remove only see the plugin's own renders. render and still
 * answer 503 while the Renders feature is off. Starting and deleting renders is audited under the
 * plugin's name.
 */
const { HttpError } = require('../lib/http-error')

const FEATURE = 'renders'

function createPluginMedia({ service, quality, isEnabled, audit, pluginName }) {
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

  // One png frame in memory: { png, check } where check is the black/blank/contrast check of that
  // frame ({ passed, issues, metrics }), or null when the frame could not be decoded
  const still = async (input) => {
    assertEnabled()
    const png = await service.still(input)
    const frame = await Promise.resolve().then(() => quality.decodePng(png)).catch(() => null)
    if (!frame) return { png, check: null }
    const { passed, issues } = quality.assessFrameSequence([frame], { requireMotion: false })
    return { png, check: { passed, issues, metrics: quality.analyzeFrame(frame) } }
  }

  const file = async (id) => ((await get(id)) ? service.file(id) : null)

  const remove = async (id) => {
    if (!(await get(id))) return false
    const removed = await service.remove(id)
    if (removed) audit.record(req, 'media.render.delete', id)
    return removed
  }

  return { render, still, get, file, remove, checkGlsl: (code) => quality.checkGlslSource(code) }
}

module.exports = { createPluginMedia }
