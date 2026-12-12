// The `memory` plugin capability (ctx.services.memory): read-only recall from the memory graph.
//
//   search(query, { limit, scopes })   memories whose text matches (hybrid search)
//   recall(context, { limit, scopes }) the memories chat would recall for this text
//
// Both return { count, truncated, memories } shaped like the MCP memory tools (no embeddings or metrics) and
// run through the same handlers, so the same validation, caps and scope filter apply: results are shared
// memories plus the scopes the plugin names (e.g. "person:<id>" for someone the plugin identifies).
const { createMemoryTools } = require('../mcp/memory-tools')

const createPluginMemory = ({ memory } = {}) => {
  const tools = Object.fromEntries(createMemoryTools(memory ? { memory } : {}).map(t => [t.name, t]))
  return {
    search: (query, { limit, scopes } = {}) => tools.memory_search.handler({ query, limit, scopes }),
    recall: (context, { limit, scopes } = {}) => tools.memory_recall.handler({ context, limit, scopes })
  }
}

module.exports = { createPluginMemory }
