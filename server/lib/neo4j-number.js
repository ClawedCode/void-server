// A Neo4j value as a plain number: driver Integer objects, their {low, high} JSON form, BigInt and plain
// numbers or numeric strings. null, undefined and anything not numeric give `fallback` (null unless asked).
const toNumber = (value, fallback = null) => {
  if (value === null || value === undefined) return fallback
  if (typeof value === 'object') {
    if (typeof value.toNumber === 'function') return value.toNumber()
    if ('low' in value) {
      const low = Number(value.low)
      return 'high' in value ? Number(value.high) * 2 ** 32 + (low >>> 0) : low
    }
  }
  const number = Number(value)
  return Number.isNaN(number) ? fallback : number
}

module.exports = { toNumber }
