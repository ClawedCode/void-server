// Image generation: the shared parameter validator checks every request against the adapter's paramSpec.
const test = require('node:test')
const assert = require('node:assert/strict')
const { validateParams, validateDefaults, MAX_PROMPT, MAX_COUNT } = require('../../server/services/imagegen/params')
const { ADAPTERS, getAdapter } = require('../../server/services/imagegen/adapters')
const { tinyPng } = require('./helpers/fake-http')

const sd = getAdapter('http-sd')
const comfy = getAdapter('comfy')
const openai = getAdapter('openai-images')
const fixedSeed = { random: () => 1234 }

const rejects = (fn, pattern) => assert.throws(fn, err => err.status === 400 && pattern.test(err.message))

test('every adapter has the interface fields and a paramSpec within the shared limits', () => {
  assert.deepEqual(ADAPTERS.map(a => a.id), ['http-sd', 'comfy', 'openai-images'])
  for (const adapter of ADAPTERS) {
    for (const field of ['id', 'label', 'kind']) assert.equal(typeof adapter[field], 'string', `${adapter.id}.${field}`)
    for (const fn of ['checkHealth', 'generate', 'validateConfig']) assert.equal(typeof adapter[fn], 'function', `${adapter.id}.${fn}`)
    assert.ok(adapter.paramSpec.width && adapter.paramSpec.height && adapter.paramSpec.count, `${adapter.id} sizes and count`)
    assert.ok(adapter.paramSpec.count.max <= MAX_COUNT)
    for (const [name, rule] of Object.entries(adapter.paramSpec)) {
      if ((rule.type !== 'int' && rule.type !== 'number') || rule.random) continue
      assert.ok(rule.min <= rule.default && rule.default <= rule.max, `${adapter.id}.${name} default in range`)
    }
  }
})

test('a minimal request fills in spec defaults and a random seed', () => {
  const params = validateParams({ prompt: '  a lighthouse at dusk ' }, sd, fixedSeed)
  assert.deepEqual(params, {
    prompt: 'a lighthouse at dusk', negativePrompt: '', width: 512, height: 512, steps: 20, guidance: 7, seed: 1234, count: 1
  })
  assert.equal(validateParams({ prompt: 'x', seed: -1 }, sd, fixedSeed).seed, 1234, '-1 asks for a random seed')
  assert.equal(validateParams({ prompt: 'x', seed: 99 }, sd, fixedSeed).seed, 99)
})

test('owner defaults sit between the spec defaults and the request', () => {
  const params = validateParams({ prompt: 'x', steps: 12 }, sd, { ...fixedSeed, defaults: { steps: 30, width: 768, negativePrompt: 'blur' } })
  assert.equal(params.steps, 12)
  assert.equal(params.width, 768)
  assert.equal(params.negativePrompt, 'blur')
})

test('prompts are required and capped', () => {
  rejects(() => validateParams({}, sd), /prompt/)
  rejects(() => validateParams({ prompt: '   ' }, sd), /prompt/)
  rejects(() => validateParams({ prompt: 'x'.repeat(MAX_PROMPT + 1) }, sd), /4000/)
  assert.equal(validateParams({ prompt: 'x'.repeat(MAX_PROMPT) }, sd, fixedSeed).prompt.length, MAX_PROMPT)
  rejects(() => validateParams({ prompt: 'x', negativePrompt: 'n'.repeat(MAX_PROMPT + 1) }, sd), /negativePrompt/)
  rejects(() => validateParams('a prompt', sd), /object/)
})

test('unknown parameters and parameters the adapter does not support are refused', () => {
  rejects(() => validateParams({ prompt: 'x', sampler: 'euler' }, sd), /Unknown parameter: sampler/)
  rejects(() => validateParams({ prompt: 'x', steps: 20 }, openai), /does not support steps/)
  rejects(() => validateParams({ prompt: 'x', negativePrompt: 'no' }, openai), /does not support negativePrompt/)
  rejects(() => validateParams({ prompt: 'x', initImage: 'AAAA' }, comfy), /does not support initImage/)
})

test('numbers must be numbers, whole where needed and within bounds', () => {
  rejects(() => validateParams({ prompt: 'x', steps: '20' }, sd), /steps must be a number/)
  rejects(() => validateParams({ prompt: 'x', steps: 20.5 }, sd), /steps must be a whole number/)
  rejects(() => validateParams({ prompt: 'x', steps: 0 }, sd), /steps must be from 1 to 150/)
  rejects(() => validateParams({ prompt: 'x', steps: 151 }, sd), /steps/)
  rejects(() => validateParams({ prompt: 'x', guidance: 31 }, sd), /guidance/)
  rejects(() => validateParams({ prompt: 'x', guidance: Number.NaN }, sd), /guidance/)
  rejects(() => validateParams({ prompt: 'x', seed: 2 ** 32 }, sd), /seed/)
  rejects(() => validateParams({ prompt: 'x', count: 5 }, sd), /count must be from 1 to 4/)
  rejects(() => validateParams({ prompt: 'x', count: 0 }, comfy), /count/)
  assert.equal(validateParams({ prompt: 'x', guidance: 7.26 }, sd, fixedSeed).guidance, 7.5, 'fractional values snap to the step')
})

test('sizes follow each adapter: multiples of 8 (http-sd), 64 (comfy) and a fixed list (openai-images)', () => {
  assert.equal(validateParams({ prompt: 'x', width: 520 }, sd, fixedSeed).width, 520)
  rejects(() => validateParams({ prompt: 'x', width: 513 }, sd), /width must be a multiple of 8/)
  rejects(() => validateParams({ prompt: 'x', width: 4096 }, sd), /width/)
  rejects(() => validateParams({ prompt: 'x', width: 520 }, comfy), /width must be a multiple of 64/)
  assert.equal(validateParams({ prompt: 'x', height: 768 }, comfy, fixedSeed).height, 768)

  assert.deepEqual(validateParams({ prompt: 'x' }, openai), { prompt: 'x', width: 1024, height: 1024, count: 1 })
  assert.equal(validateParams({ prompt: 'x', width: 1536, height: 1024 }, openai).width, 1536)
  rejects(() => validateParams({ prompt: 'x', width: 1536, height: 1536 }, openai), /size must be one of 1024x1024, 1536x1024, 1024x1536/)
  rejects(() => validateParams({ prompt: 'x', width: 512 }, openai), /width must be one of/)
})

test('img2img: the init image is sniffed, capped and needed for strength', () => {
  const png = tinyPng()
  const params = validateParams({ prompt: 'x', initImage: png.toString('base64'), strength: 0.5 }, sd, fixedSeed)
  assert.equal(params.initImage.mime, 'image/png')
  assert.ok(params.initImage.buffer.equals(png))
  assert.equal(params.strength, 0.5)
  assert.equal(validateParams({ prompt: 'x', initImage: `data:image/png;base64,${png.toString('base64')}` }, sd, fixedSeed).strength, 0.75)
  assert.equal(validateParams({ prompt: 'x', initImage: png }, sd, fixedSeed).initImage.mime, 'image/png', 'a Buffer works')
  rejects(() => validateParams({ prompt: 'x', strength: 0.5 }, sd), /strength needs initImage/)
  rejects(() => validateParams({ prompt: 'x', initImage: Buffer.from('GIF89a....').toString('base64') }, sd), /initImage/)
  rejects(() => validateParams({ prompt: 'x', initImage: 'not base64!' }, sd), /initImage/)
  rejects(() => validateParams({ prompt: 'x', initImage: png.toString('base64'), strength: 1.5 }, sd), /strength/)
})

test('owner defaults are checked against the spec; prompt and init image are not defaults', () => {
  assert.deepEqual(validateDefaults({ steps: 30, guidance: 6 }, sd), { steps: 30, guidance: 6 })
  assert.deepEqual(validateDefaults(undefined, sd), {})
  assert.throws(() => validateDefaults({ steps: 999 }, sd), /steps/)
  assert.throws(() => validateDefaults({ steps: 30 }, openai), /does not support steps/)
  assert.throws(() => validateDefaults({ prompt: 'x' }, sd), /prompt/)
  assert.throws(() => validateDefaults({ initImage: 'AAAA' }, sd), /initImage/)
  assert.throws(() => validateDefaults({ width: 1536, height: 1536 }, openai), /size/)
  assert.throws(() => validateDefaults([], sd), /object/)
})
