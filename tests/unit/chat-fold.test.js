// Conversation folding: token estimate, coarse fold-boundary movement, byte-stable prompt prefix across
// turns, per-branch fold state, the fallback when summarising fails, and recollection memories.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')

// Own data dir: chat-service resolves its paths when it is first required.
process.env.VOID_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-fold-'))

const chatService = require('../../server/services/chat-service')
const chatFold = require('../../server/services/chat-fold')
const chatTree = require('../../server/services/chat-tree')

const quiet = { log: () => {} }

// A fake summariser: records every prompt and answers with a recollection naming the call number.
const fakeSummariser = () => {
  const calls = []
  const summarise = async (prompt) => {
    calls.push(prompt)
    return { success: true, content: `recollection #${calls.length}` }
  }
  return { calls, summarise }
}

const noMemory = { isAvailable: async () => false, createMemory: async () => { throw new Error('must not be called') } }

// 400 characters = 100 estimated tokens per message (plus the "User: " prefix).
const words = (n, tag) => `${tag} `.padEnd(n, 'x')

const newChat = async () => (await chatService.createChat('chat', 'Chat fold test')).chat.id

// Adds the user message, prepares the history the way the executor does, then adds the reply.
const turn = async (chatId, n, opts) => {
  const added = await chatService.addMessage(chatId, { role: 'user', content: words(400, `u${n}`) })
  const result = await chatFold.prepareHistory(chatId, { excludeMessageId: added.message.id, ...opts })
  await chatService.addMessage(chatId, { role: 'assistant', content: words(400, `a${n}`) })
  return result
}

// --- token estimate --------------------------------------------------------------------------------

test('estimateTokens is characters / 4, rounded up, for strings and arrays of lines', () => {
  assert.equal(chatFold.estimateTokens(''), 0)
  assert.equal(chatFold.estimateTokens('abcd'), 1)
  assert.equal(chatFold.estimateTokens('abcde'), 2)
  assert.equal(chatFold.estimateTokens(null), 0)
  // lines are joined with a newline, as the prompt builder joins chat history
  assert.equal(chatFold.estimateTokens(['abc', 'abcd']), 2)
})

// --- boundary planning ---------------------------------------------------------------------------

const msgs = (count, size = 400) => Array.from({ length: count }, (_, i) => ({
  id: `m${i}`, role: i % 2 ? 'assistant' : 'user', content: 'x'.repeat(size)
}))

test('planFold does nothing while the history fits the budget', () => {
  const plan = chatFold.planFold({ messages: msgs(10), state: null, budgetTokens: 5000 })
  assert.equal(plan.overBudget, false)
  assert.equal(plan.foldCount, 0)
  assert.equal(plan.tail.length, 10)
})

test('planFold moves the boundary in whole steps and leaves a recent tail', () => {
  // 30 messages of ~100 tokens against a 1000-token budget, step 4, keep at least 2
  const plan = chatFold.planFold({ messages: msgs(30), state: null, budgetTokens: 1000, step: 4, minTail: 2 })
  assert.equal(plan.overBudget, true)
  assert.equal(plan.foldCount % 4, 0, 'folds a whole number of steps')
  assert.ok(plan.foldCount >= 4)
  assert.ok(30 - plan.foldCount >= 2, 'keeps the minimum tail')
  // after the fold the tail sits at or under half the budget (hysteresis, so the next turns don't fold)
  assert.ok(chatFold.estimateTokens(plan.tail.slice(plan.foldCount).map(chatFold.formatMessage)) <= 500)
})

test('planFold never folds into the minimum tail', () => {
  const plan = chatFold.planFold({ messages: msgs(5, 4000), state: null, budgetTokens: 1000, step: 8, minTail: 4 })
  assert.equal(plan.overBudget, true)
  assert.equal(plan.foldCount, 1)
  const none = chatFold.planFold({ messages: msgs(3, 4000), state: null, budgetTokens: 1000, step: 8, minTail: 4 })
  assert.equal(none.foldCount, 0)
})

test('planFold counts the existing recollection and starts after its boundary', () => {
  const state = { boundaryMessageId: 'm9', recollection: 'r'.repeat(400) }
  const plan = chatFold.planFold({ messages: msgs(20), state, budgetTokens: 5000 })
  assert.equal(plan.boundaryIndex, 9)
  assert.deepEqual(plan.tail.map(m => m.id), msgs(20).slice(10).map(m => m.id))
})

// --- turns against a real chat --------------------------------------------------------------------

test('the boundary moves only in coarse steps and the summariser runs only when it moves', async () => {
  const chatId = await newChat()
  const { calls, summarise } = fakeSummariser()
  const opts = { budgetTokens: 1500, step: 6, minTail: 4, summarise, memory: noMemory, ...quiet }
  const boundaries = []
  for (let n = 0; n < 30; n++) {
    const r = await turn(chatId, n, opts)
    boundaries.push(r.fold.foldedCount)
  }
  const moves = boundaries.filter((b, i) => i > 0 && b !== boundaries[i - 1])
  assert.ok(moves.length >= 2, `boundary moved ${moves.length} times`)
  assert.equal(calls.length, moves.length + (boundaries[0] > 0 ? 1 : 0))
  // every move is a whole number of steps
  let prev = 0
  for (const b of boundaries) {
    assert.equal((b - prev) % 6, 0, `move from ${prev} to ${b}`)
    prev = b
  }
  // far fewer folds than turns
  assert.ok(calls.length < 30 / 3)
})

test('the history prefix is byte-identical between turns until the boundary moves', async () => {
  const chatId = await newChat()
  const { summarise } = fakeSummariser()
  const opts = { budgetTokens: 1500, step: 6, minTail: 4, summarise, memory: noMemory, ...quiet }
  let previous = null
  let stableTurns = 0
  for (let n = 0; n < 30; n++) {
    const r = await turn(chatId, n, opts)
    const text = r.lines.join('\n')
    if (previous && r.fold.foldedCount === previous.foldedCount) {
      assert.ok(text.startsWith(previous.text), `turn ${n}: earlier history is a prefix of this turn's`)
      stableTurns++
    }
    previous = { text, foldedCount: r.fold.foldedCount }
  }
  assert.ok(stableTurns > 20)
})

test('a recollection is stored once and reused verbatim on later turns', async () => {
  const chatId = await newChat()
  const { calls, summarise } = fakeSummariser()
  const opts = { budgetTokens: 1500, step: 6, minTail: 4, summarise, memory: noMemory, ...quiet }
  let firstFold = null
  for (let n = 0; n < 12; n++) {
    const r = await turn(chatId, n, opts)
    if (r.fold.folded && !firstFold) firstFold = { n, lines: r.lines }
  }
  assert.ok(firstFold, 'folded at least once')
  assert.equal(calls.length, 1)
  const chat = await chatService.getChat(chatId)
  const state = chat.folds['branch-main']
  assert.equal(state.recollection, 'recollection #1')
  assert.ok(chat.messages[state.boundaryMessageId], 'boundary is a real message')

  const again = await chatFold.prepareHistory(chatId, opts)
  assert.equal(again.lines[0], firstFold.lines[0], 'the recollection entry is the same bytes')
  assert.equal(calls.length, 1, 'no new summary without a boundary move')
})

test('the summary prompt carries the previous recollection and the messages being folded', async () => {
  const chatId = await newChat()
  const { calls, summarise } = fakeSummariser()
  const opts = { budgetTokens: 1500, step: 6, minTail: 4, summarise, memory: noMemory, ...quiet }
  for (let n = 0; n < 30; n++) await turn(chatId, n, opts)
  assert.ok(calls.length >= 2)
  assert.match(calls[0], /User: u0 /)
  assert.match(calls[1], /recollection #1/)
  assert.doesNotMatch(calls[1], /User: u0 /, 'already-folded messages are not sent again')
})

// --- branches ----------------------------------------------------------------------------------------

test('fold state is per branch and follows the active branch path', async () => {
  const chatId = await newChat()
  const { summarise } = fakeSummariser()
  const opts = { budgetTokens: 1500, step: 6, minTail: 4, summarise, memory: noMemory, ...quiet }
  for (let n = 0; n < 12; n++) await turn(chatId, n, opts)
  const mainState = (await chatService.getChat(chatId)).folds['branch-main']
  assert.ok(mainState)

  // Fork before the boundary: main's recollection covers messages this branch never had.
  const chat = await chatService.getChat(chatId)
  const mainPath = chatTree.getBranchMessages(chat, 'branch-main')
  const early = mainPath[1]
  const { branch } = await chatService.createBranch(chatId, { forkPointMessageId: early.id, name: 'early' })
  await chatService.setActiveBranch(chatId, branch.id)
  const r = await chatFold.prepareHistory(chatId, opts)
  assert.equal(r.fold.foldedCount, 0)
  assert.ok(!r.lines.some(l => l.includes('recollection #')), 'no recollection from another path')

  // Fork after the boundary: the branch shares main's folded prefix and inherits its recollection.
  const late = mainPath[mainPath.length - 1]
  const lateBranch = (await chatService.createBranch(chatId, { forkPointMessageId: late.id, name: 'late' })).branch
  await chatService.setActiveBranch(chatId, lateBranch.id)
  const inherited = await chatFold.prepareHistory(chatId, opts)
  assert.equal(inherited.fold.boundaryMessageId, mainState.boundaryMessageId)
  assert.match(inherited.lines[0], /recollection #1/)
  // and keeps its own copy, so later folds on main don't move this branch's prefix
  assert.deepEqual((await chatService.getChat(chatId)).folds[lateBranch.id].boundaryMessageId, mainState.boundaryMessageId)

  // Switching back to main uses main's own state.
  await chatService.setActiveBranch(chatId, 'branch-main')
  const back = await chatFold.prepareHistory(chatId, opts)
  assert.equal(back.fold.boundaryMessageId, mainState.boundaryMessageId)
})

test('deleting a branch drops its fold state and clearing messages drops all of it', async () => {
  const chatId = await newChat()
  const { summarise } = fakeSummariser()
  const opts = { budgetTokens: 1500, step: 6, minTail: 4, summarise, memory: noMemory, ...quiet }
  for (let n = 0; n < 12; n++) await turn(chatId, n, opts)
  const chat = await chatService.getChat(chatId)
  const tip = chat.branches[0].tipMessageId
  const { branch } = await chatService.createBranch(chatId, { forkPointMessageId: tip })
  await chatService.setActiveBranch(chatId, branch.id)
  await chatFold.prepareHistory(chatId, opts)
  assert.ok((await chatService.getChat(chatId)).folds[branch.id])
  await chatService.deleteBranch(chatId, branch.id)
  assert.equal((await chatService.getChat(chatId)).folds[branch.id], undefined)
  await chatService.clearMessages(chatId)
  assert.deepEqual((await chatService.getChat(chatId)).folds || {}, {})
})

test('getFoldView reports the fold the active branch would use', async () => {
  const chatId = await newChat()
  assert.equal(await chatFold.getFoldView(chatId), null)
  const { summarise } = fakeSummariser()
  const opts = { budgetTokens: 1500, step: 6, minTail: 4, summarise, memory: noMemory, ...quiet }
  for (let n = 0; n < 12; n++) await turn(chatId, n, opts)
  const view = await chatFold.getFoldView(chatId)
  assert.equal(view.recollection, 'recollection #1')
  assert.ok(view.boundaryMessageId)
  assert.ok(view.foldedCount > 0)
})

// --- failure fallback ---------------------------------------------------------------------------------

test('a failed summary falls back to the newest history within budget, logs, and retries next turn', async () => {
  const chatId = await newChat()
  const logs = []
  let fail = true
  let calls = 0
  const summarise = async () => {
    calls++
    if (fail) return { success: false, error: 'model offline' }
    return { success: true, content: 'recovered recollection' }
  }
  const opts = { budgetTokens: 1500, step: 6, minTail: 4, summarise, memory: noMemory, log: (m) => logs.push(m) }
  let failed = null
  for (let n = 0; n < 12 && !failed; n++) {
    const r = await turn(chatId, n, opts)
    if (r.fold.fallback) failed = r
  }
  assert.ok(failed, 'hit the fallback')
  assert.ok(chatFold.estimateTokens(failed.lines) <= 1500, 'truncated to the budget')
  const all = chatTree.getBranchMessages(await chatService.getChat(chatId), 'branch-main')
  // the newest messages survive; the oldest are dropped
  // all ends with the user message the prompt was for (not history) and its reply
  const lastHistory = all[all.length - 3]
  assert.ok(failed.lines[failed.lines.length - 1].includes(lastHistory.content))
  assert.ok(!failed.lines.some(l => l.startsWith('User: u0 ')))
  assert.ok(logs.some(l => /fold/i.test(l) && /model offline/.test(l)))
  assert.equal((await chatService.getChat(chatId)).folds?.['branch-main'], undefined, 'no fold state saved')

  // A throwing summariser is a failure too, never an exception out of prepareHistory.
  const thrown = await chatFold.prepareHistory(chatId, { ...opts, summarise: async () => { throw new Error('boom') } })
  assert.equal(thrown.fold.fallback, true)

  fail = false
  const before = calls
  const r = await turn(chatId, 99, opts)
  assert.equal(calls, before + 1, 'retried on a later turn')
  assert.equal(r.fold.folded, true)
  assert.match(r.lines[0], /recovered recollection/)
})

test('an empty summary counts as a failure', async () => {
  const chatId = await newChat()
  const opts = { budgetTokens: 1500, step: 6, minTail: 4, summarise: async () => ({ success: true, content: '  <think>hm</think> ' }), memory: noMemory, ...quiet }
  let fallback = false
  for (let n = 0; n < 12; n++) fallback = (await turn(chatId, n, opts)).fold.fallback || fallback
  assert.equal(fallback, true)
})

// --- memories ------------------------------------------------------------------------------------------

test('a new recollection is stored as a chat-fold memory tagged with the chat id', async () => {
  const chatId = await newChat()
  const created = []
  const memory = {
    isAvailable: async () => true,
    createMemory: async (data) => { created.push(data); return { id: `mem_${created.length}` } }
  }
  const { summarise } = fakeSummariser()
  const opts = { budgetTokens: 1500, step: 6, minTail: 4, summarise, memory, ...quiet }
  for (let n = 0; n < 12; n++) await turn(chatId, n, opts)
  assert.equal(created.length, 1)
  assert.equal(created[0].source, 'chat-fold')
  assert.ok(created[0].tags.includes(`chat:${chatId}`))
  assert.ok(created[0].tags.includes('chat-fold'))
  assert.equal(created[0].content.text, 'recollection #1')
  assert.equal((await chatService.getChat(chatId)).folds['branch-main'].memoryId, 'mem_1')
})

test('folding works without memories, and a failing memory store does not break it', async () => {
  for (const memory of [noMemory, { isAvailable: async () => true, createMemory: async () => { throw new Error('neo4j down') } }]) {
    const chatId = await newChat()
    const { summarise } = fakeSummariser()
    const opts = { budgetTokens: 1500, step: 6, minTail: 4, summarise, memory, ...quiet }
    let folded = false
    for (let n = 0; n < 12; n++) folded = (await turn(chatId, n, opts)).fold.folded || folded
    assert.equal(folded, true)
    const state = (await chatService.getChat(chatId)).folds['branch-main']
    assert.equal(state.recollection, 'recollection #1')
    assert.equal(state.memoryId, undefined)
  }
})

test('storeRecollectionMemory skips the store when memories are unavailable', async () => {
  let called = false
  const id = await chatFold.storeRecollectionMemory(
    { chatId: 'c1', branchId: 'b', recollection: 'r' },
    { isAvailable: async () => false, createMemory: async () => { called = true } }
  )
  assert.equal(id, null)
  assert.equal(called, false)
})

test('a recollection stored as a memory takes the chat space as its scope', async () => {
  const created = []
  const memory = { isAvailable: async () => true, createMemory: async (data) => { created.push(data); return { id: `mem_${created.length}` } } }
  const spaced = (await chatService.createChat('chat', 'Spaced fold', null, 'work')).chat.id
  const plain = await newChat()
  for (const chatId of [spaced, plain]) {
    const opts = { budgetTokens: 1500, step: 6, minTail: 4, summarise: fakeSummariser().summarise, memory, ...quiet }
    for (let n = 0; n < 12 && !created.some(c => c.tags.includes(`chat:${chatId}`)); n++) await turn(chatId, n, opts)
  }
  assert.equal(created.find(c => c.tags.includes(`chat:${spaced}`)).scope, 'space:work')
  assert.equal(created.find(c => c.tags.includes(`chat:${plain}`)).scope, 'shared')
})
