// The image generation adapters, in display order. Each one is
//   { id, label, kind, paramSpec, sizes?, validateConfig(raw), checkHealth(config, { signal, secrets }),
//     generate(params, { signal, config, secrets }) -> { images: [{ buffer, mime, seed? }], meta } }
// (see docs/IMAGEGEN.md). Options exist for tests: a fake OpenAI base URL and a fast ComfyUI poll.
const httpSd = require('./http-sd')
const { createComfyAdapter } = require('./comfy')
const { createOpenAiImagesAdapter } = require('./openai-images')

const createAdapters = ({ openaiBaseUrl, comfyPollMs } = {}) => [
  httpSd,
  createComfyAdapter({ pollMs: comfyPollMs }),
  createOpenAiImagesAdapter({ baseUrl: openaiBaseUrl })
]

const ADAPTERS = createAdapters()

const getAdapter = (id, adapters = ADAPTERS) => adapters.find(adapter => adapter.id === id) || null

module.exports = { ADAPTERS, createAdapters, getAdapter }
