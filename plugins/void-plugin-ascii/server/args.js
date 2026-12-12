// Strict argument checks for the text tools: arguments come from AI agents and owner text, so unknown keys,
// wrong types and out-of-range values are refused with a message that says what is allowed.
const fail = (message) => { throw new Error(message) }

const checkArgs = (args, allowed) => {
  if (args === null || typeof args !== 'object' || Array.isArray(args)) fail('Arguments must be an object')
  for (const key of Object.keys(args)) {
    if (!allowed.includes(key)) fail(`Unknown argument "${key}" (allowed: ${allowed.join(', ')})`)
  }
  return args
}

const string = (value, name, { max, required = false, fallback = '' } = {}) => {
  if (value === undefined || value === null) {
    if (required) fail(`${name} is required`)
    return fallback
  }
  if (typeof value !== 'string') fail(`${name} must be a string`)
  if (required && !value.trim()) fail(`${name} is required`)
  if ([...value].length > max) fail(`${name} must be at most ${max} characters`)
  return value
}

const integer = (value, name, { min, max, fallback }) => {
  if (value === undefined) return fallback
  if (!Number.isInteger(value) || value < min || value > max) fail(`${name} must be a whole number from ${min} to ${max}`)
  return value
}

const oneOf = (value, name, options, fallback) => {
  if (value === undefined) return fallback
  if (!options.includes(value)) fail(`${name} must be one of ${options.join(', ')}`)
  return value
}

// Tabs become two spaces; other control characters (except newlines) are dropped.
const cleanText = (text) => text.replace(/\r\n?/g, '\n').replace(/\t/g, '  ').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, '')

module.exports = { fail, checkArgs, string, integer, oneOf, cleanText }
