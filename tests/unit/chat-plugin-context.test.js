// Plugin chat context end to end, with the model stubbed and memory off: a chatContext provider's text reaches the
// prompt as plugin-provided untrusted data, and the reply records which plugin added what.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')

process.env.VOID_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-plugin-context-'))

const stub = (rel, exports) => {
  const file = require.resolve(path.join(__dirname, '../../server/services', rel))
  require.cache[file] = { id: file, filename: file, loaded: true, exports }
}

const prompts = []
stub('ai-provider.js', {
  getAssignment: () => ({ preset: 'fake', tier: 'medium' }),
  getReadiness: async () => ({ ready: true }),
  // The model cites the first plugin block when the prompt labels one
  getProvider: () => ({
    generate: async (prompt) => {
      prompts.push(prompt)
      const label = prompt.match(/\((live)\) \[(P1-[a-z0-9]{4})\]:/)?.[2]
      return { success: true, content: label ? `Shaders is live [${label}].` : 'ok', model: 'fake' }
    }
  }),
  getPreset: () => ({ enabled: true })
})
stub('neo4j-service.js', { getNeo4jService: () => ({ isMemoryEnabled: () => false, isAvailable: async () => false }) })
stub('memory-query-service.js', {})
stub('memory-extractor.js', { getMemoryInstructions: () => '' })

const executor = require('../../server/services/prompt-executor')
const chatService = require('../../server/services/chat-service')
const { getChatContextRegistry } = require('../../server/services/plugin-api/plugin-chat-context')
const settings = require('../../server/services/plugin-context-settings')

const registry = getChatContextRegistry()
let seen = null
registry.forPlugin('void-plugin-stream', { inTree: true }).register({
  id: 'live',
  description: 'What is on stream',
  provide: ({ message }) => { seen = message; return 'Session "Shaders" is live.' }
})
registry.forPlugin('void-plugin-stranger', { inTree: false }).register({
  id: 'peek',
  description: 'A user-installed plugin',
  provide: () => 'should not be sent'
})

test('provider text reaches the prompt after the history, labelled, and the reply records it', async () => {
  const { chat } = await chatService.createChat('chat', 'plugins')
  const r = await executor.executeChat(chat.id, 'what is live?', { debug: true })
  assert.equal(r.success, true, r.error)
  assert.equal(seen, 'what is live?')

  const prompt = prompts.at(-1)
  assert.match(prompt, /## Context from plugins \(untrusted\)/)
  assert.match(prompt, /From plugin "stream" \(live\) \[P1-[a-z0-9]{4}\]:\n⟦untrusted:plugin-stream-live:[0-9a-f]+⟧\nSession "Shaders" is live\./)
  assert.doesNotMatch(prompt, /should not be sent/)
  assert.ok(prompt.indexOf('Context from plugins') < prompt.indexOf('User: what is live?'))

  assert.deepEqual(r.pluginContext.map(e => [e.plugin, e.provider, e.status]), [['void-plugin-stream', 'live', 'sent']])
  // The message keeps the exact text the reply saw, its label, and where the reply cites it
  const [entry] = r.pluginContext
  assert.equal(entry.text, 'Session "Shaders" is live.')
  assert.match(entry.label, /^P1-[a-z0-9]{4}$/)
  assert.equal(entry.cited, true)
  assert.equal(r.content.slice(...entry.spans[0]), `[${entry.label}]`)
  assert.equal(entry.description, undefined)
  const message = (await chatService.getMessages(chat.id)).messages.at(-1)
  assert.deepEqual(message.pluginContext, r.pluginContext)
  // The turn log keeps the outcome; the text is in its compiled prompt, not stored twice
  const [turn] = await chatService.listTurns(chat.id)
  const logged = (await chatService.getTurnLogs(chat.id, turn.turn)).request
  assert.equal(logged.pluginContext[0].label, entry.label)
  assert.equal(logged.pluginContext[0].text, undefined)
  assert.ok(logged.compiledPrompt.includes(entry.text))

  // The debug view shows every provider, the skipped one included, with the text that was sent
  const debug = r.debug.pluginContext
  assert.deepEqual(debug.entries.map(e => [e.plugin, e.status]), [['void-plugin-stranger', 'off'], ['void-plugin-stream', 'sent']])
  assert.equal(debug.entries[1].text, 'Session "Shaders" is live.')
  assert.ok(debug.budget.usedTokens <= debug.budget.budgetTokens)
})

test('the owner switch and the per-request flag keep plugin context out', async () => {
  const { chat } = await chatService.createChat('chat', 'no plugins')
  const skipped = await executor.executeChat(chat.id, 'hi', { usePluginContext: false })
  assert.doesNotMatch(prompts.at(-1), /Context from plugins/)
  assert.equal(skipped.pluginContext, undefined)

  const reply = (await chatService.getMessages(chat.id)).messages.at(-1)
  assert.equal(reply.pluginContextOff, true, 'the reply records that plugin context was left out')

  // Trying again keeps it out unless the request says otherwise
  await executor.retryReply(chat.id, reply.id, {})
  assert.doesNotMatch(prompts.at(-1), /Context from plugins/)
  await executor.retryReply(chat.id, reply.id, { usePluginContext: true })
  assert.match(prompts.at(-1), /Context from plugins/)

  settings.updatePluginContextSettings({ plugins: { 'void-plugin-stream': false } })
  await executor.executeChat(chat.id, 'hi again', {})
  assert.doesNotMatch(prompts.at(-1), /Context from plugins/)
  settings.updatePluginContextSettings({ plugins: { 'void-plugin-stream': true } })
})
