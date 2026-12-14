// The known embedding models (server/services/embedding-models.js) and what the embeddings assignment card
// shows about them (client/src/components/ai/embeddingModels.js).
const test = require('node:test')
const assert = require('node:assert/strict')

const {
  KNOWN_EMBEDDING_MODELS,
  normalizeModelName,
  catalogEntry,
  looksLikeEmbeddingModel,
  allowedDimensions,
  truncateVector
} = require('../../server/services/embedding-models')

const loadClient = () => import('../../client/src/components/ai/embeddingModels.js')

test('model names are compared without the default :latest tag; other tags stay', () => {
  assert.equal(normalizeModelName('nomic-embed-text:latest'), 'nomic-embed-text')
  assert.equal(normalizeModelName('  mxbai-embed-large '), 'mxbai-embed-large')
  assert.equal(normalizeModelName('qwen3-embedding:0.6b'), 'qwen3-embedding:0.6b')
  assert.equal(normalizeModelName(''), null)
  assert.equal(normalizeModelName(undefined), null)
})

test('the catalog lists the suggested models with a native size and only sizes up to it', () => {
  const ids = KNOWN_EMBEDDING_MODELS.map(m => m.id)
  assert.ok(ids.includes('nomic-embed-text') && ids.includes('mxbai-embed-large'))
  assert.equal(new Set(ids).size, ids.length)
  for (const m of KNOWN_EMBEDDING_MODELS) {
    assert.ok(Number.isInteger(m.dimensions) && m.dimensions > 0, m.id)
    assert.ok(m.matryoshka.every(d => Number.isInteger(d) && d <= m.dimensions), m.id)
    assert.ok(m.matryoshka.length === 0 || m.matryoshka[0] === m.dimensions, `${m.id} lists its native size first`)
  }
  assert.equal(catalogEntry('nomic-embed-text:latest').dimensions, 768)
  assert.equal(catalogEntry('something-else'), null)
})

test('embedding models are told apart from chat models, including ones without "embed" in the name', () => {
  for (const name of ['nomic-embed-text:latest', 'all-minilm', 'bge-m3', 'paraphrase-multilingual', 'my-custom-embed']) {
    assert.equal(looksLikeEmbeddingModel(name), true, name)
  }
  for (const name of ['llama3.2', 'qwen3:8b', 'gemma3', '', null]) {
    assert.equal(looksLikeEmbeddingModel(name), false, String(name))
  }
})

test('only models trained for shorter vectors can be shortened', () => {
  assert.deepEqual(allowedDimensions('nomic-embed-text'), [768, 512, 256, 128, 64])
  assert.deepEqual(allowedDimensions('bge-m3'), [])
  assert.deepEqual(allowedDimensions('unknown-model'), [])
})

test('truncateVector keeps the first values and scales them to unit length', () => {
  const v = truncateVector([3, 4, 12, 0], 2)
  assert.deepEqual(v, [0.6, 0.8])
  assert.deepEqual(truncateVector([1, 2], 4), [1, 2], 'a shorter vector is left as it is')
  assert.deepEqual(truncateVector([0, 0, 1], 2), [0, 0], 'a zero head stays zero')
})

const models = {
  embedding: ['nomic-embed-text:latest', 'my-custom-embed'],
  catalog: KNOWN_EMBEDDING_MODELS.map(m => ({ ...m, installed: m.id === 'nomic-embed-text' })),
  configured: { 'nomic-embed-text': { dimensions: 256 } }
}

test('the model field suggests installed models first, then known ones, once each', async () => {
  const { modelSuggestions } = await loadClient()
  const list = modelSuggestions(models)
  assert.deepEqual(list.slice(0, 2), ['nomic-embed-text', 'my-custom-embed'])
  assert.ok(list.includes('mxbai-embed-large'))
  assert.equal(new Set(list).size, list.length)
  assert.deepEqual(modelSuggestions(null), [])
})

test('the card describes the typed model: size options, chosen size and whether it is installed', async () => {
  const { modelInfo, modelSummary } = await loadClient()
  const nomic = modelInfo(models, 'nomic-embed-text:latest')
  assert.equal(nomic.installed, true)
  assert.equal(nomic.configured, 256)
  assert.deepEqual(nomic.dimensionOptions, [768, 512, 256, 128, 64])
  assert.match(modelSummary(nomic), /768 dimensions .* installed$/)

  const mxbai = modelInfo(models, 'mxbai-embed-large')
  assert.equal(mxbai.installed, false)
  assert.equal(mxbai.configured, null)
  assert.match(modelSummary(mxbai), /not installed: pull it in the Runtimes tab/)

  const custom = modelInfo(models, 'my-custom-embed')
  assert.equal(custom.entry, null)
  assert.deepEqual(custom.dimensionOptions, [])
  assert.match(modelSummary(custom), /Not a model this server knows/)

  const offline = modelInfo({ ...models, error: 'Ollama is not reachable' }, 'mxbai-embed-large')
  assert.equal(offline.installed, null, 'unknown while Ollama is down')
  assert.doesNotMatch(modelSummary(offline), /installed/)
})

test('the client and the server normalise model names the same way', async () => {
  const client = await loadClient()
  for (const name of ['nomic-embed-text:latest', ' bge-m3 ', 'qwen3-embedding:4b']) {
    assert.equal(client.normalizeModelName(name), normalizeModelName(name))
  }
})
