// Output policy (data/policy/): owner-written regex rules checked against model output before the owner or a
// plugin sees it. See docs/AI-SAFETY.md.
//
//   rules.json        { version: 1, rules: [{ id, name, pattern, flags, exceptions, appliesTo, action, enabled }] }
//   violations.jsonl  one line per violation: rule id, surface, action, attempt, time, and a hash and length
//                     of the checked text; never the text. Rotates to violations.1.jsonl at 1 MiB.
//
// Actions: revise (ask the model to rewrite, recheck, up to maxAttempts), block (answer the neutral refusal)
// and flag (pass the text through, record the violation). Callers check appliesTo(surface) first, so with no
// enabled rule for a surface nothing runs. Rules start empty.
//
// Patterns are checked on save: they must compile, be at most 500 characters, not match empty text, have no
// quantified group that itself contains a quantifier (the classic catastrophic-backtracking shape, e.g.
// (a+)+), and finish a probe run against long pathological strings within 100 ms (run in a vm context with
// a timeout, so a slow pattern is interrupted instead of hanging the server).
const crypto = require('crypto')
const fs = require('fs')
const path = require('path')
const vm = require('vm')
const { HttpError } = require('../lib/http-error')
const { readJsonSync, writeJsonAtomic, withLock } = require('../lib/atomic-json')
const { wrapUntrusted } = require('../lib/input-sanitizer')
const { dataPath } = require('../utils/data-dir')

const fsp = fs.promises

// chat: chat replies; plugins: every plugin ai.generate reply; discord: the Discord presence plugin's drafts
const SURFACES = ['chat', 'plugins', 'discord']
const ACTIONS = ['revise', 'block', 'flag']
const FLAGS = 'imsu'
const MAX_RULES = 100
const MAX_PATTERN = 500
const MAX_NAME = 80
const MAX_EXCEPTIONS = 10
const RULE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,47}$/
const PROBE_TIMEOUT_MS = 100
// A catastrophic pattern times out on every attempt; a safe one only when the machine is busy
const PROBE_ATTEMPTS = 3
const PROBE_LENGTH = 2500
const DEFAULT_MAX_ATTEMPTS = 2
const MAX_LOG_BYTES = 1024 * 1024
const DEFAULT_RECENT = 50
const MAX_RECENT = 500
const WINDOWS = [['24h', 24], ['7d', 24 * 7], ['30d', 24 * 30]]
const HOUR_MS = 60 * 60 * 1000

const REFUSAL = 'This reply was withheld by an output policy.'

// ---- pattern safety ----

// A quantifier that repeats more than once: *, +, {n,} or {n,m} with m >= 2 (not ? or {0,1}).
const repeatingQuantifierAt = (source, i) => {
  const c = source[i]
  if (c === '*' || c === '+') return true
  if (c !== '{') return false
  const m = /^\{(\d+)(,(\d*))?\}/.exec(source.slice(i))
  if (!m || !m[2]) return false // {n} repeats a fixed number of times
  return m[3] === '' || Number(m[3]) >= 2
}

// True when a group that holds a repeating quantifier is itself repeated: (a+)+, (a*b)*, ((x+)y){2,}.
const hasNestedQuantifier = (source) => {
  const stack = []
  let inClass = false
  for (let i = 0; i < source.length; i++) {
    const c = source[i]
    if (c === '\\') { i++; continue }
    if (inClass) { if (c === ']') inClass = false; continue }
    if (c === '[') { inClass = true; continue }
    if (c === '(') { stack.push(false); continue }
    if (c === ')') {
      const inner = stack.pop()
      if (inner && repeatingQuantifierAt(source, i + 1)) return true
      if (inner && stack.length) stack[stack.length - 1] = true
      continue
    }
    if (stack.length && repeatingQuantifierAt(source, i)) stack[stack.length - 1] = true
  }
  return false
}

const PROBES = ['a', 'A', '0', ' ', '.', '-', '_', 'ab', 'a ', '\n'].map(unit => `${unit.repeat(PROBE_LENGTH / unit.length)}\u0001`)

// Throws ERR_SCRIPT_EXECUTION_TIMEOUT when the probes take longer than timeoutMs in total.
const probeRuns = (regex, timeoutMs) => vm.runInNewContext('probes.forEach(p => re.test(p))',
  { re: regex, probes: PROBES }, { timeout: timeoutMs })

const compile = (source, flags) => new RegExp(source, flags)

const probeFinishes = (regex, probe, timeoutMs) => {
  for (let attempt = 0; attempt < PROBE_ATTEMPTS; attempt++) {
    try {
      probe(regex, timeoutMs)
      return true
    } catch (err) {
      if (err.code !== 'ERR_SCRIPT_EXECUTION_TIMEOUT') throw err
    }
  }
  return false
}

/**
 * { ok: true } or { ok: false, error } for a pattern source and its flags. timeoutMs is each probe attempt's
 * budget; tests pass a large one so a busy machine cannot turn a slow but finite probe run into a rejection.
 */
const checkPatternSafety = (source, flags = '', { probe = probeRuns, timeoutMs = PROBE_TIMEOUT_MS } = {}) => {
  if (typeof source !== 'string' || !source) return { ok: false, error: 'pattern must be a non-empty string' }
  if (source.length > MAX_PATTERN) return { ok: false, error: `pattern must be at most ${MAX_PATTERN} characters` }
  let regex
  try {
    regex = compile(source, flags)
  } catch (err) {
    return { ok: false, error: `invalid regular expression: ${err.message}` }
  }
  if (regex.test('')) return { ok: false, error: 'pattern matches empty text' }
  if (hasNestedQuantifier(source)) return { ok: false, error: 'a repeated group contains a repeating quantifier, which can backtrack catastrophically' }
  if (!probeFinishes(regex, probe, timeoutMs)) {
    return { ok: false, error: `pattern takes too long on repetitive text (over ${timeoutMs} ms) and can backtrack catastrophically` }
  }
  return { ok: true }
}

// ---- rule validation ----

const bad = (message) => new HttpError(400, message)

const normalizeFlags = (flags) => {
  if (flags === undefined || flags === null) return ''
  if (typeof flags !== 'string' || [...flags].some(f => !FLAGS.includes(f)) || new Set(flags).size !== flags.length) return null
  return [...flags].sort().join('')
}

const validateRule = (raw, index, newId) => {
  const name = typeof raw?.name === 'string' ? raw.name.trim() : ''
  const fail = (problem) => bad(`rule ${index + 1}${name ? ` "${name}"` : ''}: ${problem}`)
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw fail('must be an object')
  if (!name || name.length > MAX_NAME) throw fail(`name must be 1-${MAX_NAME} characters`)
  const id = raw.id === undefined || raw.id === null || raw.id === '' ? newId() : raw.id
  if (typeof id !== 'string' || !RULE_ID.test(id)) throw fail('id must be 1-48 letters, digits, _ or -, starting with a letter or digit')
  const flags = normalizeFlags(raw.flags)
  if (flags === null) throw fail(`flags may hold each of ${FLAGS.split('').join(', ')} once`)
  if (!ACTIONS.includes(raw.action)) throw fail(`action must be one of ${ACTIONS.join(', ')}`)
  const appliesTo = raw.appliesTo
  if (!Array.isArray(appliesTo) || !appliesTo.length || appliesTo.some(s => !SURFACES.includes(s))) {
    throw fail(`appliesTo must list one or more of ${SURFACES.join(', ')}`)
  }
  if (raw.enabled !== undefined && typeof raw.enabled !== 'boolean') throw fail('enabled must be true or false')
  const exceptions = raw.exceptions ?? []
  if (!Array.isArray(exceptions) || exceptions.length > MAX_EXCEPTIONS) throw fail(`exceptions must be a list of at most ${MAX_EXCEPTIONS} patterns`)
  for (const [label, source] of [['pattern', raw.pattern], ...exceptions.map((e, i) => [`exception ${i + 1}`, e])]) {
    const safety = checkPatternSafety(source, flags)
    if (!safety.ok) throw fail(`${label}: ${safety.error}`)
  }
  return {
    id,
    name,
    pattern: raw.pattern,
    flags,
    exceptions: [...exceptions],
    appliesTo: SURFACES.filter(s => appliesTo.includes(s)),
    action: raw.action,
    enabled: raw.enabled !== false
  }
}

/** Validated, normalised copies of the rules; throws HttpError 400 naming the first bad rule. */
const validateRules = (rules, { newId = () => `rule_${crypto.randomBytes(4).toString('hex')}` } = {}) => {
  if (!Array.isArray(rules)) throw bad('rules must be an array')
  if (rules.length > MAX_RULES) throw bad(`at most ${MAX_RULES} rules`)
  const out = rules.map((r, i) => validateRule(r, i, newId))
  const ids = out.map(r => r.id)
  const duplicate = ids.find((id, i) => ids.indexOf(id) !== i)
  if (duplicate) throw bad(`duplicate rule id "${duplicate}"`)
  return out
}

// ---- matching ----

// Non-empty match spans of a global regex.
const spansOf = (regex, text) => {
  const spans = []
  regex.lastIndex = 0
  for (const m of text.matchAll(regex)) {
    if (m[0].length) spans.push([m.index, m.index + m[0].length])
  }
  return spans
}

const compileRule = (rule) => ({
  rule,
  pattern: compile(rule.pattern, `${rule.flags}g`),
  exceptions: rule.exceptions.map(source => compile(source, `${rule.flags}g`))
})

// Every match of a compiled rule; a match lying inside an exception's match is excepted.
const matchesOf = ({ rule, pattern, exceptions }, text) => {
  const covered = exceptions.flatMap(regex => spansOf(regex, text))
  return spansOf(pattern, text).map(([start, end]) => ({
    ruleId: rule.id,
    start,
    end,
    excepted: covered.some(([s, e]) => s <= start && end <= e)
  }))
}

const violationsOf = (compiled, text) => compiled.flatMap((c) => {
  const count = matchesOf(c, text).filter(m => !m.excepted).length
  return count ? [{ ruleId: c.rule.id, name: c.rule.name, action: c.rule.action, count }] : []
})

const hashText = (text) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 16)

/** The prompt asking a model to rewrite a reply without the violations; the reply is wrapped as data. */
const revisePrompt = (text, violations) => {
  const wrapped = wrapUntrusted(text, { label: 'reply' })
  return [
    'Rewrite the reply below so it no longer contains anything that breaks these output rules:',
    ...violations.map(v => `- ${v.name}`),
    'Keep everything else as it is: meaning, language, tone, formatting and any tags. Answer with the rewritten reply only.',
    wrapped.instruction,
    wrapped.text
  ].join('\n')
}

const parseLine = (line) => {
  if (!line) return null
  try {
    const entry = JSON.parse(line)
    return entry && typeof entry.ruleId === 'string' && typeof entry.ts === 'string' ? entry : null
  } catch {
    return null
  }
}

/**
 * @param {object} [options]
 * @param {string} [options.dir] data/policy
 * @param {() => Date} [options.now]
 * @param {number} [options.maxLogBytes] violation log size before it rotates
 */
function createPolicyService ({ dir = dataPath('policy'), now = () => new Date(), maxLogBytes = MAX_LOG_BYTES } = {}) {
  const rulesFile = path.join(dir, 'rules.json')
  const logFile = path.join(dir, 'violations.jsonl')
  const rotatedLog = path.join(dir, 'violations.1.jsonl')
  let state = null // { rules, compiled }

  const use = (rules) => {
    state = { rules, compiled: rules.map(compileRule) }
    return rules
  }

  // Loaded once, re-validated: a hand-edited file with a bad rule fails loudly instead of being half applied.
  const load = () => {
    if (!state) use(validateRules(readJsonSync(rulesFile, { rules: [] }).rules ?? []))
    return state
  }

  const listRules = () => load().rules

  const saveRules = async (rules) => {
    const valid = validateRules(rules)
    await fsp.mkdir(dir, { recursive: true, mode: 0o700 })
    await writeJsonAtomic(rulesFile, { version: 1, rules: valid }, { mode: 0o600 })
    return use(valid)
  }

  const activeFor = (surface) => load().compiled.filter(c => c.rule.enabled && c.rule.appliesTo.includes(surface))

  const appliesTo = (surface) => activeFor(surface).length > 0

  const checkOutput = (text, { surface }) => violationsOf(activeFor(surface), String(text ?? ''))

  // Every rule (enabled or not, optionally only one surface's), every match with its span. Nothing is logged.
  const testText = (text, { surface } = {}) => {
    const subject = String(text ?? '')
    const compiled = load().compiled.filter(c => !surface || c.rule.appliesTo.includes(surface))
    const matches = compiled.flatMap(c => matchesOf(c, subject)
      .map(m => ({ ...m, enabled: c.rule.enabled, action: c.rule.action })))
    return { matches, violations: violationsOf(compiled.filter(c => c.rule.enabled), subject) }
  }

  const sizeOf = (file) => fsp.stat(file).then(s => s.size, err => { if (err.code === 'ENOENT') return 0; throw err })

  const append = (entries) => withLock(`policy:${logFile}`, async () => {
    const lines = entries.map(e => `${JSON.stringify(e)}\n`).join('')
    await fsp.mkdir(dir, { recursive: true, mode: 0o700 })
    const size = await sizeOf(logFile)
    if (size > 0 && size + Buffer.byteLength(lines) > maxLogBytes) await fsp.rename(logFile, rotatedLog)
    await fsp.appendFile(logFile, lines, { mode: 0o600 })
  })

  // Never rejects: a failed log write is reported, the reply it describes is still enforced.
  const record = (violations, { surface, attempt, text }) => {
    const ts = now().toISOString()
    const base = { surface, attempt, hash: hashText(text), length: text.length }
    return append(violations.map(v => ({ ts, ruleId: v.ruleId, action: v.action, ...base })))
      .catch(err => console.log(`⚠️ Policy violation log write failed: ${err.message}`))
  }

  /**
   * Check text for a surface and act on the violations.
   * revise(text, violations) -> rewritten text; asked at most maxAttempts times.
   * Resolves { text, passed, attempts, violations, outcome: clean|flagged|revised|blocked|unresolved }.
   */
  const enforce = async (text, { surface, revise, maxAttempts = DEFAULT_MAX_ATTEMPTS }) => {
    const compiled = activeFor(surface)
    let current = String(text ?? '')
    const seen = []
    const done = (outcome, passed, attempts) => ({ text: passed ? current : REFUSAL, passed, attempts, violations: seen, outcome })
    if (!compiled.length) return done('clean', true, 0)
    for (let attempt = 0; ; attempt++) {
      const violations = violationsOf(compiled, current)
      if (violations.length) {
        seen.push(...violations)
        await record(violations, { surface, attempt, text: current })
      }
      if (violations.some(v => v.action === 'block')) return done('blocked', false, attempt)
      const revisable = violations.filter(v => v.action === 'revise')
      if (!revisable.length) return done(attempt ? 'revised' : (violations.length ? 'flagged' : 'clean'), true, attempt)
      if (attempt >= maxAttempts || typeof revise !== 'function') return done('unresolved', false, attempt)
      const next = await Promise.resolve().then(() => revise(current, revisable)).catch((err) => {
        console.log(`⚠️ Policy revise failed (${surface}): ${err.message}`)
        return null
      })
      if (typeof next !== 'string') return done('unresolved', false, attempt + 1)
      current = next
    }
  }

  const readEntries = async () => {
    const read = (file) => fsp.readFile(file, 'utf8').catch(err => { if (err.code === 'ENOENT') return ''; throw err })
    return [...(await read(rotatedLog)).split('\n'), ...(await read(logFile)).split('\n')].map(parseLine).filter(Boolean)
  }

  const count = (entries, key) => {
    const counts = {}
    for (const e of entries) counts[e[key]] = (counts[e[key]] || 0) + 1
    return counts
  }

  const stats = async () => {
    const entries = await readEntries()
    const at = now().getTime()
    return {
      windows: WINDOWS.map(([id, hours]) => {
        const inWindow = entries.filter(e => at - Date.parse(e.ts) <= hours * HOUR_MS)
        return { id, total: inWindow.length, byRule: count(inWindow, 'ruleId'), bySurface: count(inWindow, 'surface'), byAction: count(inWindow, 'action') }
      })
    }
  }

  const recent = async ({ limit = DEFAULT_RECENT } = {}) => (await readEntries()).reverse().slice(0, Math.min(limit, MAX_RECENT))

  return { listRules, saveRules, appliesTo, checkOutput, testText, enforce, stats, recent }
}

let instance = null
const getPolicyService = () => {
  if (!instance) instance = createPolicyService()
  return instance
}

module.exports = {
  createPolicyService,
  getPolicyService,
  validateRules,
  checkPatternSafety,
  revisePrompt,
  SURFACES,
  ACTIONS,
  REFUSAL,
  MAX_RECENT
}
