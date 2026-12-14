// Chat recall end to end, with Neo4j, the search and the model stubbed: memories fill the token budget, carry labels
// in the prompt, and the reply's citations are stored with the assistant message and in the turn log.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')

process.env.VOID_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-citations-'))

const stub = (rel, exports) => {
  const file = require.resolve(path.join(__dirname, '../../server/services', rel))
  require.cache[file] = { id: file, filename: file, loaded: true, exports }
}

const prompts = []
// The model's reply, written from the prompt it was sent (so it can use the turn's citation tag)
let reply = () => ''
const tagOf = (prompt) => /\[M1-([a-z0-9]{4})\]/.exec(prompt)?.[1]
stub('ai-provider.js', {
  getAssignment: () => ({ preset: 'fake', tier: 'medium' }),
  getReadiness: async () => ({ ready: true }),
  getProvider: () => ({ generate: async (prompt) => { prompts.push(prompt); return { success: true, content: reply(prompt), model: 'fake' } } }),
  getPreset: () => ({ enabled: true })
})
// Neo4j answers no rows for the user, category and recent queries: only the search finds memories
stub('neo4j-service.js', {
  getNeo4jService: () => ({ isMemoryEnabled: () => true, isAvailable: async () => true, read: async () => [] })
})
const searches = []
const node = (id, extra = {}) => ({ properties: { id, content: `memory ${id}`, category: 'void', importance: 0.5, source: 'manual', ...extra } })
const provenance = (fusedScore) => ({ sources: ['vector'], vectorRank: 1, vectorScore: 0.9, textRank: null, textScore: null, graphRank: null, graphScore: null, graphVia: null, fusedScore })
stub('memory-search.js', {
  getHybridSearch: () => ({
    search: async (text, opts) => {
      searches.push({ text, opts })
      return {
        results: [
          { memory: node('mem_own'), provenance: provenance(2 / 61) },
          { memory: node('mem_peer', { source: 'federation', content: 'peer memory' }), provenance: provenance(1 / 62) }
        ],
        mode: 'hybrid', notes: [], k: 60, weights: { vector: 1, text: 1, graph: 0.5 }, graph: { hops: 1, seeds: 2, neighbours: 0 }
      }
    }
  })
})
stub('memory-extractor.js', {
  getMemoryInstructions: () => '',
  processResponse: async (response) => ({ response, memoriesExtracted: 0, memoriesProposed: 0 })
})

const executor = require('../../server/services/prompt-executor')
const chatService = require('../../server/services/chat-service')
const retrieval = require('../../server/services/memory-retrieval-settings')
const { citeInstruction } = require('../../server/services/memory-citations')

test('a reply that cites labels stores which memories it drew on and where', async () => {
  // M9 was never handed out; [M1] without the tag is what a forged label in memory text would look like
  reply = (prompt) => { const t = tagOf(prompt); return `The void hums [M1-${t}]. A peer agrees [M2-${t}, M9-${t}] [M1].` }
  const { chat } = await chatService.createChat('chat', 'cited')
  const r = await executor.executeChat(chat.id, 'what hums?', { debug: true })
  assert.equal(r.success, true, r.error)

  const prompt = prompts.at(-1)
  const tag = tagOf(prompt)
  assert.match(prompt, new RegExp(`- \\[M1-${tag}\\] \\[void\\] memory mem_own`))
  assert.match(prompt, new RegExp(`- \\[M2-${tag}\\] \\[void\\] peer memory`))
  assert.ok(prompt.includes(citeInstruction(tag)))

  assert.equal(searches.at(-1).opts.limit, retrieval.DEFAULTS.context.maxMemories * 2, 'a budgeted recall searches wider')

  const message = (await chatService.getMessages(chat.id)).messages.at(-1)
  assert.deepEqual(message.citations.map(c => [c.ref, c.memoryId, c.cited]), [['M1', 'mem_own', true], ['M2', 'mem_peer', true]])
  assert.deepEqual(message.citations[0].spans, [[14, 23]], 'the untagged [M1] at the end does not count')
  assert.equal(message.content.slice(14, 23), `[M1-${tag}]`)
  assert.equal(message.citations[1].untrusted, true)
  assert.deepEqual(r.citations, message.citations)

  const selection = r.debug.memorySelection
  assert.equal(selection.baseTokens, retrieval.DEFAULTS.context.budgetTokens)
  assert.equal(selection.borrowedTokens, retrieval.DEFAULTS.context.budgetTokens, 'empty history lends the most')
  assert.equal(selection.budgetTokens, 2 * retrieval.DEFAULTS.context.budgetTokens)
  assert.deepEqual(r.debug.memoriesRetrieved.map(m => m.ref), ['M1', 'M2'])
  assert.ok(r.debug.memoriesRetrieved[0].scoring)

  const turns = path.join(process.env.VOID_DATA_DIR, 'chats', chat.id, 'turns')
  const [turn] = fs.readdirSync(turns)
  const log = JSON.parse(fs.readFileSync(path.join(turns, turn, 'memory.json'), 'utf8'))
  assert.deepEqual(log.citations, message.citations)
})

test('with citations off the prompt has no labels, and the memories in context are still listed', async () => {
  assert.equal(retrieval.updateRetrievalSettings({ citations: { enabled: false } }).success, true)
  reply = () => 'Plain reply [M1].'
  const { chat } = await chatService.createChat('chat', 'uncited')
  await executor.executeChat(chat.id, 'hello', {})
  assert.doesNotMatch(prompts.at(-1), /- \[M\d/)
  assert.doesNotMatch(prompts.at(-1), /Each memory above has a label/)
  const message = (await chatService.getMessages(chat.id)).messages.at(-1)
  assert.deepEqual(message.citations.map(c => c.memoryId), ['mem_own', 'mem_peer'])
  retrieval.updateRetrievalSettings({ citations: { enabled: true } })
})

test('a chat with memory off stores no citations', async () => {
  reply = () => 'No memories [M1].'
  const { chat } = await chatService.createChat('chat', 'no memory')
  const r = await executor.executeChat(chat.id, 'hello', { useMemory: false })
  assert.deepEqual(r.citations, [])
  const message = (await chatService.getMessages(chat.id)).messages.at(-1)
  assert.equal(message.citations, undefined)
})
