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
})

test('plugin-ai json mode invalid is 502', async () => {
  for (const content of ['not json at all', '```json\n{oops}\n```', '', null]) {
    const ai = createPluginAi(fakeProvider({ success: true, content }))
    await assert.rejects(ai.generate('x', { json: true }), e => e.status === 502 && e.message === 'AI returned invalid JSON')
  }
})
