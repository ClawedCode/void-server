// The `memoryScope` plugin capability (ctx.services.memoryScope): a plugin writes memories into its own scope,
// `plugin:<short-name>`, links them, and searches that scope alone.
//
//   scope                                  'plugin:<short-name>'
//   available()                            whether the memory graph is connected
//   add(items, { untrusted })              new memories, all or none -> [{ id, timestamp }]
//   get(ids)                               the plugin's own memories by id (null for an id outside the scope)
//   supersede(newerId, olderId, { note })  newer replaces older, both kept (ADR 0021); both must be in the scope
//   search(query, { limit })               hybrid search over the scope only (no shared memories)
//   remove(ids)                            deletes the plugin's own memories -> { removed }
//
// A plugin never writes, links or searches outside its scope, and never edits: a refreshed understanding is a new
// memory that supersedes the old one. remove() is for undoing what the plugin just wrote when the step after it
// failed, and for what the owner asked to forget (deleting a source); it refuses any memory outside the scope. `untrusted: true` marks text the plugin
// did not write (a fetched web page): the memories get the source `web`, so recall, MCP and exports treat them as
// someone else's (memory-record-state.js). Otherwise their source is `plugin:<short-name>`.
//
// Scoped memories never leave the server (memory-scope.js) and chat does not recall a plugin's scope on its own: the
// plugin offers what fits as chat context (chatContext capability), where it is wrapped as untrusted data.
const { HttpError } = require('../../lib/http-error')
const { pluginScope, scopeOf } = require('../memory-scope')
const { WEB_SOURCE } = require('../memory-record-state')

const MAX_ITEMS = 200
const MAX_TEXT = 4000
const MAX_CONTEXT = 1000
const MAX_TAGS = 10
const MAX_TAG = 40
const MAX_QUERY = 2000
const MAX_LIMIT = 25
const DEFAULT_IMPORTANCE = 0.4
const CATEGORY = /^[a-z][a-z0-9-]{0,31}$/

const bad = (message) => new HttpError(400, `memoryScope.${message}`)

// Lazy: the memory services pull in the Neo4j driver
const memoryService = () => require('../memory-service')
const defaultStore = {
  isAvailable: () => memoryService().isNeo4jAvailable(),
  create: (data) => memoryService().createMemory(data, { embed: false }),
  remove: (id) => memoryService().deleteMemory(id),
  get: (id) => memoryService().getMemory(id),
  supersede: (link) => require('../memory-links').getMemoryLinks().supersede(link),
  search: (query, options) => require('../memory-search').getHybridSearch().search(query, options),
  // Embed what was saved without an embedding, in batches, in the background (memory-reembed.js)
  embedPending: () => require('../memory-reembed').getMemoryReembed().backfill()
}

const checkItem = (item, i) => {
  if (!item || typeof item !== 'object') throw bad(`add: item ${i} must be an object`)
  const { text, context = '', category, tags = [], importance = DEFAULT_IMPORTANCE } = item
  if (typeof text !== 'string' || !text.trim() || text.length > MAX_TEXT) throw bad(`add: item ${i} text must be 1-${MAX_TEXT} characters`)
  if (typeof context !== 'string' || context.length > MAX_CONTEXT) throw bad(`add: item ${i} context must be at most ${MAX_CONTEXT} characters`)
  if (typeof category !== 'string' || !CATEGORY.test(category)) throw bad(`add: item ${i} category must be 1-32 lower-case letters, digits or -`)
  if (!Array.isArray(tags) || tags.length > MAX_TAGS || !tags.every(t => typeof t === 'string' && t.trim() && t.length <= MAX_TAG)) {
    throw bad(`add: item ${i} tags must be at most ${MAX_TAGS} words of at most ${MAX_TAG} characters`)
  }
  if (typeof importance !== 'number' || !(importance >= 0 && importance <= 1)) throw bad(`add: item ${i} importance must be from 0 to 1`)
  return { text: text.trim(), context: context.trim(), category, tags: [...new Set(tags.map(t => t.trim()))], importance }
}

/**
 * @param {string} pluginName
 * @param {{ store?: object, log?: Function }} [deps] store: the memory facade (tests)
 */
function createPluginMemoryScope (pluginName, { store = defaultStore, log = console.log } = {}) {
  const scope = pluginScope(pluginName)
  const shortName = scope.slice('plugin:'.length)

  const requireGraph = async () => {
    if (!await store.isAvailable()) throw new HttpError(503, 'The memory graph is not connected (Neo4j)')
  }

  const add = async (items, { untrusted = false } = {}) => {
    if (!Array.isArray(items) || items.length === 0 || items.length > MAX_ITEMS) throw bad(`add: items must be a list of 1-${MAX_ITEMS} memories`)
    const checked = items.map(checkItem)
    await requireGraph()
    const source = untrusted === true ? WEB_SOURCE : `plugin:${shortName}`
    const created = []
    const write = async () => {
      for (const item of checked) {
        const memory = await store.create({
          content: { text: item.text, context: item.context, impact: '', significance: 'normal' },
          category: item.category,
          tags: item.tags,
          importance: item.importance,
          scope,
          source,
          type: 'observation'
        })
        created.push({ id: memory.id, timestamp: memory.timestamp })
      }
    }
    // All or none: a write that fails part way removes what it wrote, so a retry does not leave duplicates
    await write().catch(async (err) => {
      for (const { id } of created) await store.remove(id).catch(() => {})
      throw err
    })
    log(`🧠 ${pluginName} wrote ${created.length} memor${created.length === 1 ? 'y' : 'ies'} to ${scope}`)
    Promise.resolve().then(() => store.embedPending())
      .catch(err => log(`⚠️ Embedding ${pluginName}'s new memories waits for the embedding model: ${err.message}`))
    return created
  }

  const ownMemory = async (id, name) => {
    if (typeof id !== 'string' || !id || id.length > 200) throw bad(`supersede: ${name} must be a memory id`)
    const memory = await store.get(id)
    if (!memory) throw new HttpError(404, `Memory not found: ${id}`)
    if (scopeOf(memory) !== scope) throw new HttpError(403, `memoryScope.supersede: ${id} is not in ${scope}`)
    return memory
  }

  const get = async (ids) => {
    if (!Array.isArray(ids) || ids.length > MAX_ITEMS || !ids.every(id => typeof id === 'string' && id && id.length <= 200)) {
      throw bad(`get: ids must be a list of at most ${MAX_ITEMS} memory ids`)
    }
    await requireGraph()
    const found = await Promise.all(ids.map(id => store.get(id)))
    return found.map(memory => (memory && scopeOf(memory) === scope
      ? {
          id: memory.id,
          text: String(memory.content?.text ?? memory.content ?? ''),
          context: String(memory.content?.context ?? ''),
          timestamp: memory.timestamp ? String(memory.timestamp) : null
        }
      : null))
  }

  const supersede = async (newerId, olderId, { note } = {}) => {
    await requireGraph()
    await ownMemory(newerId, 'newerId')
    await ownMemory(olderId, 'olderId')
    return store.supersede({ newerId, olderId, note, by: 'plugin', reason: null })
  }

  const search = async (query, { limit = 5 } = {}) => {
    if (typeof query !== 'string' || !query.trim() || query.length > MAX_QUERY) throw bad(`search: query must be 1-${MAX_QUERY} characters`)
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) throw bad(`search: limit must be a whole number from 1 to ${MAX_LIMIT}`)
    await requireGraph()
    const found = await store.search(query, { limit, scopes: [scope], only: true, withdrawn: false })
    return found.results
      .filter(({ memory }) => scopeOf(memory) === scope)
      .map(({ memory, provenance = {} }) => {
        const p = memory.properties || memory
        return {
          id: String(p.id),
          text: String(p.content?.text ?? p.content ?? ''),
          context: String(p.context ?? p.content?.context ?? ''),
          timestamp: p.timestamp ? String(p.timestamp) : null,
          tags: Array.isArray(p.tags) ? p.tags.map(String) : [],
          score: { fused: provenance.fusedScore ?? null, vector: provenance.vectorScore ?? null, text: provenance.textScore ?? null }
        }
      })
  }

  const remove = async (ids) => {
    if (!Array.isArray(ids) || ids.length === 0 || ids.length > MAX_ITEMS || !ids.every(id => typeof id === 'string' && id && id.length <= 200)) {
      throw bad(`remove: ids must be a list of 1-${MAX_ITEMS} memory ids`)
    }
    await requireGraph()
    const found = await Promise.all([...new Set(ids)].map(id => store.get(id)))
    const foreign = found.find(memory => memory && scopeOf(memory) !== scope)
    if (foreign) throw new HttpError(403, `memoryScope.remove: ${foreign.id} is not in ${scope}`)
    const own = found.filter(Boolean)
    for (const memory of own) await store.remove(memory.id)
    if (own.length) log(`🧠 ${pluginName} removed ${own.length} memor${own.length === 1 ? 'y' : 'ies'} from ${scope}`)
    return { removed: own.length }
  }

  return { scope, available: () => store.isAvailable(), add, get, supersede, search, remove }
}

module.exports = { createPluginMemoryScope, MAX_ITEMS, MAX_TEXT, MAX_CONTEXT }
