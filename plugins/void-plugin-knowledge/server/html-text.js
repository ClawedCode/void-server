// HTML to readable text blocks: headings and paragraphs, in document order. Written for fetched pages, which are
// untrusted: one pass from left to right with indexOf and sticky regexes (every search starts where the last one
// stopped or is cached), so no input makes it slower than linear, and nothing is ever rendered or run.
//
// Left out: scripts, styles and other raw-text elements, comments, navigation, headers, footers, asides, forms,
// figures, hidden elements, and elements whose class or role marks them as page furniture (Wikipedia's reference
// markers and lists, navboxes, infoboxes, hatnotes, edit links, tables of contents). When the page has a <main>
// (or else an <article>), only its content is read. Text in <pre> keeps its line breaks.
//
//   htmlToBlocks(html) -> { title, blocks: [{ type: 'heading', level, text } | { type: 'text', text }] }

// Elements whose content is never text: skipped to their closing tag without reading what is inside
const RAW_TEXT = new Set(['script', 'style', 'noscript', 'template', 'textarea', 'svg', 'math', 'iframe', 'object', 'canvas', 'select'])
// Elements skipped with their content: page furniture
const SKIPPED = new Set(['nav', 'header', 'footer', 'aside', 'form', 'button', 'figure', 'dialog', 'menu'])
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr'])
const BLOCK = new Set(['p', 'div', 'section', 'article', 'main', 'blockquote', 'pre', 'ul', 'ol', 'dl', 'dt', 'dd', 'table', 'tbody', 'thead', 'tfoot', 'caption', 'figcaption', 'address', 'details', 'summary', 'body', 'html', 'hr', 'br'])
const HEADING = /^h([1-6])$/
const FURNITURE_CLASS = /(?:^|\s)(?:mw-ref|reference|references|reflist|mw-references-wrap|mw-editsection|navbox|vertical-navbox|infobox|sidebar|hatnote|metadata|ambox|noprint|toc|mw-empty-elt|sr-only|visually-hidden|skip-link|breadcrumbs?|hidden)(?:\s|$)/i
// Heading permalinks ("Install#", "Usage ¶") of common documentation generators
const PERMALINK_CLASS = /(?:^|\s)(?:mark|anchor|headerlink|header-anchor|hash-link|anchorjs-link|heading-anchor|permalink|direct-link)(?:\s|$)/i
const FURNITURE_ROLE = /(?:^|\s)(?:navigation|banner|contentinfo|note|search|complementary)(?:\s|$)/i
const CLASS_ATTR = /(?:^|\s)class\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i
const ROLE_ATTR = /(?:^|\s)role\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i
const HIDDEN_ATTR = /(?:^|\s)(?:hidden(?=[\s=/]|$)|aria-hidden\s*=\s*["']?true)/i
const TAG_NAME = /\/?([a-zA-Z][a-zA-Z0-9-]{0,30})/y

const NAMED_ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…', lsquo: '‘', rsquo: '’',
  ldquo: '“', rdquo: '”', laquo: '«', raquo: '»', copy: '©', reg: '®', trade: '™', deg: '°', times: '×', minus: '−',
  middot: '·', bull: '•', para: '¶', sect: '§', thinsp: ' ', ensp: ' ', emsp: ' ', shy: ''
}

const decodeEntities = (text) => text.replace(/&(#\d{1,7}|#[xX][0-9a-fA-F]{1,6}|[a-zA-Z]{2,8});/g, (whole, ref) => {
  if (ref[0] === '#') {
    const code = ref[1] === 'x' || ref[1] === 'X' ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10)
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : ''
  }
  return NAMED_ENTITIES[ref.toLowerCase()] ?? whole
})

const collapse = (text) => text.replace(/[ \t\r\n\f\v ]+/g, ' ').trim()
const collapsePre = (text) => text.replace(/\r\n?/g, '\n').split('\n').map(line => line.replace(/[ \t\f\v ]+$/, '')).join('\n')
  .replace(/^\n+|\n+$/g, '').replace(/\n{3,}/g, '\n\n')

const attrValue = (pattern, attrs) => {
  const match = pattern.exec(attrs)
  return match ? (match[1] ?? match[2] ?? match[3] ?? '') : ''
}

const isFurniture = (name, attrs) => SKIPPED.has(name) ||
  FURNITURE_CLASS.test(attrValue(CLASS_ATTR, attrs)) ||
  (name === 'a' && PERMALINK_CLASS.test(attrValue(CLASS_ATTR, attrs))) ||
  FURNITURE_ROLE.test(attrValue(ROLE_ATTR, attrs)) ||
  HIDDEN_ATTR.test(attrs)

/**
 * @param {string} html
 * @returns {{ title: string, blocks: Array<{ type: 'heading', level: number, text: string } | { type: 'text', text: string }> }}
 */
function htmlToBlocks (html) {
  const source = String(html || '')
  const focus = /<main[\s>]/i.test(source) ? 'main' : /<article[\s>]/i.test(source) ? 'article' : null
  const blocks = []
  let title = ''
  let buffer = ''
  let heading = 0
  let focusDepth = 0
  let preDepth = 0
  let skip = null // { name, depth } while inside furniture
  let inTitle = false
  let cell = false

  // The next '>' at or after i, remembered so a run of '<' without one is not searched again each time
  let gtFrom = Infinity
  let gtAt = -1
  const nextGt = (i) => {
    if (!(i >= gtFrom && (gtAt === -1 || gtAt >= i))) {
      gtFrom = i
      gtAt = source.indexOf('>', i)
    }
    return gtAt
  }
  // Where a raw-text element ends (after its closing tag); the input's end when it never closes
  const skipRawText = (name, from) => {
    const close = new RegExp(`</${name}\\s*>`, 'gi')
    close.lastIndex = from
    const match = close.exec(source)
    return match ? match.index + match[0].length : source.length
  }

  const flush = () => {
    const text = preDepth ? collapsePre(decodeEntities(buffer)) : collapse(decodeEntities(buffer))
    buffer = ''
    if (!text || text === '-') return
    blocks.push(heading ? { type: 'heading', level: heading, text } : { type: 'text', text })
  }
  const reading = () => !skip && (!focus || focusDepth > 0)

  let i = 0
  while (i < source.length) {
    const lt = source.indexOf('<', i)
    const textEnd = lt === -1 ? source.length : lt
    if (textEnd > i) {
      if (inTitle) title += source.slice(i, textEnd).slice(0, 1000)
      else if (reading()) buffer += source.slice(i, textEnd)
    }
    if (lt === -1) break

    if (source.startsWith('<!--', lt)) {
      const end = source.indexOf('-->', lt + 4)
      i = end === -1 ? source.length : end + 3
      continue
    }
    TAG_NAME.lastIndex = lt + 1
    const nameMatch = source[lt + 1] === '!' || source[lt + 1] === '?' ? null : TAG_NAME.exec(source)
    const gt = nextGt(lt)
    if (gt === -1) break // an unclosed tag runs to the end of the input: nothing after it is text
    if (!nameMatch) {
      if (source[lt + 1] === '!' || source[lt + 1] === '?') i = gt + 1
      else {
        if (reading()) buffer += '<'
        i = lt + 1
      }
      continue
    }
    const raw = source.slice(lt + 1, gt)
    const name = nameMatch[1].toLowerCase()
    const closing = raw.startsWith('/')
    const opening = !closing && !raw.endsWith('/') && !VOID.has(name)
    const attrs = raw.slice(nameMatch[0].length)
    i = gt + 1

    if (opening && RAW_TEXT.has(name)) {
      i = skipRawText(name, i)
      continue
    }
    if (name === 'title' && !focusDepth && !skip) {
      inTitle = !closing
      continue
    }
    if (skip) {
      if (name === skip.name) skip.depth += closing ? -1 : (opening ? 1 : 0)
      if (skip.depth === 0) skip = null
      continue
    }
    if (opening && isFurniture(name, attrs)) {
      skip = { name, depth: 1 }
      continue
    }
    if (focus && name === focus && (opening || closing)) {
      flush()
      if (closing) focusDepth = Math.max(0, focusDepth - 1)
      else focusDepth++
      continue
    }
    if (focus && focusDepth === 0) continue

    const level = HEADING.exec(name)
    if (level) {
      flush()
      heading = closing ? 0 : Number(level[1])
      continue
    }
    if (name === 'td' || name === 'th') {
      if (opening && cell) buffer += ' | '
      cell = true
      continue
    }
    if (name === 'tr') {
      flush()
      cell = false
      continue
    }
    if (name === 'li') {
      flush()
      if (opening) buffer = '- '
      continue
    }
    if (name === 'pre') {
      flush()
      preDepth = Math.max(0, preDepth + (closing ? -1 : opening ? 1 : 0))
      continue
    }
    if (BLOCK.has(name)) flush()
  }
  flush()
  return { title: collapse(decodeEntities(title)).slice(0, 300), blocks }
}

module.exports = { htmlToBlocks, decodeEntities }
