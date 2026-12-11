// client/src/lib/imagegen.js: form fields come from the adapter's paramSpec, and form values become requests.
const test = require('node:test')
const assert = require('node:assert/strict')
const { ADAPTERS } = require('../../server/services/imagegen/adapters')

const load = () => import('../../client/src/lib/imagegen.js')
// As GET /api/imagegen/adapters serves them
const served = (id, defaults = {}) => {
  const a = ADAPTERS.find(x => x.id === id)
  return { id: a.id, label: a.label, kind: a.kind, paramSpec: a.paramSpec, sizes: a.sizes || null, enabled: true, defaults }
}

test('fields follow the paramSpec: unsupported parameters never show', async () => {
  const { numericFields, supports } = await load()
  assert.deepEqual(numericFields(served('http-sd')).map(f => f.name), ['width', 'height', 'steps', 'guidance', 'seed', 'count', 'strength'])
  assert.deepEqual(numericFields(served('comfy')).map(f => f.name), ['width', 'height', 'steps', 'guidance', 'seed', 'count'])
  const openai = numericFields(served('openai-images'))
  assert.deepEqual(openai.map(f => f.name), ['size', 'count'])
  assert.deepEqual(openai[0].options, ['1024x1024', '1536x1024', '1024x1536'])
  assert.equal(supports(served('openai-images'), 'negativePrompt'), false)
  assert.equal(supports(served('http-sd'), 'initImage'), true)
})

test('placeholders show the owner default, then the adapter default, and "random" for seeds', async () => {
  const { placeholderFor } = await load()
  const sd = served('http-sd', { steps: 30 })
  assert.equal(placeholderFor(sd, 'steps'), '30')
  assert.equal(placeholderFor(sd, 'guidance'), '7')
  assert.equal(placeholderFor(sd, 'seed'), 'random')
})

test('requests: numbers parsed, empty values left to the defaults, sizes split, strength only with a start image', async () => {
  const { buildRequest } = await load()
  const sd = served('http-sd')
  assert.deepEqual(buildRequest({ adapter: sd, prompt: ' a fox ', values: { steps: '25', seed: '', negativePrompt: ' ', strength: '0.5' } }),
    { adapter: 'http-sd', prompt: 'a fox', steps: 25 })
  assert.deepEqual(buildRequest({ adapter: sd, prompt: 'a fox', values: { strength: '0.5', negativePrompt: 'blur' }, initImage: 'data:image/png;base64,AAAA' }),
    { adapter: 'http-sd', prompt: 'a fox', negativePrompt: 'blur', strength: 0.5, initImage: 'data:image/png;base64,AAAA' })
  assert.deepEqual(buildRequest({ adapter: served('openai-images'), prompt: 'x', values: { size: '1536x1024', count: '2', steps: '9' } }),
    { adapter: 'openai-images', prompt: 'x', width: 1536, height: 1024, count: 2 })
})

test('a stored image round-trips into form values (copy params / use these settings)', async () => {
  const { imageParams, paramsToValues } = await load()
  const image = { adapter: 'openai-images', prompt: 'p', seed: null, params: { width: 1024, height: 1536, count: 1 } }
  assert.deepEqual(imageParams(image), { adapter: 'openai-images', prompt: 'p', width: 1024, height: 1536, count: 1 })
  assert.deepEqual(paramsToValues(image.params, served('openai-images')), { count: '1', size: '1024x1536' })
  const sdImage = { adapter: 'http-sd', prompt: 'q', negativePrompt: 'n', seed: 5, params: { width: 512, height: 512, steps: 20 } }
  assert.deepEqual(paramsToValues(imageParams(sdImage), served('http-sd')),
    { adapter: 'http-sd', prompt: 'q', negativePrompt: 'n', width: '512', height: '512', steps: '20', seed: '5' })
})
