// Fetched text to passages ("chunks") worth one memory each, cleaned as untrusted input.
//
// - Cleaning: Unicode NFC; hidden characters (zero-width, bidi controls, tag characters, soft hyphens, the same set
//   the core sanitizer reports as invisible-chars) and control characters removed and counted; known secrets
//   scrubbed (ctx.lib.scrubSecrets); prompt-template braces broken apart. Each passage is then checked for prompt-
//   injection signals (ctx.lib.detectInjection) and keeps the signal codes, never the excerpts.
// - Passages: paragraphs grouped under their heading path ("Title › Section › Subsection") up to TARGET characters,
//   a long paragraph split at sentence ends (or hard at MAX), passages shorter than MIN dropped, at most MAX_CHUNKS.
//   Each passage's text starts with its heading path, so it reads on its own in search and in chat.
// - Wikipedia's closing sections (References, Notes, External links, See also, Further reading...) are left out.
const crypto = require('crypto')

const TARGET = 1000
const MAX = 1500
const MIN = 60
const MAX_CHUNKS = 200
const PATH_SEPARATOR = ' › '

const HIDDEN = /[\u00AD\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]|[\u{E0000}-\u{E007F}]/gu
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g // eslint-disable-line no-control-regex
const WIKI_TRAILING_SECTIONS = /^(?:references|notes|footnotes|citations|sources|bibliography|external links|see also|further reading|notes and references|references and notes)$/i

/** Untrusted text made safe to store: { text, removed } (removed: hidden and control characters taken out) */
const cleanText = (text, { scrubSecrets }) => {
  let removed = 0
  const stripped = String(text).normalize('NFC')
    .replace(HIDDEN, () => { removed++; return '' })
    .replace(CONTROL, () => { removed++; return '' })
  const safe = scrubSecrets(stripped).replace(/\{(?=\{)/g, '{ ').replace(/\}(?=\})/g, '} ')
  return { text: safe, removed }
}

/** A fetched title (<title>, a heading, Wikipedia's title) cleaned like the text, on one line: { title, removed } */
const cleanTitle = (title, lib, fallback = 'Untitled') => {
  const { text, removed } = cleanText(title, lib)
  return { title: text.replace(/\s+/g, ' ').trim().slice(0, 200) || fallback, removed }
}

const hashOf = (text) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 32)

// A paragraph longer than MAX: split at sentence ends, a sentence longer than MAX hard at MAX
const splitLong = (text) => {
  if (text.length <= MAX) return [text]
  const sentences = text.match(/[^.!?。！？\n]+(?:[.!?。！？]+["')\]]*\s*|\n+|$)/g) || [text]
  const parts = []
  let current = ''
  for (const sentence of sentences) {
    for (let start = 0; start < sentence.length; start += MAX) {
      const piece = sentence.slice(start, start + MAX)
      if (current && current.length + piece.length > TARGET) {
        parts.push(current.trim())
        current = ''
      }
      current += piece
    }
  }
  if (current.trim()) parts.push(current.trim())
  return parts
}

/**
 * Blocks to passages.
 * @param {{ title: string, blocks: Array<{ type: string, level?: number, text: string }> }} doc
 * @param {{ wikipedia?: boolean, lib: { scrubSecrets: Function, detectInjection: Function } }} options
 * @returns {{ title: string, chunks: Array<{ text: string, hash: string, signals: string[] }>, truncated: boolean, removed: number, chars: number }}
 *   title: the document's title, cleaned (the passages' heading paths start with it)
 */
function chunkDocument ({ title: rawTitle, blocks }, { wikipedia = false, lib }) {
  const path = []
  let skipping = false
  const { title, removed: titleRemoved } = cleanTitle(rawTitle, lib)
  let removed = titleRemoved
  const sections = [] // { path, paragraphs: [] }
  let section = null

  for (const block of blocks) {
    const cleaned = cleanText(block.text, lib)
    removed += cleaned.removed
    const text = cleaned.text.trim()
    if (!text) continue
    if (block.type === 'heading') {
      const level = Math.max(1, Math.min(6, block.level || 2))
      if (level === 1) continue // the page title, already the path's root
      if (wikipedia && level === 2) skipping = WIKI_TRAILING_SECTIONS.test(text)
      path.length = Math.max(0, level - 2)
      path[level - 2] = text.slice(0, 120)
      section = null
      continue
    }
    if (skipping) continue
    if (!section) {
      section = { path: [title, ...path.filter(Boolean)].filter(Boolean).join(PATH_SEPARATOR), paragraphs: [] }
      sections.push(section)
    }
    section.paragraphs.push(...splitLong(text))
  }

  const chunks = []
  let chars = 0
  for (const { path: heading, paragraphs } of sections) {
    let current = ''
    const push = () => {
      const body = current.trim()
      current = ''
      if (body.length < MIN) return
      const text = heading ? `${heading}\n${body}` : body
      chars += body.length
      chunks.push({ text, hash: hashOf(text), signals: lib.detectInjection(text).signals.map(s => s.code) })
    }
    for (const paragraph of paragraphs) {
      if (current && current.length + paragraph.length + 2 > TARGET) push()
      current += (current ? '\n\n' : '') + paragraph
    }
    push()
  }
  return { title, chunks: chunks.slice(0, MAX_CHUNKS), truncated: chunks.length > MAX_CHUNKS, removed, chars }
}

// Words of a passage, for matching a changed passage to the one it replaces
const wordsOf = (text) => new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) || [])
const jaccard = (a, b) => {
  if (!a.size || !b.size) return 0
  let shared = 0
  for (const w of a) if (b.has(w)) shared++
  return shared / (a.size + b.size - shared)
}

/**
 * How a new revision's passages relate to the previous one's.
 * - kept: the same text (by hash): the existing memory stays current, nothing is written
 * - replaced: a new passage most like a passage that is gone (word overlap at least `threshold`): the new memory
 *   supersedes the old one
 * - added: new passages that replace nothing; retired: old passages with no successor (the source no longer says them)
 * @param {Array<{ hash: string, text?: string, memoryId?: string }>} previous - the previous revision's passages (with text)
 * @param {Array<{ hash: string, text: string }>} next
 * @returns {{ kept: Array<[number, number]>, replaced: Array<[number, number]>, added: number[], retired: number[] }} index pairs [next, previous]
 */
function diffChunks (previous, next, { threshold = 0.5 } = {}) {
  const unusedOld = new Map()
  previous.forEach((chunk, i) => {
    if (!unusedOld.has(chunk.hash)) unusedOld.set(chunk.hash, [])
    unusedOld.get(chunk.hash).push(i)
  })
  const kept = []
  const fresh = []
  next.forEach((chunk, i) => {
    const same = unusedOld.get(chunk.hash)
    if (same?.length) kept.push([i, same.shift()])
    else fresh.push(i)
  })
  const keptOld = new Set(kept.map(([, j]) => j))
  const gone = previous.map((_, j) => j).filter(j => !keptOld.has(j))

  // Best pairs first, each passage in at most one pair
  const pairs = []
  const freshWords = new Map(fresh.map(i => [i, wordsOf(next[i].text)]))
  for (const j of gone) {
    if (typeof previous[j].text !== 'string') continue
    const oldWords = wordsOf(previous[j].text)
    for (const i of fresh) {
      const score = jaccard(freshWords.get(i), oldWords)
      if (score >= threshold) pairs.push({ i, j, score })
    }
  }
  pairs.sort((a, b) => (b.score - a.score) || (a.i - b.i) || (a.j - b.j))
  const usedNew = new Set()
  const usedOld = new Set()
  const replaced = []
  for (const { i, j } of pairs) {
    if (usedNew.has(i) || usedOld.has(j)) continue
    usedNew.add(i)
    usedOld.add(j)
    replaced.push([i, j])
  }
  replaced.sort((a, b) => a[0] - b[0])
  return {
    kept,
    replaced,
    added: fresh.filter(i => !usedNew.has(i)),
    retired: gone.filter(j => !usedOld.has(j))
  }
}

module.exports = { chunkDocument, diffChunks, cleanText, cleanTitle, hashOf, TARGET, MAX, MIN, MAX_CHUNKS }
