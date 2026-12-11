// The OpenAI Images API: POST {base}/images/generations with b64_json output. The API key comes from the encrypted
// secrets store (the secret named in the settings); it is registered with the scrubber and never logged or returned.
// The base URL is fixed to the real API; only tests pass another one.
const { HttpError } = require('../../../lib/http-error')
const { registerSecret } = require('../../../lib/scrub')
const { request, imageFromBase64, ImagegenError } = require('../http')
const { baseConfig, optionalText } = require('./shared')

const LABEL = 'OpenAI Images'
const DEFAULT_BASE_URL = 'https://api.openai.com/v1'
const DEFAULT_MODEL = 'gpt-image-1'
const DEFAULT_SECRET = 'OPENAI_API_KEY'
const MODEL = /^[A-Za-z0-9._:-]{1,64}$/
const SECRET_NAME = /^[A-Za-z0-9_.-]{1,80}$/
const SIZES = ['1024x1024', '1536x1024', '1024x1536']

const paramSpec = {
  width: { type: 'int', min: 1024, max: 1536, step: 1, values: [1024, 1536], default: 1024 },
  height: { type: 'int', min: 1024, max: 1536, step: 1, values: [1024, 1536], default: 1024 },
  count: { type: 'int', min: 1, max: 4, step: 1, default: 1 }
}

const createOpenAiImagesAdapter = ({ baseUrl = DEFAULT_BASE_URL } = {}) => {
  const adapter = { id: 'openai-images', label: LABEL, kind: 'cloud', paramSpec, sizes: SIZES }

  adapter.validateConfig = (raw) => {
    const { input, ...common } = baseConfig(raw, adapter, ['model', 'secretName'])
    const secretName = input.secretName || DEFAULT_SECRET
    if (typeof secretName !== 'string' || !SECRET_NAME.test(secretName)) {
      throw new HttpError(400, 'secretName must be a secret name (letters, digits, "_", "." and "-")')
    }
    return { ...common, model: optionalText(input.model, 'model', MODEL) || DEFAULT_MODEL, secretName }
  }

  const apiKey = async (config, secrets) => {
    const key = await secrets.get(config.secretName)
    if (!key) throw new ImagegenError('config', `No API key: set the secret "${config.secretName}" in Settings › General › Secrets`, 409)
    registerSecret(key)
    return key
  }

  adapter.checkHealth = async (config, { signal, secrets } = {}) => {
    const key = await apiKey(config, secrets).catch(err => err)
    if (key instanceof Error) return { ok: false, error: key.message }
    return request(`${baseUrl}/models/${encodeURIComponent(config.model)}`, { label: LABEL, signal, headers: { authorization: `Bearer ${key}` } }).then(
      () => ({ ok: true, detail: `model ${config.model}` }),
      err => ({ ok: false, error: err.message })
    )
  }

  adapter.generate = async (params, { signal, config, secrets }) => {
    const key = await apiKey(config, secrets)
    const body = {
      model: config.model,
      prompt: params.prompt,
      n: params.count,
      size: `${params.width}x${params.height}`,
      // gpt-image models always answer in base64; the older dall-e models need asking
      ...(config.model.startsWith('dall-e') && { response_format: 'b64_json' })
    }
    const reply = await request(`${baseUrl}/images/generations`, { label: LABEL, signal, method: 'POST', json: body, headers: { authorization: `Bearer ${key}` } })
    const data = Array.isArray(reply?.data) ? reply.data.slice(0, params.count) : []
    if (!data.length) throw new ImagegenError('bad-response', `${LABEL} returned no images`)
    if (data.some(item => typeof item?.b64_json !== 'string')) throw new ImagegenError('bad-response', `${LABEL} returned no image data (b64_json)`)
    return { images: data.map(item => imageFromBase64(item.b64_json, LABEL)), meta: { model: config.model } }
  }

  return adapter
}

module.exports = { createOpenAiImagesAdapter }
