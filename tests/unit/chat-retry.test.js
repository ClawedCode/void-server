// "Try again" on a chat reply, with the model stubbed: a new reply to the same question on a new branch, optionally
// from another preset, the replaced reply recorded as re-asked, and nothing in the tree rewritten.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')

process.env.VOID_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-retry-'))

const stub = (rel, exports) => {
  const file = require.resolve(path.join(__dirname, '../../server/services', rel))
  require.cache[file] = { id: file, filename: file, loaded: true, exports }
}

const PRESETS = ['fake', 'other', 'broken']
const prompts = []
let count = 0
stub('ai-provider.js', {
  getAssignment: () => ({ preset: 'fake', tier: 'medium' }),
  getReadiness: async (id) => (id === 'broken' ? { ready: false, reason: 'not running', fix: { kind: 'openSettings' } } : { ready: true }),
  getProvider: (id) => ({
    generate: async (prompt) => {
      prompts.push({ id, prompt })
      count += 1
      return { success: true, content: `answer ${count} from ${id}`, model: `${id}-model`, reasoning: `thought ${count}`, servedBy: id }
    }
  }),
  getPreset: (id) => (PRESETS.includes(id) ? { enabled: true } : null)
})
stub('neo4j-service.js', {
  getNeo4jService: () => ({ isMemoryEnabled: () => false, isAvailable: async () => false }),
  onNeo4jConnect: () => {}
})

const executor = require('../../server/services/prompt-executor')
const chatService = require('../../server/services/chat-service')
const { qualitySignals } = require('../../server/services/ai/quality-signals')

const setup = async () => {
  const { chat } = await chatService.createChat('chat', 'retry')
  await executor.executeChat(chat.id, 'first question', {})
  const second = await executor.executeChat(chat.id, 'second question', {})
  assert.equal(second.success, true, second.error)
  return { chatId: chat.id, reply: second.message }
}

test('a reply keeps the model reasoning apart from its text', async () => {
  const { reply } = await setup()
  assert.match(reply.content, /^answer \d+ from fake$/)
  assert.match(reply.thinking, /^thought \d+$/)
})

test('try again answers the same question on a new active branch, from another preset, and records re-asked', async () => {
  const { chatId, reply } = await setup()
  const before = await chatService.getChat(chatId)
  const question = before.messages[reply.parentId]

  const r = await executor.retryReply(chatId, reply.id, { providerOverride: 'other' })
  assert.equal(r.success, true, r.error)
  assert.equal(r.provider, 'other')
  assert.equal(r.branch.forkPointMessageId, question.id)
  assert.equal(r.branch.name, 'Try again 2')

  const after = await chatService.getChat(chatId)
  assert.equal(after.activeBranchId, r.branch.id)
  assert.equal(after.providerOverride, before.providerOverride, 'the chat keeps its own preset')
  // Additive: every message that was there is unchanged, the original branch still ends at the old reply
  for (const [id, msg] of Object.entries(before.messages)) assert.deepEqual(after.messages[id], msg)
  assert.equal(after.branches.find(b => b.id === before.activeBranchId).tipMessageId, reply.id)
  assert.equal(Object.keys(after.messages).length, Object.keys(before.messages).length + 1, 'one new message, no new question')

  const fresh = r.message
  assert.equal(fresh.parentId, question.id)
  assert.equal(fresh.retryOf, reply.id)
  assert.equal(fresh.servedBy, 'other')

  // The prompt held the history before the question and the question itself, not the replaced answer
  const prompt = prompts.at(-1).prompt
  assert.equal(prompts.at(-1).id, 'other')
  assert.ok(prompt.includes('second question'))
  assert.ok(!prompt.includes(reply.content), 'the replaced reply is not history')

  const signals = await qualitySignals.readLatest()
  const reasked = signals.find(s => s.kind === 're-asked' && s.messageId === reply.id)
  assert.ok(reasked, 'the replaced reply is recorded as re-asked')
  assert.equal(reasked.preset, 'fake')
  assert.equal(reasked.model, 'fake-model')
  assert.equal(signals.some(s => s.messageId === fresh.id), false, 'the new reply has no signal yet')
})

test('trying again twice numbers the branches and both replies stay siblings', async () => {
  const { chatId, reply } = await setup()
  const first = await executor.retryReply(chatId, reply.id, {})
  const second = await executor.retryReply(chatId, first.message.id, {})
  assert.equal(second.branch.name, 'Try again 3')
  const chat = await chatService.getChat(chatId)
  const siblings = Object.values(chat.messages).filter(m => m.parentId === reply.parentId)
  assert.deepEqual(siblings.map(m => m.id).sort(), [reply.id, first.message.id, second.message.id].sort())
})

test('a failed try again leaves the chat as it was and records nothing', async () => {
  const { chatId, reply } = await setup()
  const before = await chatService.getChat(chatId)
  const r = await executor.retryReply(chatId, reply.id, { providerOverride: 'broken' })
  assert.equal(r.success, false)
  assert.equal(r.code, 'PRESET_NOT_READY')
  const after = await chatService.getChat(chatId)
  assert.deepEqual(after.branches.map(b => b.id), before.branches.map(b => b.id))
  assert.equal(after.activeBranchId, before.activeBranchId)
  assert.deepEqual(Object.keys(after.messages).sort(), Object.keys(before.messages).sort())
  const signals = await qualitySignals.readLatest()
  assert.equal(signals.some(s => s.kind === 're-asked' && s.messageId === reply.id), false)
})

test('try again refuses user messages, unknown messages and unknown presets', async () => {
  const { chatId, reply } = await setup()
  await assert.rejects(executor.retryReply(chatId, reply.parentId, {}), { status: 400 })
  await assert.rejects(executor.retryReply(chatId, 'msg-nope', {}), { status: 404 })
  await assert.rejects(executor.retryReply('no-such-chat', reply.id, {}), { status: 404 })
  await assert.rejects(executor.retryReply(chatId, reply.id, { providerOverride: 'ghost' }), { status: 400 })
  const chat = await chatService.getChat(chatId)
  assert.equal(chat.branches.length, 1, 'no branch was left behind')
})
