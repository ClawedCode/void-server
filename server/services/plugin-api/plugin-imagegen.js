/**
 * Plugin Imagegen
 *
 * ctx.services.imagegen for plugins that declare the "imagegen" capability. generate(input) goes through the same
 * service as the owner's Images page: the owner's enabled adapters, their defaults, the shared parameter validator
 * and the one-at-a-time queue (a full queue is a 429). The call is audited under the plugin's name (prompt length
 * and hash only) and resolves once the images are stored, with each image's sidecar and absolute file path.
 */
const { HttpError } = require('../../lib/http-error')

function createPluginImagegen(service, pluginName) {
  const req = { auditActor: { type: 'plugin', label: pluginName } }

  // input: { adapter?, prompt, negativePrompt?, width?, height?, steps?, guidance?, seed?, count?, initImage?, strength? }
  const generate = async (input) => {
    const queued = await service.submit(input, { req, source: `plugin:${pluginName}` })
    const { job, records } = await service.waitFor(queued.id)
    if (job.status === 'failed') {
      throw Object.assign(new HttpError(job.kind === 'timeout' ? 504 : 502, `Image generation failed: ${job.error}`), { kind: job.kind })
    }
    return { jobId: job.id, images: records.map(record => ({ ...record, path: service.images.pathOf(record) })) }
  }

  return { generate }
}

module.exports = { createPluginImagegen }
