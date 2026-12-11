// Prompts are scrubbed at the provider choke point (ai-provider builds every provider).
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const bip39 = require('bip39')

const cfg = { presets: {}, assignments: {}, runtimes: {} }
const storeFile = require.resolve(path.join(__dirname, '../../server/services/ai/config-store.js'))
require.cache[storeFile] = {
  id: storeFile, filename: storeFile, loaded: true,
  exports: { MASK: '••••••••', loadAiConfig: () => cfg, getConfig: () => cfg, getAssignments: () => cfg.assignments }
}
const OpenAIProvider = require('../../server/services/providers/openai-provider')
const aiProvider = require('../../server/services/ai-provider')
const { registerSecret } = require('../../server/lib/scrub')

const secret = `outbound-secret-${'k3'.repeat(10)}`
registerSecret(secret)
const apiKey = ['sk', 'Qw8'.repeat(16)].join('-')

cfg.presets.p = {
  enabled: true, harness: 'direct', backend: 'openai-api', apiKey: 'k', models: { medium: 'm' },
  resolved: { wire: 'openai', endpoint: 'http://127.0.0.1:9/v1' }
}

test('prompt, system prompt and messages lose registered secrets and key shapes', async (t) => {
  const calls = []
  t.mock.method(OpenAIProvider.prototype, 'generate', async (prompt, options) => {
    calls.push({ prompt, options })
    return { success: true, content: 'ok' }
  })
  const provider = aiProvider.getProvider('p')
  const phrase = bip39.wordlists.english.slice(300, 312).join(' ')
  await provider.generate(`my key is ${apiKey} and ${secret}; ${phrase}`, {
    systemPrompt: `system ${secret}`,
    messages: [{ role: 'user', content: `history ${apiKey}` }, { role: 'assistant', content: 'plain reply' }],
    temperature: 0.2
  })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].prompt, `my key is [redacted:api-key] and [redacted:secret]; ${phrase}`)
  assert.equal(calls[0].options.systemPrompt, 'system [redacted:secret]')
  assert.deepEqual(calls[0].options.messages, [
    { role: 'user', content: 'history [redacted:api-key]' },
    { role: 'assistant', content: 'plain reply' }
  ])
  assert.equal(calls[0].options.temperature, 0.2)
})

test('ordinary prompts pass through unchanged', async (t) => {
  const calls = []
  t.mock.method(OpenAIProvider.prototype, 'generate', async (prompt, options) => {
    calls.push({ prompt, options })
    return { success: true, content: 'ok' }
  })
  const prompt = 'Summarize: the server restarted at 10:42 after a config change to /api/backup/config.'
  await aiProvider.getProvider('p').generate(prompt)
  assert.equal(calls[0].prompt, prompt)
})
