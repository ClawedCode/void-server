// Chat persistence: writes to one chat at the same time never lose each other's work, the chat list
// comes from an index that is rebuilt from the chat files, chats stored by earlier versions still load,
// and turn logs are capped and readable by the owner. Real chat service on a temp data dir.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')

// Own data dir: chat-service resolves its paths when it is first required.
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-service-'))
process.env.VOID_DATA_DIR = dataDir
test.after(() => fs.rmSync(dataDir, { recursive: true, force: true }))

const chatService = require('../../server/services/chat-service')
const chatSettings = require('../../server/services/chat-settings')
const chatTree = require('../../server/services/chat-tree')
const ownerKey = require('../../server/services/owner-key-service').loadOrCreateKey(dataDir)

const chatsDir = path.join(dataDir, 'chats')
const indexPath = path.join(dataDir, 'chat-index.json')
const chatPath = (id) => path.join(chatsDir, id, 'chat.json')
const turnDir = (id, turn) => path.join(chatsDir, id, 'turns', String(turn).padStart(4, '0'))
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'))

const newChat = async (title = 'Chat service test') => (await chatService.createChat('chat', title)).chat.id
const titles = async () => (await chatService.listChats()).map(c => c.title)

// --- concurrent writes -----------------------------------------------------------------------------

test('messages added to one chat at the same time are all kept, in one chain', async () => {
  const chatId = await newChat()
  const results = await Promise.all(Array.from({ length: 40 }, (_, n) =>
    chatService.addMessage(chatId, { role: n % 2 ? 'assistant' : 'user', content: `message ${n}` })))
  assert.ok(results.every(r => r.success))

  const chat = await chatService.getChat(chatId)
  assert.equal(Object.keys(chat.messages).length, 40)
  const branch = chatTree.getBranchMessages(chat, 'branch-main')
  assert.equal(branch.length, 40, 'every message is on the branch path')
  assert.deepEqual(branch.map(m => m.content).sort(), Array.from({ length: 40 }, (_, n) => `message ${n}`).sort())
  // each write saw the one before it: the calls were queued in order, so the chain is in call order
  assert.deepEqual(branch.map(m => m.content), Array.from({ length: 40 }, (_, n) => `message ${n}`))
})

test('a rename, a branch, a fold state and messages written together all land', async () => {
  const chatId = await newChat('Before')
  const first = await chatService.addMessage(chatId, { role: 'user', content: 'first' })

  const [renamed, , branched, folded] = await Promise.all([
    chatService.updateChat(chatId, { title: 'After', space: 'work' }),
    chatService.addMessage(chatId, { role: 'assistant', content: 'reply' }),
    chatService.createBranch(chatId, { forkPointMessageId: first.message.id, name: 'side' }),
    chatService.setFoldState(chatId, 'branch-main', { boundaryMessageId: first.message.id, recollection: 'r' }),
    chatService.addMessage(chatId, { role: 'user', content: 'second' }),
    chatService.updateBranch(chatId, 'branch-main', { name: 'Trunk' })
  ])
  assert.equal(renamed.success, true)
  assert.equal(folded.success, true)

  const chat = await chatService.getChat(chatId)
  assert.equal(chat.title, 'After')
  assert.equal(chat.space, 'work')
  assert.deepEqual(chatTree.getBranchMessages(chat, 'branch-main').map(m => m.content), ['first', 'reply', 'second'])
  assert.deepEqual(chat.branches.map(b => b.name), ['Trunk', 'side'])
  assert.equal(chat.branches[1].id, branched.branch.id)
  assert.equal(chat.folds['branch-main'].recollection, 'r')
})

test('a refused change writes nothing and an unknown chat is not found', async () => {
  const chatId = await newChat()
  const before = fs.readFileSync(chatPath(chatId), 'utf8')
  assert.equal((await chatService.updateChat(chatId, { title: 'x', space: 'not ok' })).status, 400)
  assert.equal((await chatService.setActiveBranch(chatId, 'branch-missing')).success, false)
  await assert.rejects(chatService.deleteBranch(chatId, 'branch-main'), { status: 400, message: 'Cannot delete the main branch' })
  await assert.rejects(chatService.deleteBranch(chatId, 'branch-missing'), { status: 404, message: 'Branch "branch-missing" not found' })
  await assert.rejects(chatService.createBranch(chatId, { forkPointMessageId: 'msg-missing' }), { status: 404, message: 'Fork point message not found' })
  await assert.rejects(chatService.createBranch('chat-missing', {}), { status: 404, message: 'Chat "chat-missing" not found' })
  await assert.rejects(chatService.deleteBranch('chat-missing', 'b'), { status: 404, message: 'Chat "chat-missing" not found' })
  assert.equal(fs.readFileSync(chatPath(chatId), 'utf8'), before)

  for (const id of ['chat-missing', '..', '../chats', 'a/b', '', null]) {
    assert.equal(await chatService.getChat(id), null, String(id))
    assert.equal((await chatService.addMessage(id, { role: 'user', content: 'x' })).success, false, String(id))
    assert.equal((await chatService.deleteChat(id)).success, false, String(id))
    assert.equal(await chatService.getTurnLogs(id, 1), null, String(id))
  }
  assert.ok(fs.existsSync(chatPath(chatId)), 'a path-like id deletes nothing')
})

// --- the message tree ------------------------------------------------------------------------------

// main: u1 > a1 > u2 > a2;  side forks after a1: u3 > a3;  deep forks after u3: a4
const branchedChat = async () => {
  const chatId = await newChat('Tree')
  const add = async (role, content, branchId) => (await chatService.addMessage(chatId, { role, content }, { branchId })).message.id
  const u1 = await add('user', 'u1')
  const a1 = await add('assistant', 'a1')
  await add('user', 'u2')
  await add('assistant', 'a2')
  const side = (await chatService.createBranch(chatId, { forkPointMessageId: a1, name: 'side' })).branch.id
  const u3 = await add('user', 'u3', side)
  await add('assistant', 'a3', side)
  const deep = (await chatService.createBranch(chatId, { forkPointMessageId: u3 })).branch.id
  await add('assistant', 'a4', deep)
  return { chatId, u1, a1, u3, side, deep }
}
const contents = (chat, ids) => ids.map(id => chat.messages[id].content)

test('tree helpers walk paths, children, leaves and the nested tree', async () => {
  const { chatId, u1, a1, u3, side, deep } = await branchedChat()
  const chat = await chatService.getChat(chatId)

  assert.deepEqual(chatTree.getBranchMessages(chat, 'branch-main').map(m => m.content), ['u1', 'a1', 'u2', 'a2'])
  assert.deepEqual(chatTree.getBranchMessages(chat, side).map(m => m.content), ['u1', 'a1', 'u3', 'a3'])
  assert.deepEqual(chatTree.getBranchMessages(chat, deep).map(m => m.content), ['u1', 'a1', 'u3', 'a4'])
  assert.deepEqual(chatTree.getBranchMessages(chat, 'branch-missing'), [])
  assert.deepEqual(chatTree.getMessagePath(chat, u3), [u1, a1, u3])
  assert.deepEqual(chatTree.getMessagePath(chat, 'msg-missing'), [])
  assert.deepEqual(chatTree.getChildren(chat, a1).map(m => m.content), ['u2', 'u3'])
  assert.deepEqual(contents(chat, chatTree.getDescendants(chat, a1)), ['u2', 'a2', 'u3', 'a3', 'a4'])
  assert.equal(chatTree.countTurns(chat), 2)
  assert.equal(chatTree.countTurns(chat, deep), 2)
  assert.equal(chatTree.countTurns(chat, side), 2)
  assert.equal((await chatService.listBranches(chatId)).branches[2].name, 'Branch 3')

  const shape = (node) => [node.preview, ...node.children.map(shape)]
  assert.deepEqual(chatTree.getTreeStructure(chat).map(shape), [['u1', ['a1', ['u2', ['a2']], ['u3', ['a3'], ['a4']]]]])
  const long = { messages: { m: { id: 'm', parentId: null, role: 'user', content: 'x'.repeat(60) } } }
  assert.equal(chatTree.getTreeStructure(long)[0].preview, `${'x'.repeat(50)}...`)
  assert.deepEqual(chatTree.getTreeStructure({}), [])
})

test('deleting a branch with its messages keeps the messages other branches run through', async () => {
  const { chatId, side, deep } = await branchedChat()
  await chatService.setActiveBranch(chatId, side)

  // side's own messages are u3 and a3, but deep runs through u3
  const result = await chatService.deleteBranch(chatId, side, true)
  assert.equal(result.message, 'Deleted branch "side"')
  const chat = await chatService.getChat(chatId)
  assert.deepEqual(Object.values(chat.messages).map(m => m.content), ['u1', 'a1', 'u2', 'a2', 'u3', 'a4'])
  assert.equal(chat.activeBranchId, 'branch-main', 'the active branch falls back to main')
  assert.equal(chat.branches.find(b => b.id === 'branch-main').isActive, true)

  // without deleteMessages nothing is removed
  await chatService.deleteBranch(chatId, deep)
  assert.equal(Object.keys((await chatService.getChat(chatId)).messages).length, 6)

  const exported = await chatService.exportChat(chatId, 'markdown')
  assert.match(exported.content, /^# Tree\n\nTemplate: chat\n/)
  assert.match(exported.content, /Branch: Main \(4 messages\)/)
  assert.deepEqual(JSON.parse((await chatService.exportChat(chatId)).content), await chatService.getChat(chatId))
  assert.deepEqual(await chatService.getChatHistory(chatId, 2), ['User: u2', 'Assistant: a2'])
  assert.deepEqual((await chatService.getMessages(chatId, { offset: 1, limit: 2 })).messages.map(m => m.content), ['a1', 'u2'])
})

// --- the chat list and its index -------------------------------------------------------------------

test('listChats answers with the same entries as before, most recently updated first', async () => {
  const chatId = (await chatService.createChat('chat', 'Listed', 'preset-a', 'work')).chat.id
  await chatService.addMessage(chatId, { role: 'user', content: 'hello' })
  await chatService.addMessage(chatId, { role: 'assistant', content: 'hi' })
  await chatService.createBranch(chatId, { name: 'side' })

  const chats = await chatService.listChats()
  const stored = readJson(chatPath(chatId))
  assert.deepEqual(chats.find(c => c.id === chatId), {
    id: chatId,
    templateId: 'chat',
    title: 'Listed',
    createdAt: stored.createdAt,
    updatedAt: stored.updatedAt,
    messageCount: 2,
    providerOverride: 'preset-a',
    space: 'work',
    branchCount: 2
  })
  const times = chats.map(c => Date.parse(c.updatedAt))
  assert.deepEqual(times, [...times].sort((a, b) => b - a))
  assert.equal(chats[0].id, chatId)
})

test('the index is rebuilt when it is missing, unreadable or from another version', async () => {
  await newChat('Indexed')
  const expected = await chatService.listChats()
  assert.equal(readJson(indexPath).version, 1)

  for (const damage of [
    () => fs.rmSync(indexPath),
    () => fs.writeFileSync(indexPath, '{ not json'),
    () => fs.writeFileSync(indexPath, JSON.stringify({ version: 0, chats: { bogus: { meta: { id: 'bogus', title: 'Bogus' } } } })),
    () => fs.writeFileSync(indexPath, JSON.stringify([]))
  ]) {
    damage()
    assert.deepEqual(await chatService.listChats(), expected)
    assert.deepEqual(Object.keys(readJson(indexPath).chats).sort(), expected.map(c => c.id).sort())
  }
})

test('an unchanged chat is served from the index without reading the chat or rewriting the index', async () => {
  const chatId = await newChat('Cached')
  await chatService.listChats()

  // Only the index knows this title: it is used as long as chat.json is the file it was built from
  const index = readJson(indexPath)
  index.chats[chatId].meta.title = 'From the index'
  const tampered = JSON.stringify(index)
  fs.writeFileSync(indexPath, tampered)
  assert.ok((await titles()).includes('From the index'))
  assert.equal(fs.readFileSync(indexPath, 'utf8'), tampered, 'nothing changed, so nothing was saved')

  // The chat itself never came from the index
  assert.equal((await chatService.getChat(chatId)).title, 'Cached')
})

test('a stale index entry is replaced: writes through the service and edits behind its back', async () => {
  const chatId = await newChat('First title')
  assert.ok((await titles()).includes('First title'))

  // through the service
  await chatService.updateChat(chatId, { title: 'Second title' })
  await chatService.addMessage(chatId, { role: 'user', content: 'hello' })
  const listed = (await chatService.listChats()).find(c => c.id === chatId)
  assert.equal(listed.title, 'Second title')
  assert.equal(listed.messageCount, 1)

  // behind its back (a restored backup, a hand edit): the file no longer matches the entry
  const chat = readJson(chatPath(chatId))
  fs.writeFileSync(chatPath(chatId), JSON.stringify({ ...chat, title: 'Edited on disk, with a longer title' }))
  assert.ok((await titles()).includes('Edited on disk, with a longer title'))
  assert.equal(readJson(indexPath).chats[chatId].meta.title, 'Edited on disk, with a longer title')
})

test('deleted chats leave the list and the index; a folder without a chat is ignored', async () => {
  const kept = await newChat('Kept')
  const viaService = await newChat('Deleted through the service')
  const viaDisk = await newChat('Removed from disk')
  await chatService.listChats()

  assert.deepEqual(await chatService.deleteChat(viaService), { success: true, message: 'Deleted chat "Deleted through the service"' })
  assert.equal(fs.existsSync(path.join(chatsDir, viaService)), false)
  fs.rmSync(path.join(chatsDir, viaDisk), { recursive: true })
  fs.mkdirSync(path.join(chatsDir, 'not-a-chat', 'turns'), { recursive: true })

  const ids = (await chatService.listChats()).map(c => c.id)
  assert.ok(ids.includes(kept))
  assert.ok(!ids.includes(viaService) && !ids.includes(viaDisk) && !ids.includes('not-a-chat'))
  const indexed = Object.keys(readJson(indexPath).chats)
  assert.ok(indexed.includes(kept))
  assert.ok(!indexed.includes(viaService) && !indexed.includes(viaDisk))
  assert.equal((await chatService.deleteChat(viaService)).success, false)
})

test('a chat whose file cannot be parsed is left out of the list, not fatal to it', async () => {
  const good = await newChat('Readable')
  const bad = await newChat('Broken')
  fs.writeFileSync(chatPath(bad), '{ "id": ')
  fs.writeFileSync(path.join(chatsDir, 'legacy-broken.json'), '{ "id": ')

  const ids = (await chatService.listChats()).map(c => c.id)
  assert.ok(ids.includes(good))
  assert.ok(!ids.includes(bad))
  assert.ok(fs.existsSync(path.join(chatsDir, 'legacy-broken.json')), 'an unreadable single-file chat is left where it is')
  fs.rmSync(path.join(chatsDir, 'legacy-broken.json'))

  // repaired on disk: it is listed again; and a broken chat can still be deleted
  fs.writeFileSync(chatPath(bad), JSON.stringify({ schemaVersion: 2, id: bad, title: 'Repaired', messages: {}, branches: [] }))
  assert.ok((await titles()).includes('Repaired'))
  fs.writeFileSync(chatPath(bad), '{ "id": ')
  assert.equal((await chatService.deleteChat(bad)).success, true)
  assert.equal(fs.existsSync(path.join(chatsDir, bad)), false)
})

// --- chats stored by earlier versions --------------------------------------------------------------

test('a single-file chat with a message list is listed, moved into a folder and read as a tree', async () => {
  const legacy = {
    id: 'legacy-chat',
    templateId: 'chat',
    title: 'From an old version',
    createdAt: '2024-01-01T00:00:00.000Z',
    updatedAt: '2024-01-02T00:00:00.000Z',
    providerOverride: null,
    messages: [
      { role: 'user', content: 'old question', timestamp: '2024-01-01T00:00:01.000Z' },
      { role: 'assistant', content: 'old answer', timestamp: '2024-01-01T00:00:02.000Z', provider: 'p', model: 'm' }
    ]
  }
  fs.writeFileSync(path.join(chatsDir, 'legacy-chat.json'), JSON.stringify(legacy))

  const listed = (await chatService.listChats()).find(c => c.id === 'legacy-chat')
  assert.equal(listed.title, 'From an old version')
  assert.equal(listed.messageCount, 2)
  assert.equal(listed.branchCount, 1)
  assert.equal(fs.existsSync(path.join(chatsDir, 'legacy-chat.json')), false)
  assert.deepEqual(readJson(chatPath('legacy-chat')), legacy, 'moved as it was')

  // concurrent first reads migrate it once: both see the same message ids
  const [a, b] = await Promise.all([chatService.getChat('legacy-chat'), chatService.getChat('legacy-chat')])
  assert.equal(a.schemaVersion, 2)
  assert.deepEqual(a, b)
  assert.deepEqual(chatTree.getBranchMessages(a, 'branch-main').map(m => m.content), ['old question', 'old answer'])
  assert.equal(chatTree.getBranchMessages(a, 'branch-main')[1].model, 'm')
  assert.deepEqual(readJson(chatPath('legacy-chat')), a)

  // and it takes new messages like any other chat
  await chatService.addMessage('legacy-chat', { role: 'user', content: 'new question' })
  assert.equal((await chatService.getMessages('legacy-chat')).total, 3)
  assert.equal((await chatService.listChats()).find(c => c.id === 'legacy-chat').messageCount, 3)
})

test('a single-file chat is found by id before it was ever listed, and can be deleted', async () => {
  fs.writeFileSync(path.join(chatsDir, 'legacy-direct.json'), JSON.stringify({ id: 'legacy-direct', title: 'Direct', templateId: 'chat', messages: [] }))
  assert.equal((await chatService.getChat('legacy-direct')).title, 'Direct')
  assert.ok(fs.existsSync(chatPath('legacy-direct')))

  fs.writeFileSync(path.join(chatsDir, 'legacy-gone.json'), JSON.stringify({ id: 'legacy-gone', title: 'Gone', templateId: 'chat', messages: [] }))
  assert.deepEqual(await chatService.deleteChat('legacy-gone'), { success: true, message: 'Deleted chat "Gone"' })
  assert.equal(fs.existsSync(path.join(chatsDir, 'legacy-gone.json')), false)
  assert.equal(await chatService.getChat('legacy-gone'), null)
})

// --- turn logs -------------------------------------------------------------------------------------

const keepTurnLogs = (keep) => assert.equal(chatSettings.updateChatSettings({ turnLogs: { keep } }).success, true)
const loggedTurns = async (chatId) => (await chatService.listTurns(chatId)).map(t => t.turn)
// Turn folders written in the same instant have no order of their own: space them a minute apart
const age = (chatId, turn, minutesAgo) => {
  const when = new Date(Date.now() - minutesAgo * 60000)
  fs.utimesSync(turnDir(chatId, turn), when, when)
}

test('turn log retention is a validated chat setting that leaves the folding settings alone', () => {
  const folding = chatSettings.getChatSettings().folding
  assert.deepEqual(chatSettings.getChatSettings().turnLogs, { keep: 50 })
  for (const keep of [-1, 1.5, '5', 1001, null]) {
    assert.equal(chatSettings.updateChatSettings({ turnLogs: { keep } }).success, false, String(keep))
  }
  assert.equal(chatSettings.updateChatSettings({ turnLogs: 5 }).success, false)
  keepTurnLogs(7)
  assert.deepEqual(chatSettings.getChatSettings(), { folding, turnLogs: { keep: 7 } })
  assert.equal(chatSettings.updateChatSettings({ folding: { enabled: folding.enabled } }).settings.turnLogs.keep, 7)

  // a hand-edited value that makes no sense falls back to the default
  fs.writeFileSync(path.join(dataDir, 'chat-settings.json'), JSON.stringify({ turnLogs: { keep: 'all' } }))
  assert.equal(chatSettings.getChatSettings().turnLogs.keep, 50)
})

test('a turn log is read back in parts, and a new request for the same turn starts it over', async () => {
  keepTurnLogs(50)
  const chatId = await newChat()
  assert.deepEqual(await chatService.listTurns(chatId), [])
  assert.equal(await chatService.getTurnLogs(chatId, 1), null)

  await chatService.logTurn(chatId, 1, { request: { compiledPrompt: 'p1' }, response: { rawContent: 'r1' }, memory: { created: 0 } })
  assert.deepEqual(await chatService.getTurnLogs(chatId, 1), { request: { compiledPrompt: 'p1' }, response: { rawContent: 'r1' }, memory: { created: 0 } })
  const [listed] = await chatService.listTurns(chatId)
  assert.equal(listed.turn, 1)
  assert.ok(Date.parse(listed.updatedAt) > 0)

  // turn numbers restart after a clear and repeat across branches: the old turn's parts must not linger
  await chatService.logTurnRequest(chatId, 1, { compiledPrompt: 'p1 again' })
  assert.deepEqual(await chatService.getTurnLogs(chatId, 1), { request: { compiledPrompt: 'p1 again' } })
  await chatService.logTurnResponse(chatId, 1, { success: false, error: 'model offline' })
  assert.deepEqual(Object.keys(await chatService.getTurnLogs(chatId, 1)), ['request', 'response'])
})

test('clearing a chat removes its turn logs, and only that chat\'s', async () => {
  keepTurnLogs(50)
  const chatId = await newChat()
  const otherId = await newChat('Other')
  await chatService.logTurn(chatId, 1, { request: { compiledPrompt: 'recalled memory' } })
  await chatService.logTurn(otherId, 1, { request: { compiledPrompt: 'other' } })

  assert.equal((await chatService.clearMessages(chatId)).success, true)
  assert.deepEqual(await chatService.listTurns(chatId), [])
  assert.equal(await chatService.getTurnLogs(chatId, 1), null)
  assert.deepEqual(await loggedTurns(otherId), [1])

  // a failed clear (missing chat) leaves nothing to remove and does not throw; logging works again after a clear
  assert.equal((await chatService.clearMessages('chat-missing')).success, false)
  await chatService.logTurn(chatId, 1, { request: { compiledPrompt: 'fresh' } })
  assert.deepEqual(await chatService.getTurnLogs(chatId, 1), { request: { compiledPrompt: 'fresh' } })
})

test('only the most recent turn logs of a chat are kept', async () => {
  keepTurnLogs(3)
  const chatId = await newChat()
  const other = await newChat()
  await chatService.logTurnRequest(other, 1, { compiledPrompt: 'other chat' })

  for (let turn = 1; turn <= 6; turn++) {
    await chatService.logTurn(chatId, turn, { request: { compiledPrompt: `p${turn}` }, response: { rawContent: `r${turn}` } })
    assert.ok((await loggedTurns(chatId)).length <= 3)
  }
  assert.deepEqual(await loggedTurns(chatId), [6, 5, 4])
  assert.equal(await chatService.getTurnLogs(chatId, 3), null)
  assert.deepEqual(fs.readdirSync(path.join(chatsDir, chatId, 'turns')).sort(), ['0004', '0005', '0006'])
  assert.deepEqual(await loggedTurns(other), [1], 'the cap is per chat')

  // "most recent" is by when a turn was written, not by its number: after a clear the count starts over
  age(chatId, 4, 30)
  age(chatId, 5, 20)
  age(chatId, 6, 10)
  await chatService.logTurnRequest(chatId, 1, { compiledPrompt: 'after a clear' })
  assert.deepEqual(await loggedTurns(chatId), [1, 6, 5])

  // lowering the cap takes effect on the chat's next turn
  keepTurnLogs(1)
  await chatService.logTurnRequest(chatId, 2, { compiledPrompt: 'p2' })
  assert.deepEqual(await loggedTurns(chatId), [2])
})

test('with retention at 0 no turn logs are written, and a deleted chat is not brought back by a late log', async () => {
  keepTurnLogs(0)
  const chatId = await newChat()
  await chatService.logTurn(chatId, 1, { request: { compiledPrompt: 'p' }, response: { rawContent: 'r' }, memory: {} })
  assert.deepEqual(await chatService.listTurns(chatId), [])

  keepTurnLogs(50)
  await chatService.logTurnRequest(chatId, 1, { compiledPrompt: 'p' })
  await chatService.deleteChat(chatId)
  await chatService.logTurnResponse(chatId, 1, { rawContent: 'late' })
  assert.equal(fs.existsSync(path.join(chatsDir, chatId)), false)
})

// --- routes ----------------------------------------------------------------------------------------

test('turn log routes are owner only and the chat API keeps its response shapes', async (t) => {
  keepTurnLogs(50)
  const express = require('express')
  const app = express()
  app.use(express.json())
  app.use('/api/chat', require('../../server/routes/chat'))
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve) }))
  const base = `http://127.0.0.1:${server.address().port}/api/chat`
  const call = async (method, route, body, { owner = true } = {}) => {
    const headers = { 'content-type': 'application/json', ...(owner ? { authorization: `Bearer ${ownerKey}` } : {}) }
    const res = await fetch(`${base}${route}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(5000) })
    return { status: res.status, body: await res.json() }
  }

  const created = await call('POST', '', { templateId: 'chat', title: 'Route chat' })
  assert.equal(created.status, 201)
  const chatId = created.body.chat.id
  await chatService.addMessage(chatId, { role: 'user', content: 'hello' })
  await chatService.logTurn(chatId, 1, { request: { compiledPrompt: 'the whole prompt' }, response: { rawContent: 'reply' } })

  // turn logs
  assert.equal((await call('GET', `/${chatId}/turns`, undefined, { owner: false })).status, 401)
  assert.equal((await call('GET', `/${chatId}/turns/1`, undefined, { owner: false })).status, 401)
  const turns = await call('GET', `/${chatId}/turns`)
  assert.equal(turns.status, 200)
  assert.deepEqual(turns.body.turns.map(x => x.turn), [1])
  assert.equal(turns.body.keep, 50)
  const turn = await call('GET', `/${chatId}/turns/1`)
  assert.deepEqual(turn.body, { success: true, turn: 1, logs: { request: { compiledPrompt: 'the whole prompt' }, response: { rawContent: 'reply' } } })
  assert.equal((await call('GET', `/${chatId}/turns/2`)).status, 404)
  assert.equal((await call('GET', '/chat-missing/turns')).status, 404)
  assert.equal((await call('GET', '/chat-missing/turns/1')).status, 404)
  for (const bad of ['0', '-1', 'abc', '1.5', '..%2F0001']) {
    assert.equal((await call('GET', `/${chatId}/turns/${bad}`)).status, 400, bad)
  }

  // the rest of the chat API
  const list = await call('GET', '')
  assert.deepEqual(Object.keys(list.body), ['success', 'chats'])
  assert.equal(list.body.chats.find(c => c.id === chatId).messageCount, 1)
  const got = await call('GET', `/${chatId}`)
  assert.deepEqual(got.body.chat, await chatService.getChat(chatId))
  const messages = await call('GET', `/${chatId}/messages?limit=5`)
  assert.deepEqual(Object.keys(messages.body), ['success', 'messages', 'total', 'branchId'])
  const branch = await call('POST', `/${chatId}/branch`, { name: 'side' })
  assert.equal(branch.status, 201)
  assert.deepEqual(Object.keys(branch.body), ['success', 'branch', 'chat'])
  assert.equal((await call('POST', `/${chatId}/branch`, { forkPointMessageId: 'msg-missing' })).status, 404)
  const branches = await call('GET', `/${chatId}/branches`)
  assert.deepEqual(branches.body.branches.map(b => [b.name, b.messageCount]), [['Main', 1], ['side', 0]])
  const tree = await call('GET', `/${chatId}/tree`)
  assert.deepEqual(Object.keys(tree.body), ['success', 'tree', 'branches', 'activeBranchId'])
  assert.equal(tree.body.tree[0].preview, 'hello')
  assert.equal((await call('PUT', `/${chatId}/branch/${branch.body.branch.id}`, { setActive: true })).body.chat.activeBranchId, branch.body.branch.id)
  assert.equal((await call('DELETE', `/${chatId}/branch/branch-main`)).status, 400)
  assert.equal((await call('DELETE', `/${chatId}/branch/${branch.body.branch.id}`)).status, 200)
  assert.equal((await call('GET', `/${chatId}/fold`)).body.fold, null)
  assert.deepEqual((await call('DELETE', `/${chatId}/messages`)).body, { success: true, message: 'Cleared messages in "Route chat"' })
  assert.deepEqual((await call('DELETE', `/${chatId}`)).body, { success: true, message: 'Deleted chat "Route chat"' })
  assert.equal((await call('GET', `/${chatId}`)).status, 404)
  assert.equal((await call('DELETE', `/${chatId}`)).status, 404)
})
