// Query-string paging for list routes: ?limit= (1..max) and ?offset= (0..). Anything else, a
// repeated parameter included, is a 400 HttpError. With clamp, a limit above max means max instead
// of a 400 (for routes that always accepted any size). pageResult adds hasMore to a page of items.
const { HttpError } = require('./http-error')

const INTEGER = /^\d{1,9}$/

const parseLimit = (raw, { fallback, max, clamp = false }) => {
  if (raw === undefined) return fallback
  const value = typeof raw === 'string' && INTEGER.test(raw) ? Number(raw) : 0
  if (clamp && value > max) return max
  if (value < 1 || value > max) throw new HttpError(400, `limit must be an integer from 1 to ${max}`)
  return value
}

const parseOffset = (raw) => {
  if (raw === undefined) return 0
  if (typeof raw !== 'string' || !INTEGER.test(raw)) throw new HttpError(400, 'offset must be a non-negative integer')
  return Number(raw)
}

const parsePage = (query, { defaultLimit, maxLimit, clamp }) => ({
  limit: parseLimit(query.limit, { fallback: defaultLimit, max: maxLimit, clamp }),
  offset: parseOffset(query.offset)
})

const pageResult = ({ items, total }, { limit, offset }) => ({
  items,
  total,
  limit,
  offset,
  hasMore: offset + items.length < total
})

module.exports = { parseLimit, parsePage, pageResult }
