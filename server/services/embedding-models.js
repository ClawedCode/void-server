/**
 * Known Ollama embedding models
 *
 * What the server knows about the embedding models it suggests: their native vector size, how much text
 * they read, and the smaller sizes a model trained for it (Matryoshka representation learning) can be cut
 * to. Any other model Ollama serves still works: its size is learned from a probe embedding and it is
 * always used at that native size.
 *
 * - `dimensions`: the native vector size (informational; the server always measures it).
 * - `matryoshka`: the sizes the model can be shortened to, largest first, or none. Shortening keeps the
 *   first N values and scales the vector back to unit length, as these models were trained for.
 * - `context`: the tokens the model reads; longer text is cut by Ollama.
 *
 * Model names are compared without Ollama's default `:latest` tag, so `nomic-embed-text` and
 * `nomic-embed-text:latest` are the same model; any other tag (`qwen3-embedding:0.6b`) is its own model.
 */

const KNOWN_EMBEDDING_MODELS = [
  { id: 'nomic-embed-text', dimensions: 768, context: 8192, matryoshka: [768, 512, 256, 128, 64], note: 'Default. Long context, small and fast' },
  { id: 'mxbai-embed-large', dimensions: 1024, context: 512, matryoshka: [1024, 512, 256], note: 'Strong retrieval on short memories' },
  { id: 'embeddinggemma', dimensions: 768, context: 2048, matryoshka: [768, 512, 256, 128], note: 'Multilingual, small' },
  { id: 'snowflake-arctic-embed2', dimensions: 1024, context: 8192, matryoshka: [1024, 256], note: 'Multilingual, long context' },
  { id: 'snowflake-arctic-embed', dimensions: 1024, context: 512, matryoshka: [], note: 'English retrieval' },
  { id: 'bge-m3', dimensions: 1024, context: 8192, matryoshka: [], note: 'Multilingual, long context' },
  { id: 'bge-large', dimensions: 1024, context: 512, matryoshka: [], note: 'English retrieval' },
  { id: 'all-minilm', dimensions: 384, context: 256, matryoshka: [], note: 'Very small and fast; short text only' },
  { id: 'paraphrase-multilingual', dimensions: 768, context: 128, matryoshka: [], note: 'Multilingual sentences' }
]

// Name fragments of embedding models outside the list above, for telling them apart from chat models in
// Ollama's model list.
const EMBEDDING_NAME_HINTS = ['embed', 'minilm', 'bge-', 'paraphrase-']

/** A model name as recorded on memories: trimmed, without the default `:latest` tag. Null when empty. */
const normalizeModelName = (name) => {
  const trimmed = typeof name === 'string' ? name.trim() : ''
  if (!trimmed) return null
  return trimmed.endsWith(':latest') ? trimmed.slice(0, -':latest'.length) : trimmed
}

const catalogEntry = (name) => {
  const model = normalizeModelName(name)
  return KNOWN_EMBEDDING_MODELS.find(m => m.id === model) || null
}

const looksLikeEmbeddingModel = (name) => {
  const model = normalizeModelName(name)
  if (!model) return false
  if (catalogEntry(model)) return true
  const lower = model.toLowerCase()
  return EMBEDDING_NAME_HINTS.some(hint => lower.includes(hint))
}

/** The sizes a model may be shortened to (empty: only its native size). */
const allowedDimensions = (name) => catalogEntry(name)?.matryoshka || []

/**
 * Shorten a vector to `dimensions` values and scale it to unit length (Matryoshka truncation). A vector
 * that is not longer than `dimensions` is returned as it is.
 */
const truncateVector = (vector, dimensions) => {
  if (!Array.isArray(vector) || !Number.isInteger(dimensions) || vector.length <= dimensions) return vector
  const head = vector.slice(0, dimensions)
  const length = Math.hypot(...head)
  return length ? head.map(x => x / length) : head
}

module.exports = {
  KNOWN_EMBEDDING_MODELS,
  normalizeModelName,
  catalogEntry,
  looksLikeEmbeddingModel,
  allowedDimensions,
  truncateVector
}
