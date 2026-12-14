// A small, strict subset of JSON Schema for typed plugin messages (the plugin bus). Plugin authors write
// schemas in their manifest; the bus checks every request, response and event payload against them.
//
//   checkSchema(schema)          -> null, or the first problem with the schema itself
//   validate(schema, value)      -> null, or the first problem with the value ("input.text must be a string")
//
// Supported keywords: type ("object", "array", "string", "number", "integer", "boolean", "null", or a list of
// them), description, enum, properties, required, additionalProperties (boolean), items, minLength, maxLength,
// minimum, maximum, minItems, maxItems. Anything else makes the schema invalid, so an author is never misled by
// a keyword that is silently ignored. Unlike JSON Schema, objects are closed by default: a property that is not
// listed is refused unless additionalProperties is true. There is no pattern keyword (no regex from a plugin
// runs on the bus).

const TYPES = ['object', 'array', 'string', 'number', 'integer', 'boolean', 'null']
const KEYWORDS = new Set(['type', 'description', 'enum', 'properties', 'required', 'additionalProperties', 'items',
  'minLength', 'maxLength', 'minimum', 'maximum', 'minItems', 'maxItems'])
const MAX_DEPTH = 8
const MAX_ENUM = 100
const MAX_SCHEMA_BYTES = 8 * 1024

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const isCount = (v) => Number.isInteger(v) && v >= 0
const typesOf = (schema) => (Array.isArray(schema.type) ? schema.type : [schema.type])

function schemaProblem (schema, at, depth) {
  if (depth > MAX_DEPTH) return `${at} nests deeper than ${MAX_DEPTH} levels`
  if (!isPlainObject(schema)) return `${at} must be an object`
  const unknown = Object.keys(schema).find(k => !KEYWORDS.has(k))
  if (unknown) return `${at} uses an unsupported keyword "${unknown.slice(0, 40)}"`
  const types = typesOf(schema)
  if (!types.length || !types.every(t => TYPES.includes(t))) return `${at}.type must be one of ${TYPES.join(', ')} (or a list of them)`
  if (schema.description !== undefined && (typeof schema.description !== 'string' || schema.description.length > 500)) {
    return `${at}.description must be a string of at most 500 characters`
  }
  if (schema.enum !== undefined && !(Array.isArray(schema.enum) && schema.enum.length > 0 && schema.enum.length <= MAX_ENUM &&
    schema.enum.every(v => v === null || ['string', 'number', 'boolean'].includes(typeof v)))) {
    return `${at}.enum must be a list of 1-${MAX_ENUM} strings, numbers, booleans or null`
  }
  for (const key of ['minLength', 'maxLength', 'minItems', 'maxItems']) {
    if (schema[key] !== undefined && !isCount(schema[key])) return `${at}.${key} must be a whole number of at least 0`
  }
  for (const key of ['minimum', 'maximum']) {
    if (schema[key] !== undefined && !Number.isFinite(schema[key])) return `${at}.${key} must be a number`
  }
  if (schema.additionalProperties !== undefined && typeof schema.additionalProperties !== 'boolean') {
    return `${at}.additionalProperties must be true or false`
  }
  if (schema.properties !== undefined) {
    if (!isPlainObject(schema.properties)) return `${at}.properties must be an object`
    for (const [name, sub] of Object.entries(schema.properties)) {
      const problem = schemaProblem(sub, `${at}.properties.${name}`, depth + 1)
      if (problem) return problem
    }
  }
  if (schema.required !== undefined) {
    if (!Array.isArray(schema.required) || !schema.required.every(k => typeof k === 'string')) return `${at}.required must be a list of property names`
    const missing = schema.required.find(k => !Object.hasOwn(schema.properties || {}, k))
    if (missing !== undefined) return `${at}.required names "${missing.slice(0, 40)}", which is not in properties`
  }
  if (schema.items !== undefined) {
    const problem = schemaProblem(schema.items, `${at}.items`, depth + 1)
    if (problem) return problem
  }
  return null
}

/** null when the schema uses only the supported subset and fits in 8 KiB; otherwise the first problem. */
function checkSchema (schema, at = 'schema') {
  const problem = schemaProblem(schema, at, 0)
  if (problem) return problem
  if (JSON.stringify(schema).length > MAX_SCHEMA_BYTES) return `${at} is larger than ${MAX_SCHEMA_BYTES} bytes`
  return null
}

const typeOfValue = (value) => {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  return typeof value
}

const matchesType = (type, value) => {
  if (type === 'integer') return Number.isInteger(value)
  if (type === 'number') return typeof value === 'number' && Number.isFinite(value)
  return typeOfValue(value) === type
}

function valueProblem (schema, value, at) {
  const types = typesOf(schema)
  if (!types.some(t => matchesType(t, value))) return `${at} must be ${types.join(' or ')}`
  if (schema.enum && !schema.enum.includes(value)) return `${at} must be one of ${schema.enum.map(v => JSON.stringify(v)).join(', ').slice(0, 200)}`
  if (typeof value === 'string') {
    const length = [...value].length
    if (schema.minLength !== undefined && length < schema.minLength) return `${at} must be at least ${schema.minLength} characters`
    if (schema.maxLength !== undefined && length > schema.maxLength) return `${at} must be at most ${schema.maxLength} characters`
  }
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) return `${at} must be at least ${schema.minimum}`
    if (schema.maximum !== undefined && value > schema.maximum) return `${at} must be at most ${schema.maximum}`
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) return `${at} must have at least ${schema.minItems} items`
    if (schema.maxItems !== undefined && value.length > schema.maxItems) return `${at} must have at most ${schema.maxItems} items`
    if (schema.items) {
      for (let i = 0; i < value.length; i++) {
        const problem = valueProblem(schema.items, value[i], `${at}[${i}]`)
        if (problem) return problem
      }
    }
  }
  if (isPlainObject(value)) {
    const properties = schema.properties || {}
    for (const key of schema.required || []) {
      if (!Object.hasOwn(value, key)) return `${at}.${key} is required`
    }
    for (const [key, item] of Object.entries(value)) {
      if (Object.hasOwn(properties, key)) {
        const problem = valueProblem(properties[key], item, `${at}.${key}`)
        if (problem) return problem
      } else if (schema.additionalProperties !== true) {
        return `${at} has an unexpected property "${key.slice(0, 40)}"`
      }
    }
  }
  return null
}

/** null when value matches schema (a schema checkSchema accepted), otherwise the first problem, prefixed with `at`. */
const validate = (schema, value, at = 'value') => valueProblem(schema, value, at)

module.exports = { checkSchema, validate }
