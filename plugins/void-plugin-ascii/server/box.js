// Text in a border. The box is as narrow as its content (and title) allow and never wider than `width`;
// longer lines wrap at spaces, and a word that still does not fit is split. Widths count code points, so
// wide characters (CJK, emoji) can push a right border out of line.
const { fail, checkArgs, string, integer, oneOf, cleanText } = require('./args')

const STYLES = {
  single: { tl: '┌', tr: '┐', bl: '└', br: '┘', h: '─', v: '│' },
  double: { tl: '╔', tr: '╗', bl: '╚', br: '╝', h: '═', v: '║' },
  rounded: { tl: '╭', tr: '╮', bl: '╰', br: '╯', h: '─', v: '│' },
  heavy: { tl: '┏', tr: '┓', bl: '┗', br: '┛', h: '━', v: '┃' },
  ascii: { tl: '+', tr: '+', bl: '+', br: '+', h: '-', v: '|' }
}
const ALIGNS = ['left', 'center', 'right']
const MAX_TEXT = 4000
const MAX_LINES = 100

const len = (s) => [...s].length

// Wraps one line to `width` code points at spaces, splitting words longer than the width
const wrap = (line, width) => {
  if (len(line) <= width) return [line]
  const out = []
  let current = ''
  for (const word of line.split(' ')) {
    const candidate = current ? `${current} ${word}` : word
    if (len(candidate) <= width) { current = candidate; continue }
    if (current) out.push(current)
    let rest = [...word]
    while (rest.length > width) { out.push(rest.slice(0, width).join('')); rest = rest.slice(width) }
    current = rest.join('')
  }
  out.push(current)
  return out
}

const alignLine = (line, width, align) => {
  const room = width - len(line)
  if (align === 'right') return ' '.repeat(room) + line
  if (align === 'center') {
    const left = Math.floor(room / 2)
    return ' '.repeat(left) + line + ' '.repeat(room - left)
  }
  return line + ' '.repeat(room)
}

const box = (args = {}) => {
  checkArgs(args, ['text', 'style', 'padding', 'align', 'title', 'width'])
  const text = cleanText(string(args.text, 'text', { max: MAX_TEXT, required: true }))
  const style = STYLES[oneOf(args.style, 'style', Object.keys(STYLES), 'single')]
  const padding = integer(args.padding, 'padding', { min: 0, max: 4, fallback: 1 })
  const align = oneOf(args.align, 'align', ALIGNS, 'left')
  const title = cleanText(string(args.title, 'title', { max: 60 })).replace(/\n/g, ' ').trim()
  const width = integer(args.width, 'width', { min: 10, max: 160, fallback: 80 })

  const textWidth = width - 2 - 2 * padding
  if (title && len(title) + 4 > width - 2) fail('title is too long for the box width')
  const lines = text.split('\n').map(l => l.trimEnd()).flatMap(l => wrap(l, textWidth))
  if (lines.length > MAX_LINES) fail(`text makes more than ${MAX_LINES} lines`)

  const inner = Math.max(Math.max(...lines.map(len)) + 2 * padding, title ? len(title) + 4 : 0)
  const contentWidth = inner - 2 * padding
  const pad = ' '.repeat(padding)
  const top = title
    ? `${style.tl}${style.h} ${title} ${style.h.repeat(inner - len(title) - 3)}${style.tr}`
    : `${style.tl}${style.h.repeat(inner)}${style.tr}`
  return [
    top,
    ...lines.map(l => `${style.v}${pad}${alignLine(l, contentWidth, align)}${pad}${style.v}`),
    `${style.bl}${style.h.repeat(inner)}${style.br}`
  ].join('\n')
}

module.exports = { box, STYLES: Object.keys(STYLES), ALIGNS, MAX_TEXT }
