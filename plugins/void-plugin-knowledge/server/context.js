// What chat is offered: the passages of the owner's sources that best match the message, each under a line naming
// where it came from. Through the chatContext capability, so the server wraps it as untrusted plugin data within
// the shared budget and time limit, and the owner can switch it off on Plugins › Connections.
//
// Only the latest revision of sources that are not archived counts, and never a passage that showed
// prompt-injection signals. A passage must match well: by meaning at MIN_COSINE or better, or (when it has no
// embedding yet) by its words; a vector match below MIN_COSINE, or a passage reached only through graph links, is
// left out, so most messages get nothing.
//
// The offer is sized to the provider's cap with the server's estimate (characters / 4): up to MAX_PASSAGES whole
// passages, or shortened ones (cut at a word, ending in "…", heading line kept) when they would not fit, but never
// shorter than MIN_EXCERPT characters: rather fewer passages than stubs. The page's "what chat would see" shows the
// same text (preview), so what it lists as sent is what is sent. The server may still cut the block when other
// plugins share the budget.
const MIN_MESSAGE = 8
const MAX_QUERY = 2000
const SEARCH_LIMIT = 10
const MAX_PASSAGES = 3
const MIN_COSINE = 0.5
const MAX_TOKENS = 300
const CHARS_PER_TOKEN = 4 // the server's token estimate (server/lib/token-estimate.js)
const MIN_EXCERPT = 400
const SEPARATOR = '\n\n'

const dayOf = (iso) => (typeof iso === 'string' ? iso.slice(0, 10) : '')
const hostOf = (url) => (URL.canParse(url) ? new URL(url).hostname : '')
const tokensOf = (text) => Math.ceil(text.length / CHARS_PER_TOKEN)

/** The line above a passage: which source, which revision, retrieved when */
const attribution = (source, revision) => (source.kind === 'wikipedia'
  ? `From "${source.title}" (Wikipedia ${source.lang}, revision ${revision.revisionId}, retrieved ${dayOf(revision.retrievedAt)}):`
  : `From "${source.title}" (${hostOf(source.url)}, retrieved ${dayOf(revision.retrievedAt)}):`)

// `text` cut to at most `chars` characters at a word, ending in "…"
const shorten = (text, chars) => {
  if (text.length <= chars) return text
  const cut = text.slice(0, Math.max(0, chars - 1))
  const space = cut.search(/\s\S*$/)
  return `${(space > chars - 60 ? cut.slice(0, space) : cut).trimEnd()}…`
}

/**
 * The blocks to send for `picks` (best first) within `maxTokens`: [{ pick, text, shortened }]. Each of n blocks gets
 * an even share of what the smaller ones leave; with n passages too tight to keep MIN_EXCERPT of each, n - 1 are tried.
 */
function fitOffer (picks, maxTokens) {
  const maxChars = maxTokens * CHARS_PER_TOKEN
  for (let n = Math.min(picks.length, MAX_PASSAGES); n > 0; n--) {
    const blocks = picks.slice(0, n).map(pick => ({ pick, head: attribution(pick.source, pick.revision), body: pick.text }))
    let left = maxChars - SEPARATOR.length * (n - 1)
    const given = new Map()
    const bySize = [...blocks].sort((a, b) => (a.head.length + a.body.length) - (b.head.length + b.body.length))
    bySize.forEach((block, k) => {
      const share = Math.floor(left / (bySize.length - k))
      const give = Math.min(block.head.length + 1 + block.body.length, share)
      given.set(block, give)
      left -= give
    })
    const fitted = blocks.map((block) => {
      const room = given.get(block) - block.head.length - 1
      const body = shorten(block.body, room)
      return { pick: block.pick, text: `${block.head}\n${body}`, body, shortened: body !== block.body }
    })
    if (n === 1 || fitted.every(f => !f.shortened || f.body.length >= MIN_EXCERPT)) {
      return fitted.filter(f => f.body.length > 1)
    }
  }
  return []
}

function createKnowledgeContext ({ store, memoryScope }) {
  /**
   * Passages matching `query`, best first: { id, text, score, source, revision, eligible, reason }. `eligible`: chat
   * may be offered it; `reason` says why not.
   */
  const match = async (query, { limit = SEARCH_LIMIT } = {}) => {
    const offered = await store.offered()
    const found = await memoryScope.search(query.slice(0, MAX_QUERY), { limit })
    const sources = await store.list()
    return found.map((hit) => {
      const entry = offered.get(hit.id)
      const weak = hit.score.vector !== null ? hit.score.vector < MIN_COSINE : hit.score.text === null
      const owner = entry || findOwner(sources, hit.id)
      return {
        id: hit.id,
        text: hit.text,
        score: hit.score,
        source: owner?.source || null,
        revision: owner?.revision || null,
        eligible: Boolean(entry) && !weak,
        reason: entry ? (weak ? 'weak-match' : null) : owner ? owner.why : 'not-in-ledger'
      }
    })
  }

  /**
   * What chat gets for `message`: { text (null for nothing), tokens, maxTokens, results }. Each result says whether
   * it was `sent` and `shortened`, or why not (`reason`: also `over-budget` for a match that did not fit, and
   * `short-message` when the message is too short for any).
   */
  const preview = async (message, { maxTokens = MAX_TOKENS } = {}) => {
    const cap = Math.min(maxTokens, MAX_TOKENS)
    const nothing = (results = [], reason = null) => ({
      text: null,
      tokens: 0,
      maxTokens: cap,
      results: results.map(r => ({ ...r, sent: false, shortened: false, reason: r.reason || reason }))
    })
    if (typeof message !== 'string' || !message.trim()) return nothing()
    if (!(await store.offered()).size || !(await memoryScope.available())) return nothing()
    const results = await match(message)
    if (message.trim().length < MIN_MESSAGE) return nothing(results, 'short-message')
    const fitted = fitOffer(results.filter(r => r.eligible), cap)
    const sent = new Map(fitted.map(f => [f.pick.id, f]))
    const text = fitted.length ? fitted.map(f => f.text).join(SEPARATOR) : null
    return {
      text,
      tokens: text ? tokensOf(text) : 0,
      maxTokens: cap,
      results: results.map(r => ({
        ...r,
        sent: sent.has(r.id),
        shortened: Boolean(sent.get(r.id)?.shortened),
        reason: r.reason || (sent.has(r.id) ? null : 'over-budget')
      }))
    }
  }

  const provide = async ({ message, maxTokens }) => {
    if (typeof message !== 'string' || message.trim().length < MIN_MESSAGE) return null
    if (!(await store.offered()).size) return null
    if (!await memoryScope.available()) return null
    return (await preview(message, { maxTokens: maxTokens || MAX_TOKENS })).text
  }

  return { match, preview, provide }
}

// Why a passage in the plugin's scope is not offered: its source is archived, it belongs to an earlier revision,
// or it showed injection signals. { source, revision, why } or null when no revision lists it.
function findOwner (sources, memoryId) {
  for (const source of sources) {
    for (let r = source.revisions.length - 1; r >= 0; r--) {
      const revision = source.revisions[r]
      const chunk = revision.chunks.find(c => c.memoryId === memoryId)
      if (!chunk) continue
      const why = source.archived ? 'archived' : r < source.revisions.length - 1 ? 'earlier-revision' : 'injection-signals'
      return { source, revision, why }
    }
  }
  return null
}

const registerKnowledgeContext = ({ chatContext, context }) => chatContext?.register({
  id: 'passages',
  description: 'Passages from the Wikipedia articles and pages you added under Knowledge that match the message, with their source and revision',
  maxTokens: MAX_TOKENS,
  provide: context.provide
})

module.exports = { createKnowledgeContext, registerKnowledgeContext, attribution, fitOffer, MIN_COSINE, MAX_PASSAGES, MAX_TOKENS, MIN_EXCERPT }
