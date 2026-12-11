// A ComfyUI-style backend: POST an API-format workflow to {baseUrl}/prompt, poll /history/{id}, fetch each output
// with /view?filename=…&subfolder=…&type=…. Health is GET /system_stats.
//
// Placeholders: a JSON string value that is exactly "{{name}}" is replaced by the value itself, typed (numbers stay
// numbers). The workflow is parsed JSON and filled in as a structure, so prompt text never becomes JSON syntax; a
// placeholder inside a longer string is left alone. Names: prompt, negative, seed, steps, cfg, width, height, count, model.
const { setTimeout: delay } = require('timers/promises')
const { request, imageFrom, normalizeBaseUrl, transportError, ImagegenError } = require('../http')
const { baseConfig, optionalText, isPlainObject } = require('./shared')
const { MAX_SEED, MAX_PROMPT } = require('../params')
const { HttpError } = require('../../../lib/http-error')

const LABEL = 'ComfyUI'
const DEFAULT_POLL_MS = 1000
const MAX_WORKFLOW_BYTES = 256 * 1024
const MAX_OUTPUTS = 4
const PLACEHOLDER = /^\{\{([a-z]+)\}\}$/
const PLACEHOLDERS = ['prompt', 'negative', 'seed', 'steps', 'cfg', 'width', 'height', 'count', 'model']
const PROMPT_ID = /^[A-Za-z0-9_-]{1,128}$/

const deepFreeze = (value) => {
  if (value && typeof value === 'object') Object.values(Object.freeze(value)).forEach(deepFreeze)
  return value
}

// A plain text-to-image graph: checkpoint, two prompts, an empty latent, one sampler, decode, save.
const BUILTIN_WORKFLOW = deepFreeze({
  1: { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: '{{model}}' } },
  2: { class_type: 'CLIPTextEncode', inputs: { text: '{{prompt}}', clip: ['1', 1] } },
  3: { class_type: 'CLIPTextEncode', inputs: { text: '{{negative}}', clip: ['1', 1] } },
  4: { class_type: 'EmptyLatentImage', inputs: { width: '{{width}}', height: '{{height}}', batch_size: '{{count}}' } },
  5: {
    class_type: 'KSampler',
    inputs: {
      model: ['1', 0],
      positive: ['2', 0],
      negative: ['3', 0],
      latent_image: ['4', 0],
      seed: '{{seed}}',
      steps: '{{steps}}',
      cfg: '{{cfg}}',
      sampler_name: 'euler',
      scheduler: 'normal',
      denoise: 1
    }
  },
  6: { class_type: 'VAEDecode', inputs: { samples: ['5', 0], vae: ['1', 2] } },
  7: { class_type: 'SaveImage', inputs: { images: ['6', 0], filename_prefix: 'imagegen' } }
})

// Every whole-string placeholder name in a JSON value.
const placeholdersIn = (value) => {
  if (typeof value === 'string') return PLACEHOLDER.test(value) ? [PLACEHOLDER.exec(value)[1]] : []
  if (Array.isArray(value)) return value.flatMap(placeholdersIn)
  if (isPlainObject(value)) return Object.values(value).flatMap(placeholdersIn)
  return []
}

// A new structure with each whole-string placeholder replaced by its value.
const fill = (value, values) => {
  if (typeof value === 'string') {
    const match = PLACEHOLDER.exec(value)
    return match && Object.hasOwn(values, match[1]) ? values[match[1]] : value
  }
  if (Array.isArray(value)) return value.map(item => fill(item, values))
  if (isPlainObject(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fill(v, values)]))
  return value
}

// An uploaded API-format workflow: { <node id>: { class_type, inputs } }, at most 256 KiB, with {{prompt}} and only known placeholders.
const validateWorkflow = (workflow) => {
  if (!isPlainObject(workflow) || !Object.keys(workflow).length) throw new HttpError(400, 'workflow must be a ComfyUI API-format object of nodes')
  if (Buffer.byteLength(JSON.stringify(workflow)) > MAX_WORKFLOW_BYTES) throw new HttpError(400, 'workflow must be at most 256 KiB')
  for (const [id, node] of Object.entries(workflow)) {
    if (!isPlainObject(node) || typeof node.class_type !== 'string' || !isPlainObject(node.inputs)) {
      throw new HttpError(400, `workflow node ${id} needs a class_type and an inputs object`)
    }
  }
  const names = placeholdersIn(workflow)
  const unknown = names.find(name => !PLACEHOLDERS.includes(name))
  if (unknown) throw new HttpError(400, `Unknown placeholder {{${unknown}}} in the workflow (known: ${PLACEHOLDERS.join(', ')})`)
  if (!names.includes('prompt')) throw new HttpError(400, 'The workflow needs a {{prompt}} placeholder')
  return workflow
}

const paramSpec = {
  negativePrompt: { type: 'text', maxLength: MAX_PROMPT, default: '' },
  width: { type: 'int', min: 64, max: 2048, step: 64, default: 512 },
  height: { type: 'int', min: 64, max: 2048, step: 64, default: 512 },
  steps: { type: 'int', min: 1, max: 150, step: 1, default: 20 },
  guidance: { type: 'number', min: 1, max: 30, step: 0.5, default: 7 },
  seed: { type: 'int', min: 0, max: MAX_SEED, step: 1, random: true },
  count: { type: 'int', min: 1, max: 4, step: 1, default: 1 }
}

const createComfyAdapter = ({ pollMs = DEFAULT_POLL_MS } = {}) => {
  const adapter = { id: 'comfy', label: LABEL, kind: 'self-hosted', paramSpec }

  adapter.validateConfig = (raw) => {
    const { input, ...common } = baseConfig(raw, adapter, ['baseUrl', 'model', 'workflow'])
    const baseUrl = common.enabled || input.baseUrl ? normalizeBaseUrl(input.baseUrl) : ''
    const workflow = input.workflow === undefined || input.workflow === null ? null : validateWorkflow(input.workflow)
    return { ...common, baseUrl, model: optionalText(input.model, 'model'), workflow }
  }

  const missingModel = (config) => !config.workflow && !config.model
  const MISSING_MODEL = 'Set a checkpoint name (model) for the built-in workflow, or upload a workflow'

  adapter.checkHealth = (config, { signal } = {}) => {
    if (!config.baseUrl) return Promise.resolve({ ok: false, error: 'Set a base URL' })
    return request(`${config.baseUrl}/system_stats`, { label: LABEL, signal }).then(
      stats => (missingModel(config)
        ? { ok: false, error: MISSING_MODEL }
        : { ok: true, detail: stats?.system?.comfyui_version ? `version ${stats.system.comfyui_version}` : 'reachable' }),
      err => ({ ok: false, error: err.message })
    )
  }

  const historyEntry = async (base, id, signal) => {
    const url = `${base}/history/${encodeURIComponent(id)}`
    for (;;) {
      const entry = (await request(url, { label: LABEL, signal }))?.[id]
      if (entry?.status?.status_str === 'error') {
        const failure = (entry.status.messages || []).find(m => Array.isArray(m) && m[0] === 'execution_error')?.[1]
        throw new ImagegenError('upstream', `${LABEL} failed to run the workflow${failure?.exception_message ? `: ${String(failure.exception_message).slice(0, 200)}` : ''}`)
      }
      if (entry?.status?.completed || (entry?.outputs && Object.keys(entry.outputs).length)) return entry
      await delay(pollMs, undefined, { signal }).catch(err => { throw transportError(LABEL, url, signal, err) })
    }
  }

  adapter.generate = async (params, { signal, config }) => {
    if (missingModel(config)) throw new ImagegenError('config', MISSING_MODEL, 409)
    const graph = fill(config.workflow || BUILTIN_WORKFLOW, {
      prompt: params.prompt,
      negative: params.negativePrompt,
      seed: params.seed,
      steps: params.steps,
      cfg: params.guidance,
      width: params.width,
      height: params.height,
      count: params.count,
      model: config.model
    })
    const queued = await request(`${config.baseUrl}/prompt`, { label: LABEL, signal, method: 'POST', json: { prompt: graph, client_id: 'imagegen' } })
    const id = queued?.prompt_id
    if (typeof id !== 'string' || !PROMPT_ID.test(id)) throw new ImagegenError('bad-response', `${LABEL} did not return a prompt id`)

    const entry = await historyEntry(config.baseUrl, id, signal)
    const files = Object.values(entry.outputs || {}).flatMap(output => (Array.isArray(output?.images) ? output.images : []))
    const saved = files.filter(f => f?.type === 'output')
    const chosen = (saved.length ? saved : files).slice(0, Math.min(params.count, MAX_OUTPUTS))
    if (!chosen.length) throw new ImagegenError('bad-response', `${LABEL} finished without any images`)

    const images = []
    for (const file of chosen) {
      const query = new URLSearchParams({ filename: String(file.filename ?? ''), subfolder: String(file.subfolder ?? ''), type: String(file.type ?? 'output') })
      const bytes = await request(`${config.baseUrl}/view?${query}`, { label: LABEL, signal, binary: true })
      images.push({ ...imageFrom(bytes, LABEL), seed: params.seed })
    }
    return { images, meta: { model: config.model || null, workflow: config.workflow ? 'uploaded' : 'built-in' } }
  }

  return adapter
}

module.exports = { createComfyAdapter, BUILTIN_WORKFLOW }
