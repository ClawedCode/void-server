/**
 * Memory citations in chat replies. Pure: no services.
 *
 * The memories sent with a chat turn get short labels, M1, M2, ... (own memories first, then memories from
 * someone else, the order the prompt shows them in). With citations on, the prompt asks the model to put a
 * label in square brackets after a sentence that draws on that memory: "[M2]", or "[M1, M3]" for several.
 *
 * The assistant message then stores `citations`: one entry per memory that was in the prompt, cited or not:
 *
 *   { ref: 'M1', memoryId, cited, spans: [[start, end], ...], preview, category, source, scope, untrusted,
 *     relevanceScore, matchSource }
 *
 * `spans` are [start, end) character offsets into the message's stored `content` of each bracket that names
 * the label (the whole bracket, so "[M1, M3]" gives the same span to M1 and M3). A label the turn did not hand
 * out is ignored; the reply text is never changed. `preview` is a snapshot of the memory's text when the reply
 * was written, so the chat keeps showing what the reply drew on after the memory is edited or superseded.
 */

const { isUntrustedSource } = require('./memory-record-state')

const PREVIEW_CHARS = 280
// One bracket naming one or more labels: [M1], [M1, M3], [M2,M4]
const CITATION_BRACKET = /\[\s*(M\d{1,3}(?:\s*[,;]\s*M\d{1,3})*)\s*\]/g

const CITE_INSTRUCTION = 'Each memory above has a label such as [M1]. When your reply draws on a memory, put its label in square brackets right after the sentence that uses it, for example [M1] or [M1, M3]. Cite only memories you used.'

const textOf = (content) => (typeof content === 'string' ? content : content?.text || '')

/** The memories in prompt order (own first, then untrusted), each with its label `ref`. */
function assignRefs(memories) {
  const ordered = [
    ...memories.filter(m => !isUntrustedSource(m.source)),
    ...memories.filter(m => isUntrustedSource(m.source))
  ]
  return ordered.map((m, i) => ({ ...m, ref: `M${i + 1}` }))
}

/** Every bracket in `text` naming labels: Map ref -> [[start, end], ...] */
function findCitations(text) {
  const found = new Map()
  if (typeof text !== 'string') return found
  for (const match of text.matchAll(CITATION_BRACKET)) {
    const span = [match.index, match.index + match[0].length]
    for (const ref of match[1].split(/\s*[,;]\s*/)) {
      if (!found.has(ref)) found.set(ref, [])
      found.get(ref).push(span)
    }
  }
  return found
}

/**
 * The citations of one reply: every labelled memory, with whether and where the reply cites it.
 * @param {Array} memories - memories with `ref` (assignRefs)
 * @param {string} reply - the stored message content
 */
function buildCitations(memories, reply) {
  const found = findCitations(reply)
  return memories.filter(m => m.ref).map(m => {
    const spans = found.get(m.ref) || []
    const text = textOf(m.content)
    return {
      ref: m.ref,
      memoryId: m.id,
      cited: spans.length > 0,
      spans,
      preview: text.length > PREVIEW_CHARS ? `${text.slice(0, PREVIEW_CHARS)}…` : text,
      category: m.category || null,
      source: m.source || null,
      scope: m.scope || 'shared',
      untrusted: isUntrustedSource(m.source),
      relevanceScore: typeof m.relevanceScore === 'number' ? m.relevanceScore : null,
      matchSource: m.matchSource || null
    }
  })
}

module.exports = { CITE_INSTRUCTION, PREVIEW_CHARS, assignRefs, findCitations, buildCitations }
