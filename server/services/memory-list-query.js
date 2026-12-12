// Filtered, sorted, paged memory lists (GET /api/memories and /api/memories/filter). Every filter is
// part of the Cypher query, so a page and its total cover all matching memories, not a capped prefix.
// matchesMemoryFilters and compareMemories apply the same rules to the JSON file backup.
const neo4j = require('neo4j-driver')
const { HttpError } = require('../lib/http-error')
const { SHARED, parseScope, scopeOf } = require('./memory-scope')

const SORTS = {
  // toString normalises timestamps stored as a mix of datetimes and strings
  timestamp: 'toString(m.timestamp)',
  importance: 'm.importance',
  relevance: 'm.relevance',
  interactions: 'm.interactions',
  category: 'm.category'
}
const MAX_TAGS = 20
const MAX_FILTER_LENGTH = 200
const STAGE = /^\d{1,3}$/

const bad = (message) => new HttpError(400, message)

// One query-string value: a repeated parameter (an array) is a 400
const single = (query, key) => {
  const value = query[key]
  if (value === undefined || value === '') return undefined
  if (typeof value !== 'string' || value.length > MAX_FILTER_LENGTH) throw bad(`${key} must be a single value of at most ${MAX_FILTER_LENGTH} characters`)
  return value
}

/**
 * Filters from a query string: category, stage (0 included), tags (comma-separated; each matches a tag
 * or the text), minImportance and scope. Absent filters are left out; malformed ones are a 400.
 */
const parseMemoryFilters = (query) => {
  const filters = {}
  const category = single(query, 'category')
  if (category !== undefined) filters.category = category

  const stage = single(query, 'stage')
  if (stage !== undefined) {
    if (!STAGE.test(stage)) throw bad('stage must be a non-negative integer')
    filters.stage = Number(stage)
  }

  const tags = single(query, 'tags')
  if (tags !== undefined) {
    const list = [...new Set(tags.split(',').map(t => t.trim()).filter(Boolean))]
    if (list.length > MAX_TAGS) throw bad(`tags may name at most ${MAX_TAGS} values`)
    if (list.length) filters.tags = list
  }

  const minImportance = single(query, 'minImportance')
  if (minImportance !== undefined) {
    const value = Number(minImportance)
    if (!Number.isFinite(value)) throw bad('minImportance must be a number')
    filters.minImportance = value
  }

  const scope = single(query, 'scope')
  if (scope !== undefined) filters.scope = parseScope(scope)

  return filters
}

// sort=timestamp|importance|relevance|interactions|category and order=ASC|DESC; anything else falls back
const parseMemorySort = (query, fallback = 'timestamp') => ({
  sort: Object.hasOwn(SORTS, query.sort) ? query.sort : fallback,
  order: query.order === 'ASC' ? 'ASC' : 'DESC'
})

/**
 * Cypher for one page of memories matching `filters`, and for their total.
 * limit undefined means every match. Ties fall back to newest first, then id, so pages never overlap.
 */
const buildMemoryListQuery = (filters = {}, { sort = 'timestamp', order = 'DESC', limit, offset = 0 } = {}) => {
  const where = []
  const params = {}
  if (filters.category !== undefined) {
    where.push('m.category = $category')
    params.category = filters.category
  }
  if (filters.stage !== undefined) {
    where.push('m.stage = $stage')
    params.stage = neo4j.int(filters.stage)
  }
  if (filters.minImportance !== undefined) {
    where.push('m.importance >= $minImportance')
    params.minImportance = filters.minImportance
  }
  if (filters.tags?.length) {
    where.push(`any(keyword IN $tags WHERE
      toLower(coalesce(m.content, '')) CONTAINS toLower(keyword)
      OR any(tag IN coalesce(m.tags, []) WHERE toLower(tag) CONTAINS toLower(keyword)))`)
    params.tags = filters.tags
  }
  if (filters.scope !== undefined) {
    where.push(`coalesce(m.scope, '${SHARED}') = $scope`)
    params.scope = filters.scope
  }

  const match = `MATCH (m:Memory)${where.length ? `\nWHERE ${where.join('\n  AND ')}` : ''}`
  const direction = order === 'ASC' ? 'ASC' : 'DESC'
  const sortExpr = SORTS[sort] || SORTS.timestamp
  const tieBreak = sortExpr === SORTS.timestamp ? '' : `, ${SORTS.timestamp} DESC`
  const pageClause = [
    offset > 0 ? 'SKIP $offset' : '',
    limit !== undefined ? 'LIMIT $limit' : ''
  ].filter(Boolean).join(' ')
  const pageParams = {
    ...(offset > 0 && { offset: neo4j.int(offset) }),
    ...(limit !== undefined && { limit: neo4j.int(limit) })
  }

  return {
    cypher: `${match}\nRETURN m\nORDER BY ${sortExpr} ${direction}${tieBreak}, m.id ASC${pageClause ? `\n${pageClause}` : ''}`,
    countCypher: `${match}\nRETURN count(m) AS total`,
    params: { ...params, ...pageParams },
    countParams: params
  }
}

const textOf = (memory) => String(memory.content?.text ?? memory.content ?? '').toLowerCase()

// The same filters over a formatted memory (the JSON file backup)
const matchesMemoryFilters = (memory, filters = {}) => {
  if (filters.category !== undefined && memory.category !== filters.category) return false
  if (filters.stage !== undefined && Number(memory.stage) !== filters.stage) return false
  if (filters.minImportance !== undefined && !(memory.importance >= filters.minImportance)) return false
  if (filters.scope !== undefined && scopeOf(memory) !== filters.scope) return false
  if (filters.tags?.length) {
    const text = textOf(memory)
    const tags = (memory.tags || []).map(t => String(t).toLowerCase())
    const hit = filters.tags.some(keyword => {
      const k = keyword.toLowerCase()
      return text.includes(k) || tags.some(t => t.includes(k))
    })
    if (!hit) return false
  }
  return true
}

const SORT_VALUE = {
  timestamp: m => (m.timestamp == null ? null : String(m.timestamp)),
  importance: m => m.importance ?? null,
  relevance: m => m.metrics?.relevance ?? null,
  interactions: m => m.metrics?.interactions ?? null,
  category: m => m.category ?? null
}

// Missing values sort last in ascending order and first in descending order, as in Cypher
const compareValues = (a, b) => {
  if (a === b) return 0
  if (a === null) return 1
  if (b === null) return -1
  return a < b ? -1 : 1
}

// Comparator matching buildMemoryListQuery's ORDER BY
const compareMemories = (sort = 'timestamp', order = 'DESC') => {
  const value = SORT_VALUE[sort] || SORT_VALUE.timestamp
  const sign = order === 'ASC' ? 1 : -1
  return (a, b) =>
    sign * compareValues(value(a), value(b)) ||
    -compareValues(SORT_VALUE.timestamp(a), SORT_VALUE.timestamp(b)) ||
    compareValues(String(a.id), String(b.id))
}

module.exports = {
  parseMemoryFilters,
  parseMemorySort,
  buildMemoryListQuery,
  matchesMemoryFilters,
  compareMemories
}
