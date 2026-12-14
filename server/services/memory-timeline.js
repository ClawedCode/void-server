/**
 * Memory timelines: when something was learned and how the understanding of it changed (ADR 0021)
 *
 * - Topic: the memories hybrid search finds for a question ("when did I learn X?"), kept only when an index found
 *   them (vector or full-text, not the graph alone) and they score at least a share of the best match, then put in
 *   the order they were recorded. `first` is when it was first learned, `latest` the most recent memory about it
 * - Entity: every memory linked to an entity, in the order recorded; links the owner revoked are listed apart
 *
 * Each memory carries its supersession and contradiction state (memory-links.js): `supersededBy` (newer memories
 * that replace it), `supersedes` and `contradicts`. `current` lists the memories nothing supersedes.
 */

const { getHybridSearch } = require('./memory-search')
const { activeScopes } = require('./memory-scope')
const { formatMemoryFromNeo4j } = require('./memory-service')
const { getMemoryLinks } = require('./memory-links')
const { getMemoryEntities } = require('./memory-entities')

const SEARCH_LIMIT = 30
// Share of the best fused score a memory needs to be on a topic timeline
const RELATIVE_FLOOR = 0.35

const timeOf = (m) => {
  const t = Date.parse(m.timestamp)
  return Number.isFinite(t) ? t : Infinity
}

const byTime = (a, b) => (timeOf(a) - timeOf(b)) || String(a.id).localeCompare(String(b.id))

const shape = (node) => {
  const { embedding: _embedding, ...memory } = formatMemoryFromNeo4j(node)
  return memory
}

const summaryOf = (memories) => {
  const dated = memories.filter(m => Number.isFinite(timeOf(m)))
  const point = (m) => (m ? { id: m.id, timestamp: m.timestamp } : null)
  return {
    count: memories.length,
    first: point(dated[0]),
    latest: point(dated[dated.length - 1]),
    current: memories.filter(m => !m.supersededBy?.length).map(m => m.id)
  }
}

/**
 * @param {object} deps
 * @param {{search: Function}} deps.search
 * @param {{stateOf: Function}} deps.links
 * @param {{timeline: Function}} deps.entities
 */
function createMemoryTimeline({ search, links, entities }) {
  const annotate = async (memories) => {
    const state = await links.stateOf(memories.map(m => m.id))
    return memories.map(m => ({ ...m, supersededBy: [], supersedes: [], contradicts: [], ...state.get(m.id) }))
  }

  /** The topic timeline for a question. withdrawn: false leaves out withdrawn imports (MCP). */
  const topic = async (query, { scopes, withdrawn = true, limit = SEARCH_LIMIT } = {}) => {
    const found = await search.search(query, { limit: Math.min(SEARCH_LIMIT, limit), scopes: activeScopes(scopes), withdrawn })
    const direct = found.results.filter(r => r.provenance.sources.some(s => s === 'vector' || s === 'fulltext'))
    const best = direct[0]?.provenance.fusedScore || 0
    const kept = direct.filter(r => r.provenance.fusedScore >= best * RELATIVE_FLOOR)
    const memories = (await annotate(kept.map(r => ({ ...shape(r.memory), provenance: r.provenance })))).sort(byTime)
    return { query, mode: found.mode, ...summaryOf(memories), memories }
  }

  /** The entity and its memories in the order recorded; revoked links apart. */
  const entity = async (id) => {
    const { entity: found, rows } = await entities.timeline(id)
    const linked = rows.map(r => ({ ...shape({ properties: r.m }), link: { by: r.by, at: r.linkedAt, revokedAt: r.revokedAt || null } }))
    const memories = await annotate(linked.filter(m => !m.link.revokedAt))
    return {
      entity: found,
      ...summaryOf(memories.sort(byTime)),
      memories,
      revoked: linked.filter(m => m.link.revokedAt).sort(byTime)
    }
  }

  return { topic, entity }
}

let instance = null

function getMemoryTimeline() {
  if (!instance) instance = createMemoryTimeline({ search: getHybridSearch(), links: getMemoryLinks(), entities: getMemoryEntities() })
  return instance
}

module.exports = { createMemoryTimeline, getMemoryTimeline }
