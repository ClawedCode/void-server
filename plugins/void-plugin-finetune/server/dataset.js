// Dataset building, as pure functions over the owner's chats and memories:
//
//   parseSpec(body)                       validated build options (sources, format, filters, split, exclusions)
//   buildDataset({ chats, memories, spec, safety, rewrite })
//                                         -> { items, train, val, stats }
//
// Every item is a list of turns ({ role: user|assistant, content }) with a stable id ("chat:<id>",
// "chat:<id>#<n>" for one exchange, "memory:<id>"). Items pass, in order: the secret check (dropped, never
// redacted and kept), the length filters, the owner's exclusions and the dedupe on a normalised hash. Kept items
// are split into train and validation by a seeded shuffle of their ids, then written in the chosen format.
const crypto = require('crypto')
const { bad } = require('./errors')

const FORMATS = ['chat', 'alpaca', 'sharegpt']
// Axolotl dataset `type:` per format (see README.md); sharegpt uses chat_template with field mappings
const AXOLOTL_TYPES = { chat: 'chat_template', alpaca: 'alpaca', sharegpt: 'chat_template' }
const UNITS = ['conversation', 'exchange']

const SAFE_ID = /^[A-Za-z0-9_-]{1,80}$/
const SCOPE = /^(?:shared|(?:space|person):[A-Za-z0-9][A-Za-z0-9_.@-]{0,63})$/
const CATEGORY = /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/
const DATE = /^\d{4}-\d{2}-\d{2}$/
const MAX_LIST = 5000
const MAX_EXCLUDE = 20000
const MAX_SYSTEM_PROMPT = 4000
const MAX_CHARS = 200000
const TOKENS_PER_TURN = 4

// ---- spec ----

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const section = (value, name) => {
  if (value === undefined) return {}
  if (!isObject(value)) throw bad(`${name} must be an object`)
  return value
}
const bool = (value, fallback, name) => {
  if (value === undefined) return fallback
  if (typeof value !== 'boolean') throw bad(`${name} must be true or false`)
  return value
}
const int = (value, fallback, name, min, max) => {
  if (value === undefined) return fallback
  if (!Number.isInteger(value) || value < min || value > max) throw bad(`${name} must be a whole number from ${min} to ${max}`)
  return value
}
const list = (value, name, pattern, max = MAX_LIST) => {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > max || !value.every(v => typeof v === 'string' && pattern.test(v))) {
    throw bad(`${name} must be a list of at most ${max} valid names`)
  }
  return [...new Set(value)]
}
const date = (value, name) => {
  if (value === undefined || value === null || value === '') return null
  if (typeof value !== 'string' || !DATE.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`))) throw bad(`${name} must be a date (YYYY-MM-DD)`)
  return value
}

function parseSpec (body = {}) {
  if (!isObject(body)) throw bad('the dataset options must be an object')
  const format = body.format ?? 'chat'
  if (!FORMATS.includes(format)) throw bad(`format must be one of ${FORMATS.join(', ')}`)
  const systemPrompt = body.systemPrompt ?? ''
  if (typeof systemPrompt !== 'string' || systemPrompt.length > MAX_SYSTEM_PROMPT) throw bad(`systemPrompt must be text of at most ${MAX_SYSTEM_PROMPT} characters`)

  const chats = section(body.chats, 'chats')
  const unit = chats.unit ?? 'conversation'
  if (!UNITS.includes(unit)) throw bad(`chats.unit must be one of ${UNITS.join(', ')}`)
  const from = date(chats.from, 'chats.from')
  const to = date(chats.to, 'chats.to')
  if (from && to && from > to) throw bad('chats.from must not be after chats.to')

  const memories = section(body.memories, 'memories')
  const filters = section(body.filters, 'filters')
  const minChars = int(filters.minChars, 20, 'filters.minChars', 1, MAX_CHARS)
  const maxChars = int(filters.maxChars, 32000, 'filters.maxChars', 1, MAX_CHARS)
  if (maxChars < minChars) throw bad('filters.maxChars must not be below filters.minChars')

  const split = section(body.split, 'split')
  const validation = split.validation ?? 0.1
  if (typeof validation !== 'number' || !(validation >= 0 && validation <= 0.5)) throw bad('split.validation must be a fraction from 0 to 0.5')

  if (body.exclude !== undefined && (!Array.isArray(body.exclude) || body.exclude.length > MAX_EXCLUDE ||
    !body.exclude.every(v => typeof v === 'string' && v.length <= 300))) {
    throw bad(`exclude must be a list of at most ${MAX_EXCLUDE} item ids`)
  }

  return {
    format,
    systemPrompt: systemPrompt.trim(),
    chats: {
      enabled: bool(chats.enabled, true, 'chats.enabled'),
      ids: list(chats.ids, 'chats.ids', SAFE_ID),
      spaces: list(chats.spaces, 'chats.spaces', /^[A-Za-z0-9][A-Za-z0-9_.@-]{0,63}$/),
      from,
      to,
      unit
    },
    memories: {
      enabled: bool(memories.enabled, true, 'memories.enabled'),
      categories: list(memories.categories, 'memories.categories', CATEGORY),
      scopes: list(memories.scopes, 'memories.scopes (each a scope such as shared or space:<id>)', SCOPE),
      includeUntrusted: bool(memories.includeUntrusted, false, 'memories.includeUntrusted')
    },
    filters: { minChars, maxChars, dedupe: bool(filters.dedupe, true, 'filters.dedupe') },
    split: { validation, seed: int(split.seed, 42, 'split.seed', 0, 2 ** 31 - 1) },
    exclude: [...new Set(body.exclude || [])]
  }
}

// ---- items from sources ----

const inRange = (timestamp, { from, to }) => {
  if (!from && !to) return true
  const day = typeof timestamp === 'string' ? timestamp.slice(0, 10) : ''
  if (!DATE.test(day)) return false
  return (!from || day >= from) && (!to || day <= to)
}

// Alternating user/assistant turns: same-role runs merged, leading assistant and trailing user turns dropped.
const normalizeTurns = (messages) => {
  const turns = []
  for (const m of messages) {
    const content = m.content.trim()
    if (!content) continue
    const last = turns.at(-1)
    if (last && last.role === m.role) last.content = `${last.content}\n\n${content}`
    else if (turns.length || m.role === 'user') turns.push({ role: m.role, content })
  }
  if (turns.at(-1)?.role === 'user') turns.pop()
  return turns
}

const chatItems = (chat, spec) => {
  const turns = normalizeTurns((chat.messages || []).filter(m => inRange(m.timestamp, spec.chats)))
  if (!turns.length) return []
  const base = { source: 'chat', label: chat.title || chat.id, untrusted: false }
  if (spec.chats.unit === 'conversation') return [{ ...base, id: `chat:${chat.id}`, turns }]
  const items = []
  for (let i = 0; i + 1 < turns.length; i += 2) {
    items.push({ ...base, id: `chat:${chat.id}#${i / 2 + 1}`, turns: [turns[i], turns[i + 1]] })
  }
  return items
}

const joinWords = (words) => (words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`)

// The deterministic memory template: a question from the tags (or the category) and the memory as the answer.
const memoryTurns = (memory) => {
  const tags = (memory.tags || []).map(t => String(t).trim()).filter(Boolean).slice(0, 3)
  const question = tags.length
    ? `What do you remember about ${joinWords(tags)}?`
    : `Share a memory from the ${memory.category || 'general'} category.`
  return [{ role: 'user', content: question }, { role: 'assistant', content: String(memory.text || '').trim() }]
}

const memoryFilter = (spec) => (m) =>
  (!spec.memories.categories.length || spec.memories.categories.includes(m.category)) &&
  (!spec.memories.scopes.length || spec.memories.scopes.includes(m.scope))

// ---- formats ----

const transcript = (turns) => turns.map(t => `${t.role === 'user' ? 'User' : 'Assistant'}: ${t.content}`).join('\n\n')

function formatRecord (turns, format, systemPrompt = '') {
  if (format === 'alpaca') {
    const last = turns.length - 1
    return { instruction: turns[last - 1].content, input: transcript(turns.slice(0, last - 1)), output: turns[last].content }
  }
  if (format === 'sharegpt') {
    const conversations = turns.map(t => ({ from: t.role === 'user' ? 'human' : 'gpt', value: t.content }))
    return { conversations: systemPrompt ? [{ from: 'system', value: systemPrompt }, ...conversations] : conversations }
  }
  const messages = turns.map(t => ({ role: t.role, content: t.content }))
  return { messages: systemPrompt ? [{ role: 'system', content: systemPrompt }, ...messages] : messages }
}

// ---- curation helpers ----

const normalize = (text) => text.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim()
const normalizedHash = (turns) => crypto.createHash('sha256')
  .update(turns.map(t => `${t.role}:${normalize(t.content)}`).join('\n')).digest('hex')

const charsOf = (turns) => turns.reduce((n, t) => n + t.content.length, 0)
const estimateTokens = (turns) => turns.reduce((n, t) => n + Math.ceil(t.content.length / 4) + TOKENS_PER_TURN, 0)

// mulberry32: a small seeded PRNG, so the same seed always gives the same split
const prng = (seed) => {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6D2B79F5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

// The validation ids: a seeded shuffle of the sorted ids, first round(n * ratio) (at least one when ratio > 0
// and there are two or more items). Independent of input order.
function splitIds (ids, { validation, seed }) {
  const sorted = [...new Set(ids)].sort()
  if (!validation || sorted.length < 2) return new Set()
  const random = prng(seed)
  for (let i = sorted.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1))
    ;[sorted[i], sorted[j]] = [sorted[j], sorted[i]]
  }
  const count = Math.min(sorted.length - 1, Math.max(1, Math.round(sorted.length * validation)))
  return new Set(sorted.slice(0, count))
}

// ---- build ----

async function collect ({ chats, memories, spec, rewrite }) {
  const items = []
  if (spec.chats.enabled) {
    const picked = chats.filter(c => (!spec.chats.ids.length || spec.chats.ids.includes(c.id)) &&
      (!spec.chats.spaces.length || spec.chats.spaces.includes(c.space)))
    for (const chat of picked) items.push(...chatItems(chat, spec))
  }
  let untrustedSkipped = 0
  const rewriteStats = { rewritten: 0, fallback: 0 }
  if (spec.memories.enabled) {
    for (const memory of memories.filter(memoryFilter(spec))) {
      if (memory.untrusted && !spec.memories.includeUntrusted) { untrustedSkipped += 1; continue }
      let turns = memoryTurns(memory)
      if (!turns[1].content) continue
      if (rewrite) {
        const rewritten = await rewrite(memory)
        if (rewritten) { turns = rewritten; rewriteStats.rewritten += 1 } else rewriteStats.fallback += 1
      }
      items.push({ id: `memory:${memory.id}`, source: 'memory', label: memory.category || 'memory', untrusted: memory.untrusted === true, turns })
    }
  }
  return { items, untrustedSkipped, rewriteStats }
}

const count = (counts, key) => { counts[key] = (counts[key] || 0) + 1 }

async function buildDataset ({ chats = [], memories = [], spec, safety, rewrite = null }) {
  const { items, untrustedSkipped, rewriteStats } = await collect({ chats, memories, spec, rewrite })
  const excluded = new Set(spec.exclude)
  const seen = new Set()
  const dropped = {}
  const secretKinds = {}

  const curated = items.map((item) => {
    const kinds = [...new Set(item.turns.flatMap(t => safety.check(t.content)))]
    const chars = charsOf(item.turns)
    const summary = { id: item.id, source: item.source, label: item.label, untrusted: item.untrusted, chars, tokens: estimateTokens(item.turns) }
    if (kinds.length) {
      count(dropped, 'secret')
      kinds.forEach(kind => count(secretKinds, kind))
      return { ...summary, status: 'dropped', reason: 'secret', kinds }
    }
    const result = { ...summary, turns: item.turns.map(t => ({ role: t.role, content: safety.scrub(t.content) })) }
    const drop = (reason) => { count(dropped, reason); return { ...result, status: 'dropped', reason } }
    if (chars < spec.filters.minChars) return drop('too_short')
    if (chars > spec.filters.maxChars) return drop('too_long')
    if (excluded.has(item.id)) return { ...result, status: 'excluded', reason: 'excluded' }
    if (spec.filters.dedupe) {
      const hash = normalizedHash(item.turns)
      if (seen.has(hash)) return drop('duplicate')
      seen.add(hash)
    }
    return { ...result, status: 'kept' }
  })

  const kept = curated.filter(i => i.status === 'kept')
  const valIds = splitIds(kept.map(i => i.id), spec.split)
  const train = []
  const val = []
  for (const item of curated) {
    if (item.status !== 'kept') { item.split = null; continue }
    item.split = valIds.has(item.id) ? 'val' : 'train'
    ;(item.split === 'val' ? val : train).push(formatRecord(item.turns, spec.format, spec.systemPrompt))
  }

  return {
    items: curated,
    train,
    val,
    stats: {
      total: curated.length,
      kept: kept.length,
      excluded: curated.filter(i => i.status === 'excluded').length,
      train: train.length,
      val: val.length,
      tokens: kept.reduce((n, i) => n + i.tokens, 0),
      dropped,
      secretKinds,
      untrustedSkipped,
      ...(rewrite && { rewrite: rewriteStats })
    }
  }
}

module.exports = {
  AXOLOTL_TYPES,
  parseSpec,
  buildDataset,
  formatRecord,
  splitIds,
  normalizedHash,
  estimateTokens
}
