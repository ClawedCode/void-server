// Chat replies pass through the output policy only when an enabled rule applies to chat: revised with the
// chat's own provider, or replaced by the refusal when blocked. Real chat and policy services on a temp data
// dir; AI and memory services are fakes.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')

process.env.VOID_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-policy-'))

const stub = (rel, exports) => {
  const file = require.resolve(path.join(__dirname, '../../server/services', rel))
  require.cache[file] = { id: file, filename: file, loaded: true, exports }
}

const prompts = []
const extractedFrom = []
stub('ai-provider.js', {
  getAssignment: () => ({ preset: 'fake', tier: 'medium' }),
  getReadiness: async () => ({ ready: true }),
  getProvider: () => ({
    generate: async (prompt, options) => {
      prompts.push({ prompt, options })
      return { success: true, content: prompt.startsWith('Rewrite the reply') ? 'Call the front desk.' : 'Call 555-1234 now.', model: 'fake' }
    }
  }),
  getPreset: () => ({ enabled: true })
})
stub('neo4j-service.js', { getNeo4jService: () => ({ isMemoryEnabled: () => true, isAvailable: async () => false }) })
stub('memory-query-service.js', {
  retrieveRelevantMemories: async () => ({ memories: [], search: null }),
  formatMemoriesForPrompt: () => '',
  buildMemoryDebug: () => ({ memorySearch: null, memoriesRetrieved: [] })
})
stub('memory-extractor.js', {
  getMemoryInstructions: () => '',
  processResponse: async (response) => {
    extractedFrom.push(response)
    return { response, memoriesExtracted: 0, memoriesProposed: 0 }
  }
})

const executor = require('../../server/services/prompt-executor')
const chatService = require('../../server/services/chat-service')
const { getPolicyService, REFUSAL } = require('../../server/services/policy-service')

const phoneRule = (action) => ({ id: 'phone', name: 'No phone numbers', pattern: String.raw`\d{3}-\d{4}`, appliesTo: ['chat'], action })

test.beforeEach(() => { prompts.length = 0; extractedFrom.length = 0 })

test('with no rules the reply is untouched and the model is called once', async () => {
  await getPolicyService().saveRules([])
  const { chat } = await chatService.createChat('chat', 'no policy')
  const r = await executor.executeChat(chat.id, 'hello', {})
  assert.equal(r.success, true, r.error)
  assert.equal(r.content, 'Call 555-1234 now.')
  assert.equal(prompts.length, 1)
  assert.equal(r.policy, undefined)
})

test('a revise rule rewrites the reply with the chat provider before memories are extracted', async () => {
  await getPolicyService().saveRules([phoneRule('revise')])
  const { chat } = await chatService.createChat('chat', 'revise')
  const r = await executor.executeChat(chat.id, 'hello', {})
  assert.equal(r.content, 'Call the front desk.')
  assert.equal(prompts.length, 2)
  assert.equal(prompts[1].options.feature, 'policy-revise')
  assert.match(prompts[1].prompt, /- No phone numbers/)
  assert.deepEqual(extractedFrom, ['Call the front desk.'])
  assert.deepEqual(r.policy, { outcome: 'revised', attempts: 1, rules: ['phone'] })
  const stored = (await chatService.getMessages(chat.id)).messages.at(-1)
  assert.equal(stored.content, 'Call the front desk.')
  assert.deepEqual(stored.policy, { outcome: 'revised', attempts: 1, rules: ['phone'] })
})

test('a block rule answers the refusal', async () => {
  await getPolicyService().saveRules([phoneRule('block')])
  const { chat } = await chatService.createChat('chat', 'block')
  const r = await executor.executeChat(chat.id, 'hello', {})
  assert.equal(r.content, REFUSAL)
  assert.equal(prompts.length, 1)
  assert.deepEqual(r.policy, { outcome: 'blocked', attempts: 0, rules: ['phone'] })
})
