// Deterministic fake embedder for unit tests. fakeEmbed hashes each lower-cased word into one of
// `dimension` buckets and normalises the counts to unit length, so texts that share words have a higher
// cosine similarity than texts that don't. fakeOllamaFetch serves it through the two OpenAI-compatible
// Ollama endpoints EmbeddingService calls (GET /models, POST /embeddings), so tests exercise the real
// service code via its fetchImpl seam without a model server.
const { EmbeddingService } = require('../../../server/services/embedding-service')

const DEFAULT_DIMENSION = 64
const DEFAULT_MODEL = 'nomic-embed-text'

// 32-bit FNV-1a
const hash = (word) => {
  let h = 0x811c9dc5
  for (const ch of word) h = Math.imul(h ^ ch.codePointAt(0), 0x01000193) >>> 0
  return h
}

const fakeEmbed = (text, dimension = DEFAULT_DIMENSION) => {
  const vector = new Array(dimension).fill(0)
  for (const word of String(text).toLowerCase().match(/[\p{L}\p{N}]+/gu) || []) vector[hash(word) % dimension] += 1
  const length = Math.hypot(...vector)
  return length ? vector.map(x => x / length) : vector
}

/**
 * @returns {Function & {calls: Array<{url: string, method: string, model?: string}>}} a fetch for EmbeddingService
 */
const fakeOllamaFetch = ({ dimension = DEFAULT_DIMENSION, models = [DEFAULT_MODEL] } = {}) => {
  const calls = []
  const reply = (ok, body) => ({ ok, status: ok ? 200 : 404, json: async () => body })
  const fetchImpl = async (url, { method = 'GET', body } = {}) => {
    const { pathname } = new URL(url)
    if (method === 'GET' && pathname.endsWith('/models')) {
      calls.push({ url, method })
      return reply(true, { data: models.map(id => ({ id })) })
    }
    if (method === 'POST' && pathname.endsWith('/embeddings')) {
      const { model, input } = JSON.parse(body)
      calls.push({ url, method, model })
      const texts = Array.isArray(input) ? input : [input]
      return reply(true, { data: texts.map((text, index) => ({ index, embedding: fakeEmbed(text, dimension) })) })
    }
    calls.push({ url, method })
    return reply(false, {})
  }
  return Object.assign(fetchImpl, { calls })
}

/** A real EmbeddingService (no ai-providers.json, empty env) whose HTTP calls go to fakeOllamaFetch. */
const createFakeEmbeddingService = (options = {}) => new EmbeddingService({
  env: {},
  getConfig: () => ({ presets: {}, assignments: {}, runtimes: {} }),
  fetchImpl: fakeOllamaFetch(options)
})

module.exports = { fakeEmbed, fakeOllamaFetch, createFakeEmbeddingService, DEFAULT_DIMENSION }
