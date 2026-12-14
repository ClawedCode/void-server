// Static checks of Tone.js code before an offline render, and the render options. The code runs as the body
// of an async function (so top-level await works); see docs/MEDIA.md "Audio rendering" for the contract.
// The denylist is a usability check that explains up front what cannot work offline; the sandbox (CSP,
// aborted requests, dead proxy) is what actually keeps the page off the network.
const vm = require('vm')
const { HttpError } = require('../http-error')
const { RenderCodeError } = require('../media-render/runner')

const LIMITS = {
  maxDurationSec: 330,
  minSampleRate: 22050,
  maxSampleRate: 48000,
  minChannels: 1,
  maxChannels: 2,
  maxCodeBytes: 200 * 1024
}
const DEFAULTS = { durationSec: 30, sampleRate: 44100, channels: 2 }
const OPTION_FIELDS = new Set(['durationSec', 'sampleRate', 'channels'])

// The page wraps the code the same way, so line numbers agree (columns on line 1 shift by its length)
const WRAP_PREFIX = '(async function () {'
const USER_FILE = 'user-code.js'

// [pattern on the code with comments and strings blanked, code, message]. NETWORK_RULES hold for every engine.
const NETWORK_RULES = [
  [/\bfetch\s*\(/g, 'network', 'fetch() cannot reach the network during an offline render'],
  [/\bXMLHttpRequest\b/g, 'network', 'XMLHttpRequest cannot reach the network during an offline render'],
  [/\bWebSocket\b/g, 'network', 'WebSocket cannot connect during an offline render'],
  [/\bEventSource\b/g, 'network', 'EventSource cannot connect during an offline render'],
  [/\bsendBeacon\b/g, 'network', 'navigator.sendBeacon cannot reach the network during an offline render'],
  [/\bRTCPeerConnection\b/g, 'network', 'WebRTC is not available during an offline render'],
  [/\bimport\s*\(/g, 'dynamic-import', 'import() cannot load modules during an offline render'],
  [/\b(?:Shared)?Worker\s*\(|\bserviceWorker\b|\bimportScripts\b/g, 'worker', 'Workers are not available during an offline render'],
  [/\bget(?:User|Display)Media\b/g, 'input-device', 'getUserMedia needs a microphone or screen; an offline render has none']
]
const DENYLIST = [
  ...NETWORK_RULES,
  [/\bTone\s*\.\s*UserMedia\b/g, 'input-device', 'Tone.UserMedia needs a microphone; an offline render has none']
]
const WARNINGS = [
  [/\bset(?:Timeout|Interval)\s*\(/g, 'wall-clock-timer', 'setTimeout/setInterval run on the wall clock, not the render clock: schedule notes with Tone.Transport instead']
]
const REMOTE_URL = /^\s*(?:(?:https?|wss?|ftp):)?\/\/[^/\s]/i
const SAMPLE_FILE = /\.(?:mp3|wav|ogg|oga|flac|m4a|aac|opus|webm)(?:[?#].*)?\s*$/i
const OUTPUT = /\.\s*to(?:Destination|Master)\s*\(|\bTone\s*\.\s*(?:Destination|Master)\b|\bgetDestination\s*\(/

const bad = (message) => new HttpError(400, message)

// Characters after which a "/" starts a regular expression rather than a division
const REGEX_PREV = /[(,=:[!&|?{};+\-*%<>~^]/
const REGEX_KEYWORD = /\b(?:return|typeof|case|do|else|in|of|new|delete|void|throw|yield|await)$/

/**
 * Blanks comments, string contents and regular expressions (newlines kept, so offsets and lines stay
 * put); expressions inside template literals stay code. -> { masked, strings: [{ value, line, column, quote, start, end }] },
 * start and end being the offsets of a string's text in the code (between its quotes, escapes as written)
 */
const scanSource = (code) => {
  const out = code.split('')
  const strings = []
  let line = 1
  let lineStart = 0
  const blank = (from, to) => { for (let k = from; k < to; k++) if (out[k] !== '\n') out[k] = ' ' }
  const advanceLines = (from, to) => {
    for (let k = from; k < to; k++) if (code[k] === '\n') { line++; lineStart = k + 1 }
  }
  const templateDepth = [] // brace depth at each open ${ of a template literal
  let braces = 0
  let i = 0

  // A string or template chunk from i (just after its opening quote) to the closing quote or "${"
  const readString = (quote) => {
    const start = i
    const startLine = line
    const startColumn = i - lineStart
    let value = ''
    while (i < code.length) {
      const ch = code[i]
      if (ch === '\\') { value += code[i + 1] ?? ''; i += 2; continue }
      if (ch === quote) break
      if (quote === '`' && ch === '$' && code[i + 1] === '{') break
      if (ch === '\n' && quote !== '`') break
      value += ch
      i++
    }
    blank(start, i)
    advanceLines(start, i)
    if (value) strings.push({ value, line: startLine, column: startColumn, quote, start, end: i })
  }

  const previousSignificant = (k) => {
    let j = k - 1
    while (j >= 0 && /\s/.test(out[j])) j--
    return j
  }

  while (i < code.length) {
    const ch = code[i]
    const next = code[i + 1]
    if (ch === '\n') { line++; lineStart = i + 1; i++; continue }
    if (ch === '/' && next === '/') {
      const end = code.indexOf('\n', i)
      const stop = end === -1 ? code.length : end
      blank(i, stop)
      i = stop
      continue
    }
    if (ch === '/' && next === '*') {
      const end = code.indexOf('*/', i + 2)
      const stop = end === -1 ? code.length : end + 2
      blank(i, stop)
      advanceLines(i, stop)
      i = stop
      continue
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      i++
      readString(ch)
      if (ch === '`' && code[i] === '$') { templateDepth.push(braces); braces++; i += 2; continue }
      if (code[i] === ch) i++
      continue
    }
    if (ch === '{') { braces++; i++; continue }
    if (ch === '}') {
      braces--
      if (templateDepth.length && templateDepth[templateDepth.length - 1] === braces) {
        templateDepth.pop()
        i++
        readString('`')
        if (code[i] === '$') { templateDepth.push(braces); braces++; i += 2; continue }
        if (code[i] === '`') i++
        continue
      }
      i++
      continue
    }
    if (ch === '/') {
      const j = previousSignificant(i)
      const before = out.slice(Math.max(0, j - 10), j + 1).join('')
      if (j < 0 || REGEX_PREV.test(out[j]) || REGEX_KEYWORD.test(before)) {
        const start = i + 1
        let k = start
        let inClass = false
        while (k < code.length && code[k] !== '\n') {
          if (code[k] === '\\') { k += 2; continue }
          if (code[k] === '[') inClass = true
          else if (code[k] === ']') inClass = false
          else if (code[k] === '/' && !inClass) break
          k++
        }
        blank(start, k)
        i = k + 1
        continue
      }
    }
    i++
  }
  return { masked: out.join(''), strings }
}

// 1-based line and column of an offset in the code
const positionOf = (code, offset) => {
  const before = code.slice(0, offset)
  const line = before.split('\n').length
  return { line, column: offset - before.lastIndexOf('\n') }
}

const matchAll = (masked, code, rules) => rules.flatMap(([pattern, ruleCode, message]) =>
  [...masked.matchAll(pattern)].map(m => ({ ...positionOf(code, m.index), code: ruleCode, message })))

// Syntax as the page will see it: the code as an async function body, compiled but never run
const syntaxErrors = (code) => {
  try {
    new vm.Script(`${WRAP_PREFIX}${code}\n})`, { filename: USER_FILE }) // eslint-disable-line no-new
    return []
  } catch (err) {
    const [where, , caret] = String(err.stack).split('\n')
    const match = new RegExp(`^${USER_FILE.replace('.', '\\.')}:(\\d+)`).exec(where)
    const line = match ? Number(match[1]) : null
    const caretAt = caret ? caret.indexOf('^') : -1
    const column = line && caretAt >= 0 ? caretAt + 1 - (line === 1 ? WRAP_PREFIX.length : 0) : null
    return [{ line, column, code: 'syntax', message: `SyntaxError: ${err.message}` }]
  }
}

const assertCodeInput = (code) => {
  if (typeof code !== 'string' || !code.trim()) throw bad('code must be a non-empty string')
  if (Buffer.byteLength(code, 'utf8') > LIMITS.maxCodeBytes) throw bad(`code must be at most ${LIMITS.maxCodeBytes / 1024} KB`)
}

// A problem found in a string literal of the code: its place and the start of its text
const stringProblem = (s, code, message) => ({ line: s.line, column: s.column + 1, code, message: `${message}: ${s.value.slice(0, 80)}` })

const byPosition = (a, b) => (a.line ?? 0) - (b.line ?? 0) || (a.column ?? 0) - (b.column ?? 0)

/**
 * Static checks of the code. -> { ok, errors, warnings }, each entry { line, column, code, message }
 * (line and column null when the problem has no single place).
 */
const checkCode = (code) => {
  assertCodeInput(code)
  const syntax = syntaxErrors(code)
  if (syntax.length) return { ok: false, errors: syntax, warnings: [] }

  const { masked, strings } = scanSource(code)
  const errors = matchAll(masked, code, DENYLIST)
  for (const s of strings) {
    if (REMOTE_URL.test(s.value)) {
      errors.push(stringProblem(s, 'remote-url', 'Remote URLs cannot be loaded during an offline render'))
    } else if (SAMPLE_FILE.test(s.value)) {
      errors.push(stringProblem(s, 'sample-file', 'Sample files cannot be loaded during an offline render'))
    }
  }
  if (!/\bTone\b/.test(masked)) {
    errors.push({ line: null, column: null, code: 'no-tone', message: 'The code does not use Tone.js' })
  } else if (!OUTPUT.test(masked)) {
    errors.push({ line: null, column: null, code: 'no-output', message: 'Nothing reaches the output: connect an instrument or effect with .toDestination()' })
  }
  errors.sort(byPosition)
  return { ok: errors.length === 0, errors, warnings: matchAll(masked, code, WARNINGS).sort(byPosition) }
}

// A failed check result as a RenderCodeError (422) naming the first located problem
const checkError = (result) => {
  const first = result.errors.find(e => e.line) || result.errors[0]
  const where = first.line ? ` (line ${first.line})` : ''
  const more = result.errors.length > 1 ? ` and ${result.errors.length - 1} more problem(s)` : ''
  return new RenderCodeError(`${first.message}${where}${more}`, { line: first.line, column: first.column, errors: result.errors })
}

// checkCode, throwing a RenderCodeError (422) with the first located line when the code cannot render
const assertRenderableCode = (code) => {
  const result = checkCode(code)
  if (result.ok) return result
  throw checkError(result)
}

// window.audioDuration = <seconds> in the code (library tracks declare their length this way), or null
const declaredDuration = (code) => {
  const match = /\bwindow\s*\.\s*audioDuration\s*=\s*(\d+(?:\.\d+)?)/.exec(scanSource(String(code)).masked)
  return match ? Number(match[1]) : null
}

const numberIn = (value, name, min, max, { integer = false, exclusiveMin = false } = {}) => {
  const ok = typeof value === 'number' && Number.isFinite(value) && (!integer || Number.isInteger(value)) &&
    (exclusiveMin ? value > min : value >= min) && value <= max
  if (!ok) throw bad(`${name} must be ${integer ? 'an integer' : 'a number'} ${exclusiveMin ? 'above' : 'from'} ${min} ${exclusiveMin ? 'and up to' : 'to'} ${max}`)
  return value
}

/**
 * Render options -> { durationSec, sampleRate, channels }. The duration defaults to the code's
 * window.audioDuration, then 30 s. Unknown fields and out-of-range values are 400s.
 */
const validateRenderOptions = (input = {}, code = '') => {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw bad('Render options must be a JSON object')
  const unknown = Object.keys(input).filter(key => !OPTION_FIELDS.has(key))
  if (unknown.length) throw bad(`Unknown field(s): ${unknown.join(', ')}`)
  const declared = declaredDuration(code)
  const durationSec = input.durationSec !== undefined
    ? numberIn(input.durationSec, 'durationSec', 0, LIMITS.maxDurationSec, { exclusiveMin: true })
    : declared !== null
      ? numberIn(declared, 'window.audioDuration in the code (pass durationSec to override)', 0, LIMITS.maxDurationSec, { exclusiveMin: true })
      : DEFAULTS.durationSec
  const sampleRate = input.sampleRate === undefined
    ? DEFAULTS.sampleRate
    : numberIn(input.sampleRate, 'sampleRate', LIMITS.minSampleRate, LIMITS.maxSampleRate, { integer: true })
  const channels = input.channels === undefined
    ? DEFAULTS.channels
    : numberIn(input.channels, 'channels', LIMITS.minChannels, LIMITS.maxChannels, { integer: true })
  return { durationSec, sampleRate, channels }
}

module.exports = {
  checkCode,
  assertRenderableCode,
  checkError,
  validateRenderOptions,
  declaredDuration,
  // The pieces other engines' checks are built from
  scanSource,
  syntaxErrors,
  matchAll,
  assertCodeInput,
  stringProblem,
  byPosition,
  NETWORK_RULES,
  REMOTE_URL,
  SAMPLE_FILE,
  LIMITS,
  DEFAULTS,
  WRAP_PREFIX,
  USER_FILE
}
