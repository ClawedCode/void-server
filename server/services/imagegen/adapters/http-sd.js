// A Stable-Diffusion-WebUI-style HTTP API on a machine the owner runs (localhost or the LAN):
// POST {baseUrl}/sdapi/v1/txt2img or /img2img with base64 images in and out; GET /sdapi/v1/sd-models for health.
const { request, imageFromBase64, normalizeBaseUrl, ImagegenError } = require('../http')
const { baseConfig, optionalText } = require('./shared')
const { MAX_SEED, MAX_PROMPT } = require('../params')

const LABEL = 'Stable Diffusion WebUI API'

const paramSpec = {
  negativePrompt: { type: 'text', maxLength: MAX_PROMPT, default: '' },
  width: { type: 'int', min: 64, max: 2048, step: 8, default: 512 },
  height: { type: 'int', min: 64, max: 2048, step: 8, default: 512 },
  steps: { type: 'int', min: 1, max: 150, step: 1, default: 20 },
  guidance: { type: 'number', min: 1, max: 30, step: 0.5, default: 7 },
  seed: { type: 'int', min: 0, max: MAX_SEED, step: 1, random: true },
  count: { type: 'int', min: 1, max: 4, step: 1, default: 1 },
  initImage: { type: 'image' },
  strength: { type: 'number', min: 0, max: 1, step: 0.05, default: 0.75 }
}

const adapter = {
  id: 'http-sd',
  label: LABEL,
  kind: 'self-hosted',
  paramSpec
}

adapter.validateConfig = (raw) => {
  const { input, ...common } = baseConfig(raw, adapter, ['baseUrl', 'model'])
  const baseUrl = common.enabled || input.baseUrl ? normalizeBaseUrl(input.baseUrl) : ''
  return { ...common, baseUrl, model: optionalText(input.model, 'model') }
}

adapter.checkHealth = (config, { signal } = {}) => {
  if (!config.baseUrl) return Promise.resolve({ ok: false, error: 'Set a base URL' })
  return request(`${config.baseUrl}/sdapi/v1/sd-models`, { label: LABEL, signal }).then(
    models => ({ ok: true, detail: `${Array.isArray(models) ? models.length : 0} models available` }),
    err => ({ ok: false, error: err.message })
  )
}

// info is a JSON string with seed / all_seeds; fall back to consecutive seeds from the one sent.
const seedsFrom = (info, seed, count) => {
  let parsed = null
  try {
    parsed = typeof info === 'string' ? JSON.parse(info) : info
  } catch {
    parsed = null
  }
  return Array.from({ length: count }, (_, i) => parsed?.all_seeds?.[i] ?? (parsed?.seed ?? seed) + i)
}

adapter.generate = async (params, { signal, config }) => {
  const img2img = Boolean(params.initImage)
  const body = {
    prompt: params.prompt,
    negative_prompt: params.negativePrompt,
    width: params.width,
    height: params.height,
    steps: params.steps,
    cfg_scale: params.guidance,
    seed: params.seed,
    batch_size: params.count,
    n_iter: 1,
    send_images: true,
    save_images: false,
    do_not_save_grid: true,
    ...(config.model && { override_settings: { sd_model_checkpoint: config.model } }),
    ...(img2img && { init_images: [params.initImage.buffer.toString('base64')], denoising_strength: params.strength })
  }
  const reply = await request(`${config.baseUrl}/sdapi/v1/${img2img ? 'img2img' : 'txt2img'}`, { label: LABEL, signal, method: 'POST', json: body })
  const encoded = Array.isArray(reply?.images) ? reply.images.slice(0, params.count) : []
  if (!encoded.length) throw new ImagegenError('bad-response', `${LABEL} returned no images`)
  const seeds = seedsFrom(reply.info, params.seed, encoded.length)
  return {
    images: encoded.map((text, i) => ({ ...imageFromBase64(text, LABEL), seed: seeds[i] })),
    meta: { model: config.model || null }
  }
}

module.exports = adapter
