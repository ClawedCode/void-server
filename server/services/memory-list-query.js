// Filtered, sorted, paged memory lists (GET /api/memories and /api/memories/filter). Every filter is
// part of the Cypher query, so a page and its total cover all matching memories, not a capped prefix.
const { utcInstant } = require('../lib/neo4j-time')
const neo4j = require('neo4j-driver')
const { HttpError } = require('../lib/http-error')
const { SHARED, parseScope } = require('./memory-scope')
const { OWN_SOURCE } = require('./memory-record-state')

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
// A day (YYYY-MM-DD, read as UTC midnight) or a full date-time with a zone
const DATE_OR_TIME = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2}))?$/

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
 * or the text), minImportance, scope, and from (inclusive) / to (exclusive) on the timestamp. Absent filters are left out; malformed ones are a 400.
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

  for (const key of ['from', 'to']) {
    const value = single(query, key)
    if (value === undefined) continue
    if (!DATE_OR_TIME.test(value) || !Number.isFinite(Date.parse(value))) throw bad(`${key} must be an ISO date or date-time`)
    filters[key] = new Date(value).toISOString()
  }
  if (filters.from && filters.to && filters.from >= filters.to) throw bad('from must be before to')

  return filters
}

// sort=timestamp|importance|relevance|interactions|category and order=ASC|DESC; anything else falls back
const parseMemorySort = (query, fallback = 'timestamp') => ({
  sort: Object.hasOwn(SORTS, query.sort) ? query.sort : fallback,
  order: query.order === 'ASC' ? 'ASC' : 'DESC'
})

/**
 * Cypher for one page of memories matching `filters`, and for their total. Besides the parsed filters, two that
 * only server code sets (never a query string): `anyTag` (a list; a memory with one of these exact tags) and
 * `ownOnly` (true: only this server's own memories, no untrusted source; memory-record-state.OWN_SOURCE).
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
  if (filters.anyTag?.length) {
    where.push('any(tag IN coalesce(m.tags, []) WHERE tag IN $anyTag)')
    params.anyTag = filters.anyTag
  }
  if (filters.ownOnly === true) where.push(OWN_SOURCE('m'))
  // from is inclusive, to exclusive, compared in UTC; a timestamp that cannot be read matches neither (neo4j-time)
  if (filters.from !== undefined) {
    where.push(`${utcInstant('m')} >= datetime($from)`)
    params.from = filters.from
  }
  if (filters.to !== undefined) {
    where.push(`${utcInstant('m')} < datetime($to)`)
    params.to = filters.to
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

module.exports = {
  parseMemoryFilters,
  parseMemorySort,
  buildMemoryListQuery
}
