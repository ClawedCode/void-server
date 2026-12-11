// Runtime secret scrubber. Redacts known secret shapes and exact values the process knows to be secret
// (registerSecret) from text before it leaves the process: streamed and stored logs, error responses,
// audit entries and prompts sent to AI providers. Redactions read "[redacted:<kind>]".
// Patterns are compiled once; the registered-value pattern is rebuilt only when the set grows.
const util = require('util')
const { wordlists } = require('bip39')

const MIN_SECRET_LENGTH = 8
const MNEMONIC_MIN_WORDS = 12
const BIP39_WORDS = new Set(wordlists.english)

const tag = (kind) => `[redacted:${kind}]`

// Ordered: whole blocks first, then token shapes. Each entry: [kind, regex, replacer?]
// Lookaheads and lazy spans are bounded so repeated partial matches stay linear on large logs.
const KEY_SHAPES = [
  // A full PEM private key block, or a truncated one (BEGIN line plus the key lines that follow).
  ['private-key', /-----BEGIN ((?:[A-Z0-9]+ )*)PRIVATE KEY(?: BLOCK)?-----(?:(?:(?!-----BEGIN )[\s\S]){0,16384}?-----END \1PRIVATE KEY(?: BLOCK)?-----|(?:[ \t]*\r?\n[ \t]*[A-Za-z0-9+/=]{16,})*)/g],
  // header.payload.signature where header and payload are base64url JSON objects ("eyJ" = '{"').
  ['jwt', /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g],
  // sk-..., sk-proj-..., sk-ant-...: 20+ key characters with at least one digit (kebab-case words stay).
  ['api-key', /\bsk-(?=[A-Za-z0-9_-]{0,200}\d)[A-Za-z0-9_-]{20,}/g],
  ['github-token', /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{22,})\b/g],
  ['aws-access-key', /\b(?:AKIA|ASIA|ABIA|ACCA)[A-Z0-9]{16}\b/g],
  // scheme://user:password@host: keep the user and host, redact the password.
  ['url-password', /(\b[a-z][a-z0-9+.-]*:\/\/[^\s:@/]+:)[^\s@/]+(?=@)/gi, (_, head) => `${head}${tag('url-password')}`],
  // Keep the header, redact the credential: "Authorization: Bearer <token>", JSON or key=value forms.
  ['bearer', /(\bauthorization["']?\s*[:=]\s*["']?\s*bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, (_, head) => `${head}${tag('bearer')}`]
]

// Runs of 12+ lowercase 3-8 letter words separated only by whitespace; checked word by word below.
const WORD_RUN = /(?<![A-Za-z0-9_])[a-z]{3,8}(?:\s+[a-z]{3,8}){11,}(?![A-Za-z0-9_])/g
const WORD = /[a-z]+/g

// Replaces every maximal stretch of 12+ consecutive BIP39 words inside a candidate run.
const redactMnemonicRun = (run) => {
  const words = [...run.matchAll(WORD)]
  const spans = []
  let start = -1
  words.forEach((m, i) => {
    const inList = BIP39_WORDS.has(m[0])
    if (inList && start < 0) start = i
    const endsHere = start >= 0 && (!inList || i === words.length - 1)
    if (!endsHere) return
    const last = inList ? i : i - 1
    if (last - start + 1 >= MNEMONIC_MIN_WORDS) spans.push([words[start].index, words[last].index + words[last][0].length])
    start = -1
  })
  if (!spans.length) return run
  let out = ''
  let pos = 0
  for (const [from, to] of spans) {
    out += run.slice(pos, from) + tag('mnemonic')
    pos = to
  }
  return out + run.slice(pos)
}

// ---- registered exact values ----

const registered = new Set()
let registeredPattern = null
let registeredDirty = false

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const registerSecret = (value) => {
  if (typeof value !== 'string') return
  const trimmed = value.trim()
  if (trimmed.length < MIN_SECRET_LENGTH || registered.has(trimmed)) return
  registered.add(trimmed)
  registeredDirty = true
}

// Longest first, so a secret that contains another is redacted whole.
const currentRegisteredPattern = () => {
  if (registeredDirty) {
    const alternatives = [...registered].sort((a, b) => b.length - a.length).map(escapeRegex)
    registeredPattern = alternatives.length ? new RegExp(alternatives.join('|'), 'g') : null
    registeredDirty = false
  }
  return registeredPattern
}

// Credentials that arrive through the environment.
const ENV_SECRET_NAMES = [
  'ADMIN_TOKEN', 'FEDERATION_ADMIN_TOKEN', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'GOOGLE_API_KEY',
  'GEMINI_API_KEY', 'JUPITER_API_KEY', 'HELIUS_API_KEY', 'PINATA_JWT', 'PINATA_API_KEY', 'PINATA_SECRET_API_KEY',
  'NEO4J_PASSWORD'
]

const registerEnvSecrets = (env = process.env) => ENV_SECRET_NAMES.forEach(name => registerSecret(env[name]))

// ---- scrubbing ----

const applyShapes = (text) => KEY_SHAPES.reduce(
  (out, [kind, regex, replacer]) => out.replace(regex, replacer || tag(kind)), text)

const applyRegistered = (text) => {
  const pattern = currentRegisteredPattern()
  return pattern ? text.replace(pattern, tag('secret')) : text
}

const scrub = (text) => {
  if (typeof text !== 'string' || !text) return text
  return applyShapes(applyRegistered(text)).replace(WORD_RUN, redactMnemonicRun)
}

// For prompts sent to AI providers: exact registered secrets and key shapes only. Mnemonic detection is
// skipped because a run of common words can be ordinary user text (registered seeds are still caught).
const scrubForModel = (text) => {
  if (typeof text !== 'string' || !text) return text
  return applyShapes(applyRegistered(text))
}

// The kinds of secret scrub() would redact in text: 'secret' (a registered value), a key shape's kind,
// 'mnemonic'. Empty when there is nothing to redact. For callers that must drop text rather than redact it.
const secretKinds = (text) => {
  if (typeof text !== 'string' || !text) return []
  const kinds = new Set()
  const matches = (regex) => {
    regex.lastIndex = 0
    const found = regex.test(text)
    regex.lastIndex = 0
    return found
  }
  const pattern = currentRegisteredPattern()
  if (pattern && matches(pattern)) kinds.add('secret')
  for (const [kind, regex] of KEY_SHAPES) if (matches(regex)) kinds.add(kind)
  if (text.replace(WORD_RUN, redactMnemonicRun) !== text) kinds.add('mnemonic')
  return [...kinds]
}

// Scrubbed copy of a JSON-like value: strings scrubbed, arrays and objects copied, cycles cut.
const scrubDeep = (value, scrubText = scrub, seen = new WeakSet()) => {
  if (typeof value === 'string') return scrubText(value)
  if (value === null || typeof value !== 'object') return value
  if (typeof value.toJSON === 'function') return scrubDeep(value.toJSON(), scrubText, seen)
  if (seen.has(value)) return '[circular]'
  seen.add(value)
  const out = Array.isArray(value)
    ? value.map(item => scrubDeep(item, scrubText, seen))
    : Object.fromEntries(Object.entries(value).map(([k, v]) => [k, scrubDeep(v, scrubText, seen)]))
  seen.delete(value)
  return out
}

// Wraps console methods so everything printed (and therefore every stored log file) is scrubbed.
const SCRUBBED = Symbol('scrubbed')
const scrubConsole = (target = console) => {
  for (const method of ['log', 'info', 'warn', 'error']) {
    const original = target[method]
    if (typeof original !== 'function' || original[SCRUBBED]) continue
    const wrapped = (...args) => original.call(target, scrub(util.format(...args)))
    wrapped[SCRUBBED] = true
    target[method] = wrapped
  }
  return target
}

module.exports = {
  scrub,
  scrubDeep,
  scrubForModel,
  secretKinds,
  registerSecret,
  registerEnvSecrets,
  scrubConsole
}
