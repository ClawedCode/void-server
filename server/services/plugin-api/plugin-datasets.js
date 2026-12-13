// The `datasets` plugin capability (ctx.services.datasets): read-only bulk access to the owner's own chats and
// memories, for plugins that export them (a fine-tuning dataset builder, for example).
//
//   listChats()        chat metadata: id, title, templateId, space, createdAt, updatedAt, messageCount
//   chatMessages(id)   the active branch's user and assistant text turns ({ role, content, timestamp }), or null
//   listMemories()     every memory (up to 10000): id, text, context, category, scope, importance, tags, source,
//                      timestamp and `untrusted` (true for federation, marketplace and imported record memories); never
//                      embeddings
//
// Nothing here writes, and wallets, secrets and keys are out of reach. The chat store and memory service are
// injectable (tests); the defaults load lazily so the Neo4j driver is only pulled in when a plugin reads memories.
const { isSafeId } = require('../../lib/safe-path')
const { isUntrustedSource } = require('../memory-record-state')
const { scopeOf } = require('../memory-scope')

const MAX_MEMORIES = 10000

const defaultChats = {
  list: () => require('../chat-service').listChats(),
  messages: async (id) => {
    const result = await require('../chat-service').getMessages(id)
    return result.success ? result.messages : null
  }
}

const defaultMemory = {
  all: async () => (await require('../memory-service').getAllMemories(MAX_MEMORIES)).memories
}

const str = (value) => (value === null || value === undefined ? null : String(value))
const textOf = (content) => (typeof content === 'string' ? content : String(content?.text ?? ''))

const shapeChat = (c) => ({
  id: String(c.id),
  title: str(c.title),
  templateId: str(c.templateId),
  space: str(c.space),
  createdAt: str(c.createdAt),
  updatedAt: str(c.updatedAt),
  messageCount: Number(c.messageCount) || 0
})

const shapeMemory = (m) => ({
  id: String(m.id),
  text: textOf(m.content),
  context: typeof m.content === 'object' && m.content?.context ? String(m.content.context) : '',
  category: str(m.category),
  scope: scopeOf(m),
  importance: typeof m.importance === 'number' ? m.importance : null,
  tags: Array.isArray(m.tags) ? m.tags.map(String) : [],
  source: str(m.source) ?? 'unknown',
  timestamp: str(m.timestamp),
  untrusted: isUntrustedSource(m.source)
})

const isTurn = (m) => (m?.role === 'user' || m?.role === 'assistant') && typeof m.content === 'string'

const createPluginDatasets = ({ chats = defaultChats, memory = defaultMemory } = {}) => ({
  listChats: async () => (await chats.list()).filter(c => c && isSafeId(String(c.id))).map(shapeChat),
  chatMessages: async (id) => {
    if (typeof id !== 'string' || !isSafeId(id)) return null
    const messages = await chats.messages(id)
    if (!Array.isArray(messages)) return null
    return messages.filter(isTurn).map(m => ({ role: m.role, content: m.content, timestamp: str(m.timestamp) }))
  },
  listMemories: async () => (await memory.all()).filter(m => m && m.id !== undefined).slice(0, MAX_MEMORIES).map(shapeMemory)
})

module.exports = { createPluginDatasets, MAX_MEMORIES }
