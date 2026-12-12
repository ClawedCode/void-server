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
  const chatId = (await chatService.createChat('chat', 'exec fold')).chat.id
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
  assert.ok((await chatService.getChat(chatId)).folds['branch-main'])
})

test('with folding off the history is the last maxHistory messages, as before', async () => {
  chatSettings.updateChatSettings({ folding: { enabled: false } })
  const before = summaries.length
  const chatId = (await chatService.createChat('chat', 'exec no fold')).chat.id
  for (let n = 0; n < 14; n++) await executor.executeChat(chatId, `plain ${n} `.padEnd(400, 'p'), { maxHistory: 6 })
  assert.equal(summaries.length, before)
  const last = prompts.at(-1)
  assert.doesNotMatch(last, /plain 9 /)
  assert.match(last, /plain 11 /)
  assert.equal((await chatService.getChat(chatId)).folds, undefined)
})

test('two messages sent to one chat at the same time are both stored, each with its own turn log', async () => {
  const chatId = (await chatService.createChat('chat', 'two tabs')).chat.id
  const [a, b] = await Promise.all([
    executor.executeChat(chatId, 'from tab one', {}),
    executor.executeChat(chatId, 'from tab two', {})
  ])
  assert.equal(a.success, true, a.error)
  assert.equal(b.success, true, b.error)

  const { messages } = await chatService.getMessages(chatId)
  assert.equal(messages.length, 4, 'both questions and both replies are on the branch')
  assert.deepEqual(messages.filter(m => m.role === 'user').map(m => m.content).sort(), ['from tab one', 'from tab two'])
  assert.equal(messages.filter(m => m.role === 'assistant').length, 2)

  const turns = (await chatService.listTurns(chatId)).map(t => t.turn).sort()
  assert.deepEqual(turns, [1, 2])
  const logs = await Promise.all(turns.map(turn => chatService.getTurnLogs(chatId, turn)))
  assert.deepEqual(logs.map(l => l.request.userMessage).sort(), ['from tab one', 'from tab two'])
  assert.ok(logs.every(l => l.response.success && l.memory))
})

test('a message to a chat deleted meanwhile fails as not found', async () => {
  const chatId = (await chatService.createChat('chat', 'short lived')).chat.id
  const pending = executor.executeChat(chatId, 'hello', {})
  await chatService.deleteChat(chatId)
  // either the turn finished first or it found the chat gone (a 404 HttpError, or a failed reply when it
  // went while the reply was written); it never brings the chat back
  const r = await pending.catch(err => {
    assert.equal(err.status, 404)
    return { success: false, error: err.message }
  })
  if (!r.success) assert.match(r.error, /not found/)
  assert.equal(await chatService.getChat(chatId), null)
  assert.equal(fs.existsSync(path.join(process.env.VOID_DATA_DIR, 'chats', chatId)), false)
})
