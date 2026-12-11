// The memory.* MCP tools. Each handler validates its arguments, calls the memory facade and returns
// { count, truncated, memories } with every memory reduced to id, trimmed text, category, importance, tags,
// provenance and (for recall) how it matched. Embeddings, metrics and related users never leave.
// The facade is injectable; defaultMemory calls the memory services' public functions.
const { LIMITS, clip, ToolError } = require('./limits')

// Lazy: the memory services pull in the Neo4j driver, which the tests and the settings routes don't need.
const memoryService = () => require('../memory-service')

const defaultMemory = {
  search: async (query, limit) => (await memoryService().searchMemories(query)).slice(0, limit),
  get: (id) => memoryService().getMemory(id),
  related: (id, limit) => memoryService().getRelatedMemories(id, limit),
  // The retrieval chat uses to build its memory context
  recall: (context, limit) => require('../memory-query-service').getRelevantMemories({ message: context, limit }),
  add: async ({ content, category, importance }) => {
    const service = memoryService()
    // createMemory returns without saving when Neo4j is down; an agent must not be told it was stored
    if (!await service.isNeo4jAvailable()) throw new ToolError('Memory graph unavailable: Neo4j is not running')
    return service.createMemory({
      content: { text: content, context: 'mcp', impact: '', significance: 'normal' },
      category,
      importance,
      type: 'observation',
      source: 'mcp'
    })
  },
  categories: () => Object.keys(memoryService().CATEGORIES)
}

// ---- arguments ----

const requireText = (args, field, max) => {
  const value = args?.[field]
  if (typeof value !== 'string' || !value.trim()) throw new ToolError(`${field} must be a non-empty string`)
  if (value.length > max) throw new ToolError(`${field} is longer than ${max} characters`)
  return value.trim()
}

const limitOf = (args) => {
  const n = Number(args?.limit)
  if (args?.limit === undefined || !Number.isFinite(n)) return LIMITS.DEFAULT_ITEMS
  return Math.min(LIMITS.MAX_ITEMS, Math.max(1, Math.floor(n)))
}

// ---- results ----

const textOf = (content) => (typeof content === 'string' ? content : String(content?.text ?? ''))
const contextOf = (m) => String((typeof m.content === 'object' && m.content?.context) || m.context || '')
const stringOrNull = (value) => (value === null || value === undefined ? null : String(value))

const provenanceOf = (m) => {
  const origin = m.provenance && typeof m.provenance === 'object' ? m.provenance : {}
  return {
    source: stringOrNull(m.source) ?? 'unknown',
    type: stringOrNull(m.type),
    timestamp: stringOrNull(m.timestamp),
    ...(origin.sourceServerId && { sourceServerId: String(origin.sourceServerId) }),
    ...(origin.originalId && { originalId: String(origin.originalId) }),
    ...(origin.importedAt && { importedAt: String(origin.importedAt) })
  }
}

const shapeMemory = (m) => {
  const context = contextOf(m)
  const score = typeof m.similarity === 'number' ? m.similarity : null
  return {
    id: String(m.id),
    content: clip(textOf(m.content), LIMITS.MAX_CONTENT_CHARS),
    ...(context && { context: clip(context, LIMITS.MAX_CONTEXT_CHARS) }),
    category: stringOrNull(m.category),
    importance: typeof m.importance === 'number' ? m.importance : null,
    tags: (Array.isArray(m.tags) ? m.tags : []).slice(0, LIMITS.MAX_TAGS).map(t => clip(String(t), LIMITS.MAX_TAG_CHARS)),
    provenance: provenanceOf(m),
    ...(m.matchSource && { match: String(m.matchSource) }),
    ...(score !== null && { score: Math.round(score * 1000) / 1000 })
  }
}

// At most `limit` shaped memories, dropping trailing ones until the serialized result fits the byte cap.
const toResult = (list, limit = LIMITS.MAX_ITEMS) => {
  const memories = (Array.isArray(list) ? list : []).filter(m => m && m.id !== undefined)
    .slice(0, Math.min(limit, LIMITS.MAX_ITEMS)).map(shapeMemory)
  const result = (items, truncated) => ({ count: items.length, truncated, memories: items })
  let truncated = false
  while (memories.length && Buffer.byteLength(JSON.stringify(result(memories, true))) > LIMITS.MAX_RESPONSE_BYTES) {
    memories.pop()
    truncated = true
  }
  return result(memories, truncated)
}

// ---- tools ----

const limitSchema = { type: 'integer', minimum: 1, maximum: LIMITS.MAX_ITEMS, description: `Maximum memories to return (default ${LIMITS.DEFAULT_ITEMS}, at most ${LIMITS.MAX_ITEMS})` }
const idSchema = { type: 'string', description: 'Memory id, as returned by another memory tool (for example "mem_042")' }

const createMemoryTools = ({ memory = defaultMemory } = {}) => [
  {
    name: 'memory.search',
    description: 'Search the void-server memory graph for memories whose text or tags contain the query. Returns ids, text, category, importance, tags and provenance.',
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string', description: 'Words to look for' }, limit: limitSchema },
      required: ['query']
    },
    handler: async (args) => {
      const query = requireText(args, 'query', LIMITS.MAX_QUERY_CHARS)
      const limit = limitOf(args)
      return toResult(await memory.search(query, limit), limit)
    }
  },
  {
    name: 'memory.get',
    description: 'Fetch one memory from the void-server memory graph by id.',
    inputSchema: { type: 'object', properties: { id: idSchema }, required: ['id'] },
    handler: async (args) => {
      const id = requireText(args, 'id', LIMITS.MAX_QUERY_CHARS)
      const found = await memory.get(id)
      if (!found) throw new ToolError(`Memory not found: ${clip(id, 80)}`)
      return toResult([found], 1)
    }
  },
  {
    name: 'memory.related',
    description: 'List memories linked to a memory in the void-server memory graph (up to two hops away), most important first.',
    inputSchema: { type: 'object', properties: { id: idSchema, limit: limitSchema }, required: ['id'] },
    handler: async (args) => {
      const id = requireText(args, 'id', LIMITS.MAX_QUERY_CHARS)
      const limit = limitOf(args)
      return toResult(await memory.related(id, limit), limit)
    }
  },
  {
    name: 'memory.recall',
    description: 'Recall the memories most relevant to a piece of conversation or a task description, ranked the same way void-server chat picks memory context (semantic match, keywords, recent important memories). Each result says how it matched.',
    inputSchema: {
      type: 'object',
      properties: { context: { type: 'string', description: 'The text to recall memories for' }, limit: limitSchema },
      required: ['context']
    },
    handler: async (args) => {
      const context = requireText(args, 'context', LIMITS.MAX_RECALL_CHARS)
      const limit = limitOf(args)
      return toResult(await memory.recall(context, limit), limit)
    }
  },
  {
    name: 'memory.add',
    description: 'Store a new memory in the void-server memory graph. Only available when the owner has granted MCP write access.',
    write: true,
    inputSchema: {
      type: 'object',
      properties: {
        content: { type: 'string', description: `The memory text (at most ${LIMITS.MAX_ADD_CHARS} characters)` },
        category: { type: 'string', description: 'One of the memory categories (emergence, liminal, quantum, glitch, void, economic, social); inferred from the text when omitted' },
        importance: { type: 'number', minimum: 0, maximum: 1, description: 'How important the memory is, 0 to 1 (default 0.5)' }
      },
      required: ['content']
    },
    handler: async (args) => {
      const content = requireText(args, 'content', LIMITS.MAX_ADD_CHARS)
      const { category, importance } = args
      if (category !== undefined && !memory.categories().includes(category)) {
        throw new ToolError(`category must be one of: ${memory.categories().join(', ')}`)
      }
      if (importance !== undefined && !(typeof importance === 'number' && importance >= 0 && importance <= 1)) {
        throw new ToolError('importance must be a number from 0 to 1')
      }
      return toResult([await memory.add({ content, category, importance })], 1)
    }
  }
]

module.exports = { createMemoryTools, defaultMemory, LIMITS }
