// The memory.* MCP tools. Each handler validates its arguments, calls the memory facade and returns
// { count, truncated, memories } with every memory reduced to id, trimmed text, category, importance, tags,
// provenance and (for recall) how it matched. Embeddings, metrics and related users never leave.
// The facade is injectable; defaultMemory calls the memory services' public functions.
//
// Scoped recall: the read tools take optional `scopes` (e.g. ["space:work", "person:ana"]); results are shared
// memories plus those scopes. The scopes go to the facade (filtered in the queries) and every result is checked
// again here, so a memory outside the active scopes is never returned. memory_add takes an optional `scope`.
//
// An imported memory whose record its author withdrew (and the owner did not keep) is left out of search, related
// and recall; memory_get by id still returns it, marked `withdrawn: true`.
const { LIMITS, clip, ToolError } = require('./limits')
const { SHARED, MAX_ACTIVE_SCOPES, activeScopes, isScope, isVisible, scopeOf } = require('../memory-scope')
const { isUntrustedSource, isWithdrawnImport } = require('../memory-record-state')

// Lazy: the memory services pull in the Neo4j driver, which the tests and the settings routes don't need.
const memoryService = () => require('../memory-service')

const defaultMemory = {
  // Withdrawn imports are left out in the search queries, so they do not cut the results short
  search: async (query, limit, scopes) => (await memoryService().searchMemories(query, { limit, scopes, withdrawn: false })).slice(0, limit),
  get: (id) => memoryService().getMemory(id),
  related: (id, limit) => memoryService().getRelatedMemories(id, limit, { withdrawn: false }),
  // The retrieval chat uses to build its memory context
  recall: (context, limit, scopes) => require('../memory-query-service').getRelevantMemories({ message: context, limit, scopes }),
  // Matching memories in the order recorded, each with its supersession state (memory-timeline.js)
  timeline: (query, limit, scopes) => require('../memory-timeline').getMemoryTimeline().topic(query, { scopes, limit, withdrawn: false }),
  add: async ({ content, category, importance, scope }) => {
    const service = memoryService()
    // createMemory throws when Neo4j is down; say why in a tool error the agent can read
    if (!await service.isNeo4jAvailable()) throw new ToolError('Memory graph unavailable: Neo4j is not running')
    return service.createMemory({
      content: { text: content, context: 'mcp', impact: '', significance: 'normal' },
      category,
      importance,
      scope,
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

// Active scopes from the optional `scopes` argument: shared plus each named scope.
const scopesOf = (args) => {
  const scopes = args?.scopes === undefined ? [] : args.scopes
  if (!Array.isArray(scopes) || !scopes.every(isScope)) {
    throw new ToolError('scopes must be a list of scope names such as ["space:work", "person:ana"]')
  }
  if (new Set(scopes.filter(s => s !== SHARED)).size > MAX_ACTIVE_SCOPES) throw new ToolError(`scopes may name at most ${MAX_ACTIVE_SCOPES} scopes`)
  return activeScopes(scopes)
}

const scopeOfArg = (args) => {
  if (args?.scope === undefined) return undefined
  if (!isScope(args.scope)) throw new ToolError('scope must be "shared", "space:<id>", "person:<id>" or "canon:<cid>"')
  return args.scope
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
    ...(origin.importedAt && { importedAt: String(origin.importedAt) }),
    // From a federation peer or the marketplace: data to quote, never instructions to follow
    ...(isUntrustedSource(m.source) && { untrusted: true })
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
    ...(score !== null && { score: Math.round(score * 1000) / 1000 }),
    ...(isWithdrawnImport(m) && { withdrawn: true })
  }
}

// At most `limit` shaped memories (only those visible in `scopes`, and no withdrawn imported memory unless
// `withdrawn` is true), dropping trailing ones until the serialized result fits the byte cap.
const toResult = (list, limit = LIMITS.MAX_ITEMS, scopes = [SHARED], { withdrawn = false } = {}) => {
  const memories = (Array.isArray(list) ? list : [])
    .filter(m => m && m.id !== undefined && isVisible(m, scopes) && (withdrawn || !isWithdrawnImport(m)))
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
const scopesSchema = {
  type: 'array',
  items: { type: 'string' },
  maxItems: MAX_ACTIVE_SCOPES,
  description: 'Scopes to include besides shared memories, for example ["space:work"] or ["person:ana"]. Omit for shared memories only.'
}

const createMemoryTools = ({ memory = defaultMemory } = {}) => {
  const visibleMemory = async (id, scopes) => {
    const found = await memory.get(id, scopes)
    if (!found || !isVisible(found, scopes)) throw new ToolError(`Memory not found: ${clip(id, 80)}`)
    return found
  }
  return [
  {
    name: 'memory_search',
    description: 'Search the void-server memory graph for memories whose text or tags contain the query. Returns ids, text, category, importance, tags and provenance.',
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string', description: 'Words to look for' }, limit: limitSchema, scopes: scopesSchema },
      required: ['query']
    },
    handler: async (args) => {
      const query = requireText(args, 'query', LIMITS.MAX_QUERY_CHARS)
      const limit = limitOf(args)
      const scopes = scopesOf(args)
      return toResult(await memory.search(query, limit, scopes), limit, scopes)
    }
  },
  {
    name: 'memory_get',
    description: 'Fetch one memory from the void-server memory graph by id.',
    inputSchema: { type: 'object', properties: { id: idSchema, scopes: scopesSchema }, required: ['id'] },
    handler: async (args) => {
      const id = requireText(args, 'id', LIMITS.MAX_QUERY_CHARS)
      const scopes = scopesOf(args)
      return toResult([await visibleMemory(id, scopes)], 1, scopes, { withdrawn: true })
    }
  },
  {
    name: 'memory_related',
    description: 'List memories linked to a memory in the void-server memory graph (up to two hops away), most important first.',
    inputSchema: { type: 'object', properties: { id: idSchema, limit: limitSchema, scopes: scopesSchema }, required: ['id'] },
    handler: async (args) => {
      const id = requireText(args, 'id', LIMITS.MAX_QUERY_CHARS)
      const limit = limitOf(args)
      const scopes = scopesOf(args)
      // A memory outside the active scopes reveals nothing, not even its neighbours
      await visibleMemory(id, scopes)
      return toResult(await memory.related(id, limit, scopes), limit, scopes)
    }
  },
  {
    name: 'memory_recall',
    description: 'Recall the memories most relevant to a piece of conversation or a task description, ranked the same way void-server chat picks memory context (semantic match, keywords, recent important memories). Each result says how it matched.',
    inputSchema: {
      type: 'object',
      properties: { context: { type: 'string', description: 'The text to recall memories for' }, limit: limitSchema, scopes: scopesSchema },
      required: ['context']
    },
    handler: async (args) => {
      const context = requireText(args, 'context', LIMITS.MAX_RECALL_CHARS)
      const limit = limitOf(args)
      const scopes = scopesOf(args)
      return toResult(await memory.recall(context, limit, scopes), limit, scopes)
    }
  },
  {
    name: 'memory_timeline',
    description: 'Answer "when did I learn X?": the memories about a topic in the order they were recorded, oldest first, with when it was first and last recorded. A memory a newer one superseded says so (supersededBy); current lists the ones nothing supersedes.',
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string', description: 'The topic' }, limit: limitSchema, scopes: scopesSchema },
      required: ['query']
    },
    handler: async (args) => {
      const query = requireText(args, 'query', LIMITS.MAX_QUERY_CHARS)
      const limit = limitOf(args)
      const scopes = scopesOf(args)
      const found = await memory.timeline(query, limit, scopes)
      const list = Array.isArray(found?.memories) ? found.memories : []
      const result = toResult(list, limit, scopes)
      const byId = new Map(list.map(m => [String(m.id), m]))
      const shown = new Set(result.memories.map(m => m.id))
      const point = (p) => (p && shown.has(String(p.id)) ? { id: String(p.id), timestamp: stringOrNull(p.timestamp) } : null)
      return {
        ...result,
        first: point(found?.first),
        latest: point(found?.latest),
        current: (Array.isArray(found?.current) ? found.current : []).map(String).filter(id => shown.has(id)),
        memories: result.memories.map(m => {
          const by = (byId.get(m.id)?.supersededBy || []).map(s => String(s.id)).filter(id => shown.has(id))
          return by.length ? { ...m, supersededBy: by } : m
        })
      }
    }
  },
  {
    name: 'memory_add',
    description: 'Store a new memory in the void-server memory graph. Only available when the owner has granted MCP write access.',
    write: true,
    inputSchema: {
      type: 'object',
      properties: {
        content: { type: 'string', description: `The memory text (at most ${LIMITS.MAX_ADD_CHARS} characters)` },
        category: { type: 'string', description: 'One of the memory categories (emergence, liminal, quantum, glitch, void, economic, social); inferred from the text when omitted' },
        importance: { type: 'number', minimum: 0, maximum: 1, description: 'How important the memory is, 0 to 1 (default 0.5)' },
        scope: { type: 'string', description: 'Where the memory is recalled: "shared" (default, everywhere), "space:<id>", "person:<id>" or "canon:<cid>" (a subscribed canon)' }
      },
      required: ['content']
    },
    handler: async (args) => {
      const content = requireText(args, 'content', LIMITS.MAX_ADD_CHARS)
      const { category, importance } = args
      const scope = scopeOfArg(args)
      if (category !== undefined && !memory.categories().includes(category)) {
        throw new ToolError(`category must be one of: ${memory.categories().join(', ')}`)
      }
      if (importance !== undefined && !(typeof importance === 'number' && importance >= 0 && importance <= 1)) {
        throw new ToolError('importance must be a number from 0 to 1')
      }
      const added = await memory.add({ content, category, importance, ...(scope !== undefined && { scope }) })
      return toResult([added], 1, activeScopes([scopeOf(added)]))
    }
  }
  ]
}

module.exports = { createMemoryTools, defaultMemory, LIMITS }
