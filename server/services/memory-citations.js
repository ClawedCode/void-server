/**
 * Memory citations in chat replies.
 *
 * The memories sent with a chat turn get refs M1, M2, ... (own memories first, then memories from someone else,
 * the order the prompt shows them in). In the prompt each ref carries a tag drawn at random for the turn, as in
 * [M1-k3f9], and with citations on the prompt asks the model to put that label in square brackets after a sentence
 * that draws on the memory: "[M2-k3f9]", or "[M1-k3f9, M3-k3f9]" for several. Only labels with this turn's tag
 * count, so text inside a memory (a peer's, say) cannot forge a citation: it cannot know the tag, and label-like
 * brackets in memory text are turned into parentheses before the prompt is built (neutralizeLabels).
 *
 * The assistant message then stores `citations`: one entry per memory that was in the prompt, cited or not:
 *
 *   { ref: 'M1', label: 'M1-k3f9', memoryId, cited, spans: [[start, end], ...], preview, category, source, scope,
 *     untrusted, relevanceScore, matchSource }
 *
 * `spans` are [start, end) character offsets into the message's stored `content` of each bracket that names
 * the label (the whole bracket, so "[M1-k3f9, M3-k3f9]" gives the same span to M1 and M3). Any other label is
 * ignored; the reply text is never changed. `preview` is a snapshot of the memory's text when the reply was
 * written, so the chat keeps showing what the reply drew on after the memory is edited or superseded.
 *
 * Plugin context blocks (plugin-context.js) are labelled the same way with P refs and the same turn tag
 * ([P1-k3f9]); findCitations finds both kinds, and label-like brackets of either kind are neutralized in memory
 * and plugin text alike.
 */

const crypto = require('crypto')
const { isUntrustedSource } = require('./memory-record-state')

const PREVIEW_CHARS = 280
const TAG_LENGTH = 4
const TAG_ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789'
// One bracket naming one or more tagged labels: [M1-k3f9], [M1-k3f9, P1-k3f9] (M memories, P plugin blocks)
const LABEL = String.raw`[MP]\d{1,3}-[a-z0-9]{${TAG_LENGTH}}`
const CITATION_BRACKET = new RegExp(String.raw`\[\s*(${LABEL}(?:\s*[,;]\s*${LABEL})*)\s*\]`, 'g')
// A bracket in memory or plugin text that opens like a label ([M1], [M1-abcd, [P2 ...). The untrusted-data
// marker brackets (⟦ 〚, which wrapUntrusted shows to the model as [) and the full-width [ count as brackets, and
// whitespace or invisible characters (zero-width, word joiner, soft hyphen, BOM) may sit between the bracket,
// the letter and the digit, so none of them lets text pass for a label.
const GAP = String.raw`[\s\u00AD\u180E\u200B-\u200F\u2060-\u2064\uFEFF]*`
const LABEL_LIKE = new RegExp(String.raw`[\[⟦〚［](?=${GAP}[MP]${GAP}\d)`, 'g')

const textOf = (content) => (typeof content === 'string' ? content : content?.text || '')

/** A random tag for one turn's labels */
function newCitationTag() {
  const bytes = crypto.randomBytes(TAG_LENGTH)
  return [...bytes].map(b => TAG_ALPHABET[b % TAG_ALPHABET.length]).join('')
}

/** The line asking the model to cite, with this turn's labels as the example */
const citeInstruction = (tag) =>
  `Each memory above has a label such as [M1-${tag}]. When your reply draws on a memory, put its label in square brackets right after the sentence that uses it, for example [M1-${tag}] or [M1-${tag}, M3-${tag}]. Cite only memories you used.`

/** Memory or plugin text with label-like brackets turned into parentheses, so it cannot pass for a label */
const neutralizeLabels = (text) => (typeof text === 'string' ? text.replace(LABEL_LIKE, '(') : text)

/** The memories in prompt order (own first, then untrusted), each with its `ref` and its tagged `label`. */
function assignRefs(memories, tag = newCitationTag()) {
  const ordered = [
    ...memories.filter(m => !isUntrustedSource(m.source)),
    ...memories.filter(m => isUntrustedSource(m.source))
  ]
  return ordered.map((m, i) => ({ ...m, ref: `M${i + 1}`, label: `M${i + 1}-${tag}` }))
}

/** Every bracket in `text` naming labels: Map label -> [[start, end], ...] */
function findCitations(text) {
  const found = new Map()
  if (typeof text !== 'string') return found
  for (const match of text.matchAll(CITATION_BRACKET)) {
    const span = [match.index, match.index + match[0].length]
    for (const label of match[1].split(/\s*[,;]\s*/)) {
      if (!found.has(label)) found.set(label, [])
      found.get(label).push(span)
    }
  }
  return found
}

/**
 * The citations of one reply: every labelled memory, with whether and where the reply cites it.
 * @param {Array} memories - memories with `ref` and `label` (assignRefs)
 * @param {string} reply - the stored message content
 */
function buildCitations(memories, reply) {
  const found = findCitations(reply)
  return memories.filter(m => m.ref && m.label).map(m => {
    const spans = found.get(m.label) || []
    const text = textOf(m.content)
    return {
      ref: m.ref,
      label: m.label,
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

module.exports = { PREVIEW_CHARS, newCitationTag, citeInstruction, neutralizeLabels, assignRefs, findCitations, buildCitations }
