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

const PRESETS = ['fake', 'other', 'broken', 'slow']
// The 'slow' preset waits for release() before answering, so a test can act while a retry is in flight
let gate = null
const hold = () => { let release; gate = new Promise(r => { release = r }); return () => { gate = null; release() } }
const prompts = []
let count = 0
stub('ai-provider.js', {
  getAssignment: () => ({ preset: 'fake', tier: 'medium' }),
  getReadiness: async (id) => (id === 'broken' ? { ready: false, reason: 'not running', fix: { kind: 'openSettings' } } : { ready: true }),
  getProvider: (id) => ({
    generate: async (prompt) => {
      if (id === 'slow' && gate) await gate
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
const chatTree = require('../../server/services/chat-tree')

// The retry branch of a retry in flight, once startRetry has made it
const retryBranchOf = async (chatId) => {
  for (;;) {
    const branch = (await chatService.getChat(chatId)).branches.find(b => b.name.startsWith('Try again'))
    if (branch) return branch
    await new Promise(r => setTimeout(r, 5))
  }
}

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
  assert.equal(after.activeBranchId, r.branch.id, 'the retry branch is active once its reply is stored')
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

test('a message sent while a retry runs stays on the branch it was sent to, and the retry reply answers its question', async () => {
  const { chatId, reply } = await setup()
  const question = reply.parentId
  const release = hold()
  const retry = executor.retryReply(chatId, reply.id, { providerOverride: 'slow' })
  await retryBranchOf(chatId)
  const during = await chatService.getChat(chatId)
  assert.equal(during.activeBranchId, 'branch-main', 'the retry branch is not active before its reply lands')

  // Another tab sends a message meanwhile: it goes on main, after the old reply
  const sent = await executor.executeChat(chatId, 'third question', {})
  assert.equal(sent.success, true)
  release()
  const r = await retry
  assert.equal(r.success, true, r.error)

  const chat = await chatService.getChat(chatId)
  assert.equal(r.message.parentId, question, 'the retry reply is a child of its question')
  assert.deepEqual(chatTree.getBranchMessages(chat, r.branch.id).map(m => m.id).slice(-2), [question, r.message.id])
  const main = chatTree.getBranchMessages(chat, 'branch-main')
  assert.deepEqual(main.slice(-3).map(m => m.content), [reply.content, 'third question', sent.content], 'main is untouched')
  assert.equal(chat.activeBranchId, r.branch.id)
})

test('a retry branch that grew meanwhile is left alone: the reply goes on a fresh branch', async () => {
  const { chatId, reply } = await setup()
  const release = hold()
  const retry = executor.retryReply(chatId, reply.id, { providerOverride: 'slow' })
  const pending = await retryBranchOf(chatId)
  assert.equal(pending.name, 'Try again 2')
  // Something (an API client) adds a message to the retry branch while the model is answering
  const intruder = await chatService.addMessage(chatId, { role: 'user', content: 'an aside' }, { branchId: pending.id })
  release()
  const r = await retry
  assert.equal(r.success, true, r.error)
  assert.notEqual(r.branch.id, pending.id)
  assert.equal(r.branch.name, 'Try again 3')
  assert.equal(r.message.parentId, reply.parentId)
  const chat = await chatService.getChat(chatId)
  assert.equal(chat.branches.find(b => b.id === pending.id).tipMessageId, intruder.message.id, 'the grown branch keeps its tip')
})

test('two retries at once get different branch names and both answer the question', async () => {
  const { chatId, reply } = await setup()
  const [a, b] = await Promise.all([executor.retryReply(chatId, reply.id, {}), executor.retryReply(chatId, reply.id, {})])
  assert.equal(a.success && b.success, true)
  assert.deepEqual([a.branch.name, b.branch.name].sort(), ['Try again 2', 'Try again 3'])
  assert.equal(a.message.parentId, reply.parentId)
  assert.equal(b.message.parentId, reply.parentId)
})

test('stored reasoning is never sent back to the model, nor exported', async () => {
  const { chatId, reply } = await setup()
  assert.ok(reply.thinking)
  await executor.executeChat(chatId, 'fourth question', {})
  const prompt = prompts.at(-1).prompt
  assert.ok(prompt.includes(reply.content), 'the earlier reply is in the history')
  assert.ok(!prompt.includes(reply.thinking), 'its reasoning is not')
  assert.ok(!/thought \d+/.test(prompt))

  const exported = JSON.parse((await chatService.exportChat(chatId, 'json')).content)
  assert.ok(Object.values(exported.messages).every(m => !('thinking' in m)))
  assert.equal(exported.messages[reply.id].content, reply.content)
  assert.ok(!(await chatService.exportChat(chatId, 'markdown')).content.includes(reply.thinking))
  assert.ok((await chatService.getChat(chatId)).messages[reply.id].thinking, 'the chat itself keeps it')
})
