const test = require('node:test')
const assert = require('node:assert/strict')
const { createPluginAi } = require('../../server/services/plugin-ai')

const fakeProvider = (result) => {
  const calls = []
  const provider = {
    calls,
    generate: async (prompt, options) => {
      calls.push({ prompt, options })
      if (result instanceof Error) throw result
      return result
    }
  }
  return provider
}

test('plugin-ai maps tier to modelType', async () => {
  const provider = fakeProvider({ success: true, content: 'hello' })
  const ai = createPluginAi(provider)

  assert.equal(await ai.generate('p1', { tier: 'deep', system: 'be terse' }), 'hello')
  await ai.generate('p2')

  assert.deepEqual(provider.calls, [
    { prompt: 'p1', options: { modelType: 'deep', systemPrompt: 'be terse' } },
    { prompt: 'p2', options: { modelType: 'medium', systemPrompt: undefined } }
  ])
})

test('plugin-ai provider failure is 503', async () => {
  const failed = createPluginAi(fakeProvider({ success: false, error: 'no key' }))
  await assert.rejects(failed.generate('x'), e => e.status === 503 && e.message === 'AI provider unavailable: no key')

  const thrown = createPluginAi(fakeProvider(new Error('Active provider "x" not available')))
  await assert.rejects(thrown.generate('x'), e => e.status === 503 && e.message === 'AI provider unavailable: Active provider "x" not available')

  const missing = createPluginAi(undefined)
  await assert.rejects(missing.generate('x'), e => e.status === 503 && e.message.startsWith('AI provider unavailable: '))
})

test('plugin-ai json mode parses fenced JSON', async () => {
  const fenced = createPluginAi(fakeProvider({ success: true, content: '```json\n{"a": [1, 2]}\n```\n' }))
  assert.deepEqual(await fenced.generate('x', { json: true }), { a: [1, 2] })

  const bareFence = createPluginAi(fakeProvider({ success: true, content: '```\n[{"b": true}]\n```' }))
  assert.deepEqual(await bareFence.generate('x', { json: true }), [{ b: true }])

  const plain = createPluginAi(fakeProvider({ success: true, content: '  {"c": "d"} ' }))
  assert.deepEqual(await plain.generate('x', { json: true }), { c: 'd' })

  const chatty = createPluginAi(fakeProvider({ success: true, content: 'Here you go:\n```json\n{"e": 1}\n```\nAnything else?' }))
  assert.deepEqual(await chatty.generate('x', { json: true }), { e: 1 })
})

test('plugin-ai json mode invalid is 502', async () => {
  for (const content of ['not json at all', '```json\n{oops}\n```', '', null]) {
    const ai = createPluginAi(fakeProvider({ success: true, content }))
    await assert.rejects(ai.generate('x', { json: true }), e => e.status === 502 && e.message === 'AI returned invalid JSON')
  }
})

test('plugin-ai tags calls with the plugin name for the usage ledger', async () => {
  const provider = fakeProvider({ success: true, content: 'ok' })
  await createPluginAi(provider, 'void-plugin-demo').generate('p', { tier: 'light' })
  assert.deepEqual(provider.calls[0].options, { modelType: 'light', systemPrompt: undefined, feature: 'plugin', plugin: 'void-plugin-demo' })
})

test('plugin-ai failures carry the error kind', async () => {
  const ai = createPluginAi(fakeProvider({ success: false, error: 'Too many requests', kind: 'rate-limit' }), 'void-plugin-demo')
  await assert.rejects(ai.generate('x'), e => e.status === 503 && e.kind === 'rate-limit')
})

test('the error handler includes an error kind when one is set', () => {
  const { errorHandler } = require('../../server/middleware/error-handler')
  const { HttpError } = require('../../server/lib/http-error')
  const err = Object.assign(new HttpError(503, 'AI provider unavailable: slow down'), { kind: 'rate-limit' })
  let sent
  const res = { headersSent: false, status (s) { this.code = s; return this }, json (b) { sent = b } }
  const log = console.error
  console.error = () => {}
  errorHandler(err, { method: 'GET', path: '/x' }, res)
  console.error = log
  assert.equal(res.code, 503)
  assert.deepEqual(sent, { success: false, error: 'AI provider unavailable: slow down', kind: 'rate-limit' })
})

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13])

test('plugin-ai passes validated images to the provider', async () => {
  const provider = fakeProvider({ success: true, content: 'a cat' })
  const ai = createPluginAi(provider, 'void-plugin-demo')
  assert.equal(await ai.generate('what is this?', { images: [{ data: PNG.toString('base64'), mimeType: 'image/gif' }] }), 'a cat')
  const { images, ...rest } = provider.calls[0].options
  assert.deepEqual(rest, { modelType: 'medium', systemPrompt: undefined, feature: 'plugin', plugin: 'void-plugin-demo' })
  assert.equal(images.length, 1)
  assert.equal(images[0].mimeType, 'image/png')
  assert.equal(images[0].base64, PNG.toString('base64'))
})

test('plugin-ai rejects bad images with a 400 before calling the provider', async () => {
  const provider = fakeProvider({ success: true, content: 'x' })
  const ai = createPluginAi(provider, 'void-plugin-demo')
  await assert.rejects(ai.generate('x', { images: [{ data: Buffer.from('<svg/>') }] }), e => e.status === 400 && /png, jpeg, webp or gif/.test(e.message))
  await assert.rejects(ai.generate('x', { images: Array.from({ length: 9 }, () => ({ data: PNG })) }), e => e.status === 400 && /At most 8/.test(e.message))
  await assert.rejects(ai.generate('x', { images: [{ path: '/etc/hosts' }] }), e => e.status === 400 && /outside/.test(e.message))
  await assert.rejects(ai.generate('x', { images: 'cat.png' }), e => e.status === 400)
  assert.equal(provider.calls.length, 0)
})

test('plugin-ai: a model that cannot see is a 503 carrying unsupported-input', async () => {
  const ai = createPluginAi(fakeProvider({ success: false, error: 'Preset "x" can\'t take images', kind: 'unsupported-input' }), 'void-plugin-demo')
  await assert.rejects(ai.generate('x', { images: [{ data: PNG }] }), e => e.status === 503 && e.kind === 'unsupported-input')
})
