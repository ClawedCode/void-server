// What chat is offered: the passages of the owner's sources that best match the message, each under a line naming
// where it came from. Through the chatContext capability, so the server wraps it as untrusted plugin data within
// the shared budget and time limit, and the owner can switch it off on Plugins › Connections.
//
// Only the latest revision of sources that are not archived counts, and never a passage that showed
// prompt-injection signals. A passage must match well: by meaning at MIN_COSINE or better, or (when it has no
// embedding yet) by its words; a vector match below MIN_COSINE, or a passage reached only through graph links, is
// left out, so most messages get nothing. The same selection answers the page's "what chat would see" search.
const MIN_MESSAGE = 8
const MAX_QUERY = 2000
const SEARCH_LIMIT = 10
const MAX_PASSAGES = 3
const MIN_COSINE = 0.5
const MAX_TOKENS = 300

const dayOf = (iso) => (typeof iso === 'string' ? iso.slice(0, 10) : '')
const hostOf = (url) => (URL.canParse(url) ? new URL(url).hostname : '')

/** The line above a passage: which source, which revision, retrieved when */
const attribution = (source, revision) => (source.kind === 'wikipedia'
  ? `From "${source.title}" (Wikipedia ${source.lang}, revision ${revision.revisionId}, retrieved ${dayOf(revision.retrievedAt)}):`
  : `From "${source.title}" (${hostOf(source.url)}, retrieved ${dayOf(revision.retrievedAt)}):`)

function createKnowledgeContext ({ store, memoryScope }) {
  /**
   * Passages matching `query`, best first: { id, text, score, source, revision, offered, reason }. `offered` says
   * whether chat would get it; `reason` says why not.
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
        offered: Boolean(entry) && !weak,
        reason: entry ? (weak ? 'weak-match' : null) : owner ? owner.why : 'not-in-ledger'
      }
    })
  }

  const provide = async ({ message }) => {
    if (typeof message !== 'string' || message.trim().length < MIN_MESSAGE) return null
    if (!(await store.offered()).size) return null
    if (!await memoryScope.available()) return null
    const picks = (await match(message)).filter(m => m.offered).slice(0, MAX_PASSAGES)
    if (!picks.length) return null
    return picks.map(p => `${attribution(p.source, p.revision)}\n${p.text}`).join('\n\n')
  }

  return { match, provide }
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

module.exports = { createKnowledgeContext, registerKnowledgeContext, attribution, MIN_COSINE, MAX_PASSAGES }
