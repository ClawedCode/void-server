// The part of the memory graph a Visualization view reads: every memory, one category, a time window, or a category
// within a window. Lets the explorer, its clusters and the overview open a slice of a graph larger than the
// 5,000 memories a view holds. Pure: parsing (400 on bad input) and the Cypher filter for memory `m`.
const { HttpError } = require('../lib/http-error')
const { utcInstant } = require('../lib/neo4j-time')

const DAY = /^\d{4}-\d{2}-\d{2}$/
// Categories are free text; the overview leaves out (and counts) longer ones, so every group it offers opens
const MAX_CATEGORY_LENGTH = 1000
const YEAR_10000 = "datetime({year: 10000, month: 1, day: 1, timezone: 'UTC'})"
// What a memory without a category is grouped and opened as
const UNCATEGORIZED = 'uncategorized'
const CATEGORY = `coalesce(m.category, '${UNCATEGORIZED}')`

const bad = (message) => new HttpError(400, message)

const single = (query, key) => {
  const value = query[key]
  if (value === undefined || value === '') return undefined
  if (typeof value !== 'string') throw bad(`${key} must be a single value`)
  return value
}

const parseDay = (raw, key) => {
  if (raw === undefined) return null
  const date = new Date(`${raw}T00:00:00Z`)
  if (!DAY.test(raw) || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== raw) {
    throw bad(`${key} must be a date (YYYY-MM-DD)`)
  }
  return raw
}

/** { category, from, to } from a query string; each null when absent. from is inclusive, to exclusive. */
const parseGraphScope = (query = {}) => {
  const category = single(query, 'category') ?? null
  if (category !== null && category.length > MAX_CATEGORY_LENGTH) throw bad(`category must be at most ${MAX_CATEGORY_LENGTH} characters`)
  const from = parseDay(single(query, 'from'), 'from')
  const to = parseDay(single(query, 'to'), 'to')
  if (from && to && from >= to) throw bad('from must be before to')
  return { category, from, to }
}

const isScoped = (scope) => Boolean(scope && (scope.category !== null || scope.from || scope.to))

/**
 * A WHERE clause on memory `m` for the scope (an empty string when unscoped) and its parameters. Dates compare in UTC
 * (neo4j-time), the same days the overview and the timeline group by; a memory whose timestamp cannot be read is in
 * no date scope.
 */
const scopeWhere = (scope) => {
  const conditions = []
  const params = {}
  if (scope?.category != null) {
    conditions.push(`${CATEGORY} = $scopeCategory`)
    params.scopeCategory = scope.category
  }
  if (scope?.from) {
    conditions.push(`${utcInstant('m')} >= datetime($scopeFrom)`)
    params.scopeFrom = scope.from
  }
  if (scope?.to) {
    conditions.push(`${utcInstant('m')} < datetime($scopeTo)`)
    params.scopeTo = scope.to
  } else if (scope?.from) {
    // Open ended only for the last period of year 9999, which ends where four-digit years do, as it does there
    conditions.push(`${utcInstant('m')} < ${YEAR_10000}`)
  }
  return { where: conditions.length ? `WHERE ${conditions.join(' AND ')}` : '', params }
}

/** A key that tells scopes apart, for caches */
const scopeKey = (scope) => JSON.stringify([scope?.category ?? null, scope?.from ?? null, scope?.to ?? null])

module.exports = { parseGraphScope, scopeWhere, scopeKey, isScoped, single, parseDay, UNCATEGORIZED, CATEGORY, MAX_CATEGORY_LENGTH }
