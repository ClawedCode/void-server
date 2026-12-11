// Incident fingerprints. Two occurrences of the same failure rarely have identical text: ids, counts,
// timestamps, addresses and file paths differ every time. fingerprintError() reduces an error to what
// identifies it (its class, its message with the variable parts replaced by placeholders, and the top
// in-repo stack frames without line numbers) and hashes that, so repeats group under one fingerprint.
const crypto = require('crypto')
const os = require('os')
const path = require('path')
const { DATA_DIR } = require('../utils/data-dir')

const REPO_ROOT = path.join(__dirname, '../..')
const MAX_MESSAGE = 300
const MAX_FRAMES = 3

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const toSlashes = (p) => p.split(path.sep).join('/')

// A path prefix and whatever path follows it, up to whitespace, a quote or punctuation.
const pathRun = (prefix) => new RegExp(`${escapeRegex(prefix)}(?:[\\\\/][^\\s'"\`,;)\\]]*)?`, 'g')

// Leading class name in text such as "Uncaught TypeError: x is undefined".
const CLASS_PREFIX = /^(?:Uncaught\s+)?(?:\(in promise\)\s*)?([A-Z][A-Za-z0-9]*(?:Error|Exception))(?::\s*|$)/

// Ordered: later rules would otherwise eat parts of what earlier ones recognise.
const VARIABLE_PARTS = [
  // Query strings and fragments of URLs
  [/(\b[a-z][a-z0-9+.-]*:\/\/[^\s?#'"<>]*)[?#][^\s'"<>]*/gi, '$1'],
  [/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<uuid>'],
  [/\b\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?(?![\w:])/g, '<time>'],
  [/\b\d{2}:\d{2}:\d{2}(?:\.\d+)?\b/g, '<time>'],
  // IPv6 in brackets (with an optional port), then bare IPv6 with "::", then IPv4 (with an optional port)
  [/\[[0-9a-f:.]*:[0-9a-f:.]*\](?::\d{1,5})?/gi, '<ip>'],
  [/(?<![\w:.])[0-9a-f]{0,4}(?::[0-9a-f]{0,4}){1,6}::?[0-9a-f]{0,4}(?::[0-9a-f]{0,4}){0,6}(?![\w:])/gi, (m) => (m.includes('::') ? '<ip>' : m)],
  [/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d{1,5})?\b/g, '<ip>'],
  [/(?<=[A-Za-z0-9\]>]):\d{2,5}\b/g, ':<port>'],
  [/\b0x[0-9a-f]+\b/gi, '<hex>'],
  [/\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{8,}\b/gi, '<hex>'],
  // Long mixed letter/digit tokens: peer ids, keys, addresses in other encodings
  [/\b(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{16,}\b/g, '<id>'],
  [/\d+(?:\.\d+)?/g, '<n>']
]

const locationOptions = ({ repoRoot = REPO_ROOT, dataDir = DATA_DIR } = {}) => ({
  repoRoot: path.resolve(repoRoot),
  dataDir: path.resolve(dataDir)
})

// Absolute locations that differ between installs: data dir -> <data>, repo root -> relative, home -> ~.
const stripLocations = (text, { repoRoot, dataDir }) => {
  let out = text.replace(pathRun(dataDir), '<data>')
  out = out.split(`${repoRoot}${path.sep}`).join('').split(`${repoRoot}/`).join('')
  const home = os.homedir()
  return home && home.length > 1 ? out.split(home).join('~') : out
}

const clip = (text, max) => (text.length > max ? text.slice(0, max) : text)

// The message with every variable part replaced by a placeholder, whitespace collapsed.
const normalizeMessage = (message, options) => {
  const locations = locationOptions(options)
  const text = stripLocations(String(message ?? ''), locations)
  const replaced = VARIABLE_PARTS.reduce((out, [pattern, replacement]) => out.replace(pattern, replacement), text)
  return clip(replaced.replace(/\s+/g, ' ').trim(), MAX_MESSAGE)
}

// One stack line -> { fn, loc } (V8 "at fn (loc)" / "at loc", or "fn@loc"), or null.
const parseFrame = (line) => {
  const v8 = /^\s*at\s+(?:async\s+)?(.*)$/.exec(line)
  if (v8) {
    const rest = v8[1].trim()
    const paren = /^(.*?) \((.*)\)$/.exec(rest)
    return paren ? { fn: paren[1], loc: paren[2] } : { fn: '', loc: rest }
  }
  const at = /^([^@\s]*)@(\S+)$/.exec(line.trim())
  return at ? { fn: at[1], loc: at[2] } : null
}

const ASSET_HASH = /-(?=[A-Za-z0-9_-]*[0-9A-Z])[A-Za-z0-9_-]{8}\.(m?js)$/

// Frame location without line/column, or null for frames outside this code base.
const frameLocation = (loc, { repoRoot }) => {
  const bare = loc.replace(/^file:\/\//, '').replace(/(?::\d+){1,2}$/, '')
  const url = /^https?:\/\/[^/?#]+(\/[^?#]*)?/i.exec(bare)
  if (url) {
    const urlPath = url[1] || '/'
    return urlPath.includes('/node_modules/') ? null : urlPath.replace(ASSET_HASH, '-<hash>.$1')
  }
  if (!path.isAbsolute(bare) || !bare.startsWith(`${repoRoot}${path.sep}`)) return null
  const relative = toSlashes(path.relative(repoRoot, bare))
  return relative.split('/').includes('node_modules') ? null : relative
}

// The top in-repo frames as "fn path" (no line numbers, paths relative to the repo or URL paths).
const stackFrames = (stack, options) => {
  if (typeof stack !== 'string') return []
  const locations = locationOptions(options)
  const frames = []
  for (const line of stack.split('\n')) {
    const frame = parseFrame(line)
    const loc = frame && frameLocation(frame.loc, locations)
    if (!loc) continue
    frames.push(frame.fn ? `${frame.fn} ${loc}` : loc)
    if (frames.length === MAX_FRAMES) break
  }
  return frames
}

// { errorClass, message, stack } from an Error, a { name, message, stack } object, a string or anything else.
const describeError = (error) => {
  const isObject = error !== null && typeof error === 'object'
  let message = isObject ? String(error.message ?? '') : String(error ?? '')
  let errorClass = isObject && typeof error.name === 'string' && error.name ? error.name : ''
  const stack = isObject && typeof error.stack === 'string' ? error.stack : null
  const prefixed = CLASS_PREFIX.exec(message)
  if (prefixed && (!errorClass || errorClass === 'Error')) {
    errorClass = prefixed[1]
    message = message.slice(prefixed[0].length)
  }
  message = message.replace(/^Uncaught\s+/, '')
  return { errorClass: errorClass || 'Error', message, stack }
}

const fingerprintError = (error, options) => {
  const { errorClass, message, stack } = describeError(error)
  const normalized = normalizeMessage(message, options)
  const frames = stackFrames(stack, options)
  const fingerprint = crypto.createHash('sha256')
    .update([errorClass, normalized, ...frames].join('\n'))
    .digest('hex')
    .slice(0, 16)
  return { fingerprint, errorClass, message: normalized, frames }
}

module.exports = { fingerprintError, describeError, normalizeMessage, stackFrames, stripLocations: (text, options) => stripLocations(text, locationOptions(options)) }
