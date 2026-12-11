// The deterministic fake embedder: hashed bag-of-words vectors, served through an Ollama-shaped fake
// fetch so the real EmbeddingService runs end to end without a model server.
const test = require('node:test')
const assert = require('node:assert/strict')

const { fakeEmbed, fakeOllamaFetch, createFakeEmbeddingService, DEFAULT_DIMENSION } = require('./helpers/fake-embedder')

const norm = (v) => Math.hypot(...v)
const cosine = (a, b) => a.reduce((sum, x, i) => sum + x * b[i], 0) / (norm(a) * norm(b))

test('fakeEmbed is deterministic, fixed-size and unit-length', () => {
  const v = fakeEmbed('The void hums softly')
  assert.equal(v.length, DEFAULT_DIMENSION)
  assert.deepEqual(fakeEmbed('The void hums softly'), v)
  assert.ok(Math.abs(norm(v) - 1) < 1e-12)
  assert.equal(fakeEmbed('x', 8).length, 8)
})

test('fakeEmbed ignores case, punctuation and word order', () => {
  assert.deepEqual(fakeEmbed('Cats, sofa!'), fakeEmbed('sofa cats'))
})

test('fakeEmbed of text without words is the zero vector', () => {
  assert.deepEqual(fakeEmbed('  ?! '), new Array(DEFAULT_DIMENSION).fill(0))
})

test('texts sharing words are closer than unrelated texts', () => {
  const q = fakeEmbed('cats purring on the sofa')
  assert.ok(cosine(q, fakeEmbed('cats purring on the warm sofa')) > cosine(q, fakeEmbed('a dog on the sofa')))
  assert.ok(cosine(q, fakeEmbed('a dog on the sofa')) > cosine(q, fakeEmbed('quarterly tax filing deadline')))
})

test('the real EmbeddingService runs against the fake: available, single, batch and dimension', async () => {
  const svc = createFakeEmbeddingService({ dimension: 32 })
  assert.equal(await svc.isAvailable(), true)
  assert.deepEqual(await svc.generateEmbedding('hello world'), fakeEmbed('hello world', 32))
  assert.deepEqual(await svc.generateEmbeddingsBatch(['a b', 'c']), [fakeEmbed('a b', 32), fakeEmbed('c', 32)])
  assert.equal(await svc.getDimension(), 32)
  const posted = svc.fetch.calls.filter(c => c.method === 'POST')
  assert.ok(posted.length >= 3)
  assert.ok(posted.every(c => c.model === 'nomic-embed-text'), 'the configured model is sent')
})

test('the fake fetch answers only the two Ollama endpoints it imitates', async () => {
  const fetchImpl = fakeOllamaFetch()
  assert.equal((await fetchImpl('http://fake/v1/chat/completions', { method: 'POST', body: '{}' })).ok, false)
  const models = await (await fetchImpl('http://fake/v1/models')).json()
  assert.deepEqual(models.data.map(m => m.id), ['nomic-embed-text'])
})

test('a fake with no embedding model listed leaves the service unavailable, like a bare Ollama', async () => {
  const svc = createFakeEmbeddingService({ models: ['llama3'] })
  assert.equal(await svc.isAvailable(), false)
  assert.equal(await svc.generateEmbedding('x'), null)
})
