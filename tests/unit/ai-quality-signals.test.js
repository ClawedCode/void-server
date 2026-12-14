// Owner quality signals: ratings and forks on chat replies land in data/ai/quality.jsonl with the preset and model
// that wrote the reply and never its text; a later rating supersedes an earlier one without removing it.
// Real chat service on a temp data dir.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'quality-signals-'))
process.env.VOID_DATA_DIR = dataDir
test.after(() => fs.rmSync(dataDir, { recursive: true, force: true }))

const chatService = require('../../server/services/chat-service')
const { buildSignalLine, forkSignals, qualitySignals } = require('../../server/services/ai/quality-signals')
const { HttpError } = require('../../server/lib/http-error')

const signalFile = path.join(dataDir, 'ai', 'quality.jsonl')
const readSignals = () => (fs.existsSync(signalFile)
  ? fs.readFileSync(signalFile, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  : [])

const reply = (content, extra = {}) => ({ role: 'assistant', content, metadata: { provider: 'chat-preset', model: 'm-1', duration: 5, ...extra } })

// question -> reply -> question -> reply on the main branch
const conversation = async () => {
  const chatId = (await chatService.createChat('chat', 'Signals')).chat.id
  const q1 = (await chatService.addMessage(chatId, { role: 'user', content: 'SECRET QUESTION ONE' })).message
  const r1 = (await chatService.addMessage(chatId, reply('SECRET REPLY ONE'))).message
  const q2 = (await chatService.addMessage(chatId, { role: 'user', content: 'SECRET QUESTION TWO' })).message
  const r2 = (await chatService.addMessage(chatId, reply('SECRET REPLY TWO', { servedBy: 'fallback-preset', model: 'm-2' }))).message
  return { chatId, q1, r1, q2, r2 }
}

test('a signal line keeps only whitelisted fields and refuses unknown kinds or ratings', () => {
  const line = buildSignalLine({ kind: 'rating', value: 'up', chatId: 'c', messageId: 'm', preset: 'p', model: 'x', content: 'TEXT', ts: '2026-12-01T00:00:00.000Z' })
  assert.deepEqual(line, { ts: '2026-12-01T00:00:00.000Z', kind: 'rating', value: 'up', chatId: 'c', messageId: 'm', preset: 'p', model: 'x' })
  assert.equal(buildSignalLine({ kind: 'like', chatId: 'c', messageId: 'm' }), null)
  assert.equal(buildSignalLine({ kind: 'rating', value: 'great', chatId: 'c', messageId: 'm' }), null)
  assert.equal(buildSignalLine({ kind: 're-asked', chatId: 'c' }), null)
  assert.equal(buildSignalLine({ kind: 're-asked', value: 'up', chatId: 'c', messageId: 'm' }).value, undefined)
})

test('rating a reply stores it on the message and appends a signal naming the model that wrote it', async () => {
  const { chatId, r2, q1 } = await conversation()
  const before = (await chatService.getChat(chatId)).updatedAt

  const result = await chatService.rateMessage(chatId, r2.id, 'down')
  assert.equal(result.message.rating, 'down')
  const chat = await chatService.getChat(chatId)
  assert.equal(chat.messages[r2.id].rating, 'down')
  assert.ok(chat.messages[r2.id].ratedAt)
  assert.equal(chat.updatedAt, before, 'a rating does not move the chat up the list')

  await chatService.rateMessage(chatId, r2.id, 'none')
  assert.equal((await chatService.getChat(chatId)).messages[r2.id].rating, undefined)

  const lines = readSignals().filter(l => l.messageId === r2.id)
  assert.deepEqual(lines.map(l => [l.kind, l.value, l.preset, l.model]), [
    ['rating', 'down', 'fallback-preset', 'm-2'],
    ['rating', 'none', 'fallback-preset', 'm-2'],
  ], 'the fallback that answered is credited, and the earlier rating is kept')
  assert.equal(lines[0].replyTs, r2.timestamp)
  assert.ok(!fs.readFileSync(signalFile, 'utf8').includes('SECRET'), 'no message text is written')

  await assert.rejects(chatService.rateMessage(chatId, q1.id, 'up'), (err) => err instanceof HttpError && err.status === 400)
  await assert.rejects(chatService.rateMessage(chatId, 'msg-none', 'up'), (err) => err instanceof HttpError && err.status === 404)
  await assert.rejects(chatService.rateMessage(chatId, r2.id, 'meh'), (err) => err instanceof HttpError && err.status === 400)
  await assert.rejects(chatService.rateMessage('no-chat', r2.id, 'up'), (err) => err instanceof HttpError && err.status === 404)
})

test('forking at a reply marks it branched-from and the reply after the next question re-asked', async () => {
  const { chatId, r1, r2 } = await conversation()
  const signals = forkSignals(await chatService.getChat(chatId), chatId, r1.id)
  assert.deepEqual(signals.map(s => [s.kind, s.messageId, s.preset, s.model]), [
    ['branched-from', r1.id, 'chat-preset', 'm-1'],
    ['re-asked', r2.id, 'fallback-preset', 'm-2'],
  ])

  await chatService.createBranch(chatId, { forkPointMessageId: r1.id, name: 'again' })
  const lines = readSignals().filter(l => l.chatId === chatId)
  assert.deepEqual(lines.map(l => [l.kind, l.messageId]), [['branched-from', r1.id], ['re-asked', r2.id]])

  // At the tip there is nothing after the fork point to re-ask
  assert.deepEqual(forkSignals(await chatService.getChat(chatId), chatId, r2.id).map(s => s.kind), ['branched-from'])
  assert.deepEqual(forkSignals(await chatService.getChat(chatId), chatId, 'msg-missing'), [])
})

test('readAll returns every signal whatever its date', async () => {
  const lines = await qualitySignals.readAll()
  assert.ok(lines.length >= 4)
  assert.ok(lines.every(l => l.kind && l.chatId && l.messageId))
})
