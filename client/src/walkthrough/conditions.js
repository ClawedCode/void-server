const getPath = (obj, path) =>
  String(path).split('.').reduce((cur, key) => (cur === null || cur === undefined ? undefined : cur[key]), obj)

const deepEqual = (a, b) => {
  if (Object.is(a, b)) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  const ka = Object.keys(a)
  const kb = Object.keys(b)
  return ka.length === kb.length && ka.every(k => Object.prototype.hasOwnProperty.call(b, k) && deepEqual(a[k], b[k]))
}

export const evaluateCondition = (cond, state) => {
  if (!cond || typeof cond.state !== 'string') return false
  const value = getPath(state, cond.state)
  if ('equals' in cond) return deepEqual(value, cond.equals)
  if ('exists' in cond) return (value !== undefined && value !== null) === Boolean(cond.exists)
  if ('in' in cond) return Array.isArray(cond.in) && cond.in.some(v => deepEqual(v, value))
  return false
}
