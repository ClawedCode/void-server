// Inline tool calls in owner text: a {{@plugin.tool key=value ...}} placeholder is replaced by the output of
// a pure text tool (registered with pure: true, see services/mcp/tool-registry.js). The grammar is strict:
// a value is a double-quoted string (escapes \" \\ \n \t), a number, true/false, a bare word (letters,
// digits, "_" and "-") or a flat array of those. A placeholder that does not parse, names an unknown or
// non-inline tool, or whose tool fails, times out or answers too much is replaced by a visible
// "[@name: reason]" marker. Tool output is inserted literally and never expanded again, and nothing but the
// named tool's handler ever runs.
const { scrub } = require('./scrub')

const LIMITS = {
  MAX_TEXT: 20000, // characters of input text; longer text is returned unexpanded
  DEFAULT_CALLS: 8,
  MAX_CALLS: 16, // tool runs per expansion, whatever the caller asks for
  MAX_ARGS: 16,
  MAX_ARRAY: 200,
  MAX_OUTPUT: 8 * 1024, // bytes per call
  MAX_TOTAL_OUTPUT: 32 * 1024, // bytes of tool output per expansion
  TIMEOUT_MS: 2000
}

const OPEN = '{{@'
const CLOSE = '}}'
const NAME = /([A-Za-z0-9_-]{1,64})\.([A-Za-z0-9_-]{1,64})/y
const KEY = /[A-Za-z_][A-Za-z0-9_]{0,31}/y
const NUMBER = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y
const WORD = /[A-Za-z_][A-Za-z0-9_-]{0,199}/y
const SPACE = /[ \t\r\n]*/y
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const ESCAPES = { '"': '"', '\\': '\\', n: '\n', t: '\t' }
// What may follow a scalar value: whitespace, the end of the placeholder, or array punctuation
const VALUE_END = /[ \t\r\n,\]]|\}\}|$/y

class ParseError extends Error {}

/**
 * Parses the placeholder starting at text[start] (which must be "{{@"). Returns { call: { name, plugin,
 * tool, args }, end } or { error, name, end }; end is the index just past the placeholder (past the next
 * "}}" on an error, or the end of the text when there is none).
 */
const parsePlaceholder = (text, start) => {
  let i = start + OPEN.length
  let name = null
  const at = (re) => {
    re.lastIndex = i
    const m = re.exec(text)
    if (m) i = re.lastIndex
    return m
  }
  const fail = (message) => { throw new ParseError(message) }
  const skipSpace = () => at(SPACE)[0].length > 0
  const ensureOpen = () => { if (i >= text.length) fail('missing closing "}}"') }

  const string = () => {
    let out = ''
    i++ // opening quote
    while (i < text.length && text[i] !== '"') {
      if (text[i] === '\\') {
        if (!Object.hasOwn(ESCAPES, text[i + 1] ?? '')) fail('unknown escape in a quoted string (use \\" \\\\ \\n or \\t)')
        out += ESCAPES[text[i + 1]]
        i += 2
      } else {
        out += text[i++]
      }
    }
    if (i >= text.length) fail('unterminated string')
    i++ // closing quote
    return out
  }

  const readScalar = (key) => {
    ensureOpen()
    if (text[i] === '"') return string()
    const from = i
    let value
    if (at(NUMBER)) value = Number(text.slice(from, i))
    else if (at(WORD)) {
      const word = text.slice(from, i)
      value = word === 'true' ? true : word === 'false' ? false : word
    } else {
      fail(text[i] === '}' || /\s/.test(text[i]) ? `expected a value after "${key}="` : `invalid value for "${key}"`)
    }
    VALUE_END.lastIndex = i
    if (!VALUE_END.test(text)) fail(`invalid value for "${key}"`)
    return value
  }

  const array = (key) => {
    i++ // [
    const items = []
    skipSpace()
    if (text[i] === ']') { i++; return items }
    for (;;) {
      ensureOpen()
      if (text[i] === '[') fail('nested arrays are not allowed')
      items.push(readScalar(key))
      if (items.length > LIMITS.MAX_ARRAY) fail(`array too long (at most ${LIMITS.MAX_ARRAY} items)`)
      skipSpace()
      if (text[i] === ',') { i++; skipSpace(); continue }
      if (text[i] === ']') { i++; return items }
      fail(`unterminated array for "${key}"`)
    }
  }

  const parse = () => {
    const m = at(NAME)
    if (!m) fail('expected a tool name such as "ascii.box"')
    name = `${m[1]}.${m[2]}`
    const args = {}
    let count = 0
    for (;;) {
      const spaced = skipSpace()
      ensureOpen()
      if (text.startsWith(CLOSE, i)) {
        i += CLOSE.length
        return { name, plugin: m[1], tool: m[2], args }
      }
      if (!spaced) fail('expected an argument or "}}" after the tool name')
      const keyFrom = i
      if (!at(KEY)) fail('expected an argument name')
      const key = text.slice(keyFrom, i)
      if (FORBIDDEN_KEYS.has(key)) fail(`argument "${key}" is not allowed`)
      if (Object.hasOwn(args, key)) fail(`argument "${key}" given twice`)
      if (text[i] !== '=') fail(`expected "=" after "${key}"`)
      i++
      ensureOpen()
      args[key] = text[i] === '[' ? array(key) : readScalar(key)
      if (++count > LIMITS.MAX_ARGS) fail(`too many arguments (at most ${LIMITS.MAX_ARGS})`)
    }
  }

  // A ParseError ends the placeholder; anything else is a bug and propagates
  const outcome = (() => {
    try {
      return { value: parse() }
    } catch (err) {
      if (!(err instanceof ParseError)) throw err
      return { error: err.message }
    }
  })()
  if (!outcome.error) return { call: outcome.value, end: i }
  const close = text.indexOf(CLOSE, start + OPEN.length)
  return { error: outcome.error, name, end: close === -1 ? text.length : close + CLOSE.length }
}

const clipMessage = (message) => {
  const text = scrub(String(message ?? 'failed')).replace(/\s+/g, ' ').trim()
  return text.length > 200 ? `${text.slice(0, 199)}…` : text
}

// Runs a tool handler with a time limit; resolves { output } or { error }.
const runTool = (tool, args) => {
  let timer = null
  const timeout = new Promise(resolve => {
    timer = setTimeout(() => resolve({ error: 'the tool took too long' }), LIMITS.TIMEOUT_MS)
  })
  const run = Promise.resolve()
    .then(() => tool.handler(args))
    .then(output => ({ output }), err => ({ error: clipMessage(err?.message ?? err) }))
  return Promise.race([run, timeout]).finally(() => clearTimeout(timer))
}

/**
 * Expands every placeholder in text. lookup(name) gets "<plugin>.<tool>" and returns a tool ({ handler })
 * or null. maxCalls (default 8, at most 16) bounds how many tools run. Resolves { text, segments, calls,
 * errors }: segments are { type: 'text' | 'tool' | 'error', value } in order (callers that render HTML
 * escape each one), errors are { name, message }.
 */
const expandInlineTools = async (text, { lookup, maxCalls = LIMITS.DEFAULT_CALLS } = {}) => {
  if (typeof text !== 'string') throw new TypeError('expandInlineTools needs a string')
  if (typeof lookup !== 'function') throw new TypeError('expandInlineTools needs a lookup function')
  const budget = Math.max(0, Math.min(LIMITS.MAX_CALLS, Number.isInteger(maxCalls) ? maxCalls : LIMITS.DEFAULT_CALLS))
  const segments = []
  const errors = []
  let calls = 0
  let outputBytes = 0

  const push = (type, value) => {
    if (!value) return
    const last = segments[segments.length - 1]
    if (type === 'text' && last?.type === 'text') last.value += value
    else segments.push({ type, value })
  }
  const pushError = (name, message) => {
    errors.push({ name, message })
    push('error', `[@${name ?? 'error'}: ${message}]`)
  }
  const result = () => ({ text: segments.map(s => s.value).join(''), segments, calls, errors })

  if (text.length > LIMITS.MAX_TEXT) {
    push('text', text)
    errors.push({ name: null, message: `text too long for inline tools (at most ${LIMITS.MAX_TEXT} characters)` })
    return result()
  }

  let pos = 0
  for (let idx = text.indexOf(OPEN); idx !== -1; idx = text.indexOf(OPEN, pos)) {
    push('text', text.slice(pos, idx))
    const parsed = parsePlaceholder(text, idx)
    pos = parsed.end
    if (parsed.error) { pushError(parsed.name, parsed.error); continue }
    const { name, args } = parsed.call
    if (calls >= budget) { pushError(name, `more than ${budget} inline tool calls`); continue }
    const tool = lookup(name)
    if (!tool) { pushError(name, 'unknown inline tool'); continue }
    calls++
    const { output, error } = await runTool(tool, args)
    if (error) { pushError(name, error); continue }
    if (typeof output !== 'string') { pushError(name, 'the tool did not return text'); continue }
    const bytes = Buffer.byteLength(output)
    if (bytes > LIMITS.MAX_OUTPUT) { pushError(name, 'the output is too large'); continue }
    if (outputBytes + bytes > LIMITS.MAX_TOTAL_OUTPUT) { pushError(name, 'the total tool output is too large'); continue }
    outputBytes += bytes
    push('tool', output)
  }
  push('text', text.slice(pos))
  return result()
}

module.exports = { parsePlaceholder, expandInlineTools, LIMITS }
