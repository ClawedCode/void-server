// The ascii text tools (banner, box, decorate, chart): pure, deterministic, strict about their arguments and
// bounded in what they accept and produce.
const test = require('node:test')
const assert = require('node:assert/strict')
const { banner, box, decorate, chart, TOOLS } = require('../server/tools')
const FONT = require('../font/ansi-shadow.json')

const width = (line) => [...line].length
const rowsOf = (text) => text.split('\n')

test('banner draws text in the bundled block font, case-insensitively', () => {
  const expected = FONT.glyphs.H.map((row, i) => `${row}${FONT.glyphs.I[i]}`.trimEnd()).join('\n')
  assert.equal(banner({ text: 'HI' }), expected)
  assert.equal(banner({ text: 'hi' }), expected)
  assert.equal(rowsOf(expected).length, FONT.height)
})

test('banner wraps words to the width and never exceeds it', () => {
  const out = banner({ text: 'HELLO WORLD', width: 50 })
  const rows = rowsOf(out)
  assert.equal(rows.length, FONT.height * 2)
  assert.ok(rows.every(r => width(r) <= 50))
  // A word wider than the width is split between letters
  const split = rowsOf(banner({ text: 'WWWWWW', width: 30 }))
  assert.ok(split.length > FONT.height)
  assert.ok(split.every(r => width(r) <= 30))
  // Explicit line breaks are kept
  assert.equal(rowsOf(banner({ text: 'A\nB' })).length, FONT.height * 2)
})

test('banner refuses unsupported characters, long text and bad arguments', () => {
  assert.throws(() => banner({ text: 'café ✓' }), /Unsupported characters: É, ✓/)
  assert.throws(() => banner({ text: 'x'.repeat(41) }), /at most 40/)
  assert.throws(() => banner({ text: '' }), /text/)
  assert.throws(() => banner({}), /text/)
  assert.throws(() => banner({ text: 'A', width: 5 }), /width/)
  assert.throws(() => banner({ text: 'A', font: 'big' }), /Unknown argument "font"/)
  assert.throws(() => banner({ text: 'A\nB\nC\nD\nE' }), /lines/)
})

test('box draws each border style around the text', () => {
  assert.equal(box({ text: 'hi', style: 'double' }), '╔════╗\n║ hi ║\n╚════╝')
  assert.equal(box({ text: 'hi' }), '┌────┐\n│ hi │\n└────┘')
  assert.equal(box({ text: 'hi', style: 'rounded', padding: 0 }), '╭──╮\n│hi│\n╰──╯')
  assert.equal(box({ text: 'hi', style: 'heavy' }), '┏━━━━┓\n┃ hi ┃\n┗━━━━┛')
  assert.equal(box({ text: 'hi', style: 'ascii' }), '+----+\n| hi |\n+----+')
})

test('box aligns lines, takes a title and keeps every line the same width', () => {
  const out = box({ text: 'one\nthree', align: 'right' })
  assert.equal(out, '┌───────┐\n│   one │\n│ three │\n└───────┘')
  assert.equal(box({ text: 'a\nabc', align: 'center' }).split('\n')[1], '│  a  │')
  const titled = box({ text: 'hi', title: 'Note' })
  assert.equal(titled, '┌─ Note ─┐\n│ hi     │\n└────────┘')
  const wrapped = rowsOf(box({ text: 'the quick brown fox jumps over the lazy dog', width: 20 }))
  assert.ok(wrapped.length > 3)
  assert.ok(wrapped.every(r => width(r) === width(wrapped[0]) && width(r) <= 20))
  // Tabs become spaces and other control characters are dropped
  assert.equal(box({ text: 'a\tb\u0007', padding: 0 }), '┌────┐\n│a  b│\n└────┘')
})

test('box refuses unknown styles and oversized input', () => {
  assert.throws(() => box({ text: 'x', style: 'fancy' }), /style must be one of single, double, rounded, heavy, ascii/)
  assert.throws(() => box({ text: 'x'.repeat(4001) }), /at most 4000/)
  assert.throws(() => box({ text: 'x', padding: 9 }), /padding/)
  assert.throws(() => box({ text: 'x', title: 'y'.repeat(61) }), /title/)
  assert.throws(() => box({ text: Array.from({ length: 101 }, () => 'l').join('\n') }), /lines/)
})

test('decorate maps letters and digits to Unicode styles, including the reserved code points', () => {
  assert.equal(decorate({ text: 'Ab1!', style: 'bold' }), '𝐀𝐛𝟏!')
  assert.equal(decorate({ text: 'hi', style: 'italic' }), 'ℎ𝑖')
  assert.equal(decorate({ text: 'BEeo', style: 'script' }), 'ℬℰℯℴ')
  assert.equal(decorate({ text: 'CHz', style: 'fraktur' }), 'ℭℌ𝔷')
  assert.equal(decorate({ text: 'a1', style: 'monospace' }), '𝚊𝟷')
  assert.equal(decorate({ text: 'Hello, World', style: 'smallcaps' }), 'ʜᴇʟʟᴏ, ᴡᴏʀʟᴅ')
  assert.equal(decorate({ text: 'A1z0', style: 'circled' }), 'Ⓐ①ⓩ⓪')
  assert.equal(decorate({ text: 'é ✓', style: 'bold' }), 'é ✓')
  assert.throws(() => decorate({ text: 'x', style: 'comic' }), /style must be one of/)
  assert.throws(() => decorate({ text: 'x'.repeat(501), style: 'bold' }), /at most 500/)
})

test('sparklines scale to the range and downsample to the width', () => {
  assert.equal(chart({ type: 'sparkline', values: [1, 2, 3, 4, 5, 6, 7, 8] }), '▁▂▃▄▅▆▇█')
  assert.equal(chart({ type: 'sparkline', values: [5, 5, 5] }), '▄▄▄')
  const long = chart({ type: 'sparkline', values: Array.from({ length: 300 }, (_, i) => i), width: 20 })
  assert.equal(width(long), 20)
  assert.equal(long[0], '▁')
  assert.equal([...long].pop(), '█')
})

test('bar charts label rows, scale bars and fit the width', () => {
  const out = chart({ type: 'bar', values: [1, 2], labels: ['a', 'bb'], width: 20 })
  assert.deepEqual(rowsOf(out), [
    'a  │███████        1',
    'bb │██████████████ 2'
  ])
  const many = rowsOf(chart({ values: [3, 0, 7.25, 1e6], width: 40 }))
  assert.equal(many.length, 4)
  // Eighth blocks for the remainder: 1/4 of 9 cells is 2 full cells and a quarter
  assert.equal(chart({ values: [1, 4], width: 12 }), '│██▎       1\n│█████████ 4')
  assert.ok(many.every(r => width(r) <= 40))
  assert.match(many[3], /1000000$/)
  assert.throws(() => chart({ values: [1, -1] }), /negative/)
  assert.throws(() => chart({ values: [1, 2], labels: ['a'] }), /labels/)
})

test('line plots are bounded by width and height and mark the range', () => {
  const rows = rowsOf(chart({ type: 'line', values: [0, 1, 4, 9, 16, 9, 4, 1, 0], height: 5, width: 30 }))
  assert.equal(rows.length, 6) // five plot rows and the axis
  assert.ok(rows.every(r => width(r) <= 30))
  assert.match(rows[0], /^16 ┤/)
  assert.match(rows[4], /^ 0 ┤/)
  assert.match(rows[5], /^ {3}└─+$/)
  assert.equal(rows.join('').split('•').length - 1, 9)
  const wide = rowsOf(chart({ type: 'line', values: Array.from({ length: 400 }, (_, i) => Math.sin(i / 20)), width: 40 }))
  assert.ok(wide.every(r => width(r) <= 40))
})

test('chart refuses bad series and arguments', () => {
  assert.throws(() => chart({ values: [] }), /values/)
  assert.throws(() => chart({ values: [1, 'x'] }), /values/)
  assert.throws(() => chart({ values: [1, 1e300] }), /values/)
  assert.throws(() => chart({ type: 'pie', values: [1] }), /type must be one of bar, sparkline, line/)
  assert.throws(() => chart({ values: Array.from({ length: 51 }, () => 1) }), /at most 50/)
  assert.throws(() => chart({ type: 'line', values: Array.from({ length: 501 }, () => 1) }), /at most 500/)
  assert.throws(() => chart({ type: 'line', values: [1, 2], height: 50 }), /height/)
})

test('the tools are pure text tools with strict object schemas and an accessibility note', () => {
  assert.deepEqual(TOOLS.map(t => t.name), ['banner', 'box', 'decorate', 'chart'])
  for (const tool of TOOLS) {
    assert.equal(tool.pure, true)
    assert.equal(tool.inputSchema.type, 'object')
    assert.equal(tool.inputSchema.additionalProperties, false)
    assert.ok(tool.description.length <= 1000)
  }
  assert.match(TOOLS.find(t => t.name === 'decorate').description, /screen readers/)
})
