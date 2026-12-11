// Folding wired into executeChat: real prompt and chat services on a temp data dir, a fake AI provider
// and no memory system. Checks the compiled prompts stay prefix-stable across turns, the summary comes
// from the chat's configured AI, and the settings switch folding off.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')

process.env.VOID_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-fold-exec-'))

const stub = (rel, exports) => {
  const file = require.resolve(path.join(__dirname, '../../server/services', rel))
  require.cache[file] = { id: file, filename: file, loaded: true, exports }
}

const prompts = []
const summaries = []
const summaryOptions = []
const provider = {
  generate: async (prompt, options = {}) => {
    if (prompt.startsWith('Summarise the earlier part')) {
      summaries.push(prompt)
      summaryOptions.push(options)
      return { success: true, content: `summary ${summaries.length}` }
    }
    prompts.push(prompt)
    return { success: true, content: `reply ${prompts.length} `.padEnd(400, 'r'), model: 'fake' }
  }
}
stub('ai-provider.js', {
  getAssignment: () => ({ preset: 'fake', tier: 'medium' }),
  getReadiness: async () => ({ ready: true }),
  getProvider: () => provider,
  getPreset: () => ({ enabled: true })
})
stub('neo4j-service.js', { getNeo4jService: () => ({ isMemoryEnabled: () => false, isAvailable: async () => false }) })
stub('memory-query-service.js', {})
stub('memory-extractor.js', { getMemoryInstructions: () => '' })

const executor = require('../../server/services/prompt-executor')
const chatService = require('../../server/services/chat-service')
const chatSettings = require('../../server/services/chat-settings')

test('chat settings default to folding on and validate updates', () => {
  const defaults = chatSettings.getChatSettings()
  assert.equal(defaults.folding.enabled, true)
  assert.ok(defaults.folding.budgetTokens >= 1000)

  assert.equal(chatSettings.updateChatSettings({ folding: { budgetTokens: 'lots' } }).success, false)
  assert.equal(chatSettings.updateChatSettings({ folding: { budgetTokens: 10 } }).success, false)
  assert.equal(chatSettings.updateChatSettings({ folding: { enabled: 'yes' } }).success, false)

  const r = chatSettings.updateChatSettings({ folding: { budgetTokens: 1500 } })
  assert.equal(r.success, true)
  assert.deepEqual(chatSettings.getChatSettings().folding, { enabled: true, budgetTokens: 1500 })
  assert.ok(fs.existsSync(path.join(process.env.VOID_DATA_DIR, 'chat-settings.json')))
})

test('executeChat folds long chats and keeps the prompt prefix stable between folds', async () => {
  chatSettings.updateChatSettings({ folding: { enabled: true, budgetTokens: 1500 } })
  const chatId = chatService.createChat('chat', 'exec fold').chat.id
  const turns = []
  for (let n = 0; n < 24; n++) {
    const message = `message ${n} `.padEnd(400, 'm')
    const r = await executor.executeChat(chatId, message, {})
    assert.equal(r.success, true, r.error)
    turns.push({ prompt: prompts.at(-1), message, summaries: summaries.length })
  }
  assert.ok(summaries.length >= 1, 'folded at least once')
  // Summaries are their own feature in the AI usage ledger
  assert.ok(summaryOptions.every(o => o.feature === 'chat-fold'), JSON.stringify(summaryOptions))
  assert.ok(summaries.length <= 4, `folded ${summaries.length} times in 24 turns`)

  let stable = 0
  for (let i = 1; i < turns.length; i++) {
    const prev = turns[i - 1]
    if (turns[i].summaries !== prev.summaries) continue
    const stablePart = prev.prompt.slice(0, prev.prompt.lastIndexOf(`User: ${prev.message}`))
    assert.ok(turns[i].prompt.startsWith(stablePart), `turn ${i} keeps turn ${i - 1}'s prefix`)
    stable++
  }
  assert.ok(stable >= 18)

  const last = turns.at(-1).prompt
  assert.match(last, new RegExp(`summary ${summaries.length}`))
  assert.doesNotMatch(last, /message 0 /, 'the oldest messages are folded away')
  assert.ok(chatService.getChat(chatId).folds['branch-main'])
})

test('with folding off the history is the last maxHistory messages, as before', async () => {
  chatSettings.updateChatSettings({ folding: { enabled: false } })
  const before = summaries.length
  const chatId = chatService.createChat('chat', 'exec no fold').chat.id
  for (let n = 0; n < 14; n++) await executor.executeChat(chatId, `plain ${n} `.padEnd(400, 'p'), { maxHistory: 6 })
  assert.equal(summaries.length, before)
  const last = prompts.at(-1)
  assert.doesNotMatch(last, /plain 9 /)
  assert.match(last, /plain 11 /)
  assert.equal(chatService.getChat(chatId).folds, undefined)
})
