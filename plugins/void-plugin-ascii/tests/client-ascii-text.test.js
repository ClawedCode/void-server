// The ASCII generator page's renderer (client/lib/ascii-text.js) and the block font it draws with.
const test = require('node:test')
const assert = require('node:assert/strict')
const FONT = require('../font/ansi-shadow.json')

const load = () => import('../client/lib/ascii-text.js')
const width = (row) => [...row].length

test('every glyph has font.height rows of one width, so the characters after it stay aligned', () => {
  for (const [char, rows] of Object.entries(FONT.glyphs)) {
    assert.equal(rows.length, FONT.height, `glyph ${JSON.stringify(char)} row count`)
    assert.equal(new Set(rows.map(width)).size, 1, `glyph ${JSON.stringify(char)} has rows of unequal width`)
  }
})

test('generateAsciiText draws a short string exactly', async () => {
  const { generateAsciiText } = await load()
  assert.equal(generateAsciiText('Hi_!', FONT), [
    '██╗  ██╗██╗         ██╗',
    '██║  ██║██║         ██║',
    '███████║██║         ██║',
    '██╔══██║██║         ╚═╝',
    '██║  ██║██║████████ ██╗',
    '╚═╝  ╚═╝╚═╝╚═══════╝╚═╝'
  ].join('\n'))
})

test('generateAsciiText draws an unknown character as a space and keeps every row the same width', async () => {
  const { generateAsciiText } = await load()
  assert.equal(generateAsciiText('AéB', FONT), generateAsciiText('A B', FONT))
  const rows = generateAsciiText(`${Object.keys(FONT.glyphs).join('')}`, FONT).split('\n')
  assert.equal(rows.length, FONT.height)
  assert.equal(new Set(rows.map(width)).size, 1)
  assert.equal(generateAsciiText('', FONT), '\n'.repeat(FONT.height - 1))
})
