// Banner text in the plugin's bundled block font (font/ansi-shadow.json, the same font as the ASCII page).
// Words are packed greedily into lines no wider than `width`; a word wider than that is split between letters.
const FONT = require('../font/ansi-shadow.json')
const { fail, checkArgs, string, integer } = require('./args')

const MAX_TEXT = 40
const MAX_LINES = 4
const glyphWidth = (char) => [...FONT.glyphs[char][0]].length

// One line of characters drawn as FONT.height rows, trailing spaces trimmed
const draw = (chars) => FONT.glyphs.A.map((_, row) => chars.map(c => FONT.glyphs[c][row]).join('').trimEnd())

// Splits one line of text into runs of characters that each fit the width
const pack = (line, width) => {
  const runs = []
  let current = []
  let used = 0
  const flush = () => { if (current.length) runs.push(current); current = []; used = 0 }
  for (const word of line.split(' ').filter(Boolean)) {
    const chars = [...word]
    const wordWidth = chars.reduce((sum, c) => sum + glyphWidth(c), 0)
    const gap = current.length ? glyphWidth(' ') : 0
    if (used + gap + wordWidth <= width) {
      if (gap) current.push(' ')
      current.push(...chars)
      used += gap + wordWidth
      continue
    }
    flush()
    for (const c of chars) {
      if (used + glyphWidth(c) > width) flush()
      current.push(c)
      used += glyphWidth(c)
    }
  }
  flush()
  return runs
}

const banner = (args = {}) => {
  checkArgs(args, ['text', 'width'])
  const text = string(args.text, 'text', { max: MAX_TEXT, required: true }).toUpperCase()
  const width = integer(args.width, 'width', { min: 20, max: 200, fallback: 80 })
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  if (lines.length > MAX_LINES) fail(`text may have at most ${MAX_LINES} lines`)
  const unsupported = [...new Set([...text.replace(/\n/g, '')].filter(c => !Object.hasOwn(FONT.glyphs, c)))]
  if (unsupported.length) fail(`Unsupported characters: ${unsupported.slice(0, 10).join(', ')} (letters, digits and common punctuation only)`)
  return lines.flatMap(line => pack(line, width)).flatMap(draw).join('\n')
}

module.exports = { banner, MAX_TEXT }
