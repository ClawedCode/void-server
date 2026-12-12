// Card HTML: one self-contained page per card (inline CSS, system fonts, no scripts, no external loads,
// enforced by a Content-Security-Policy). Every piece of owner text and tool output is HTML-escaped and only
// ever placed in element content; the only values written into attributes are numbers computed here.
// Font sizes step down with text length, and tool output blocks (banners, boxes, charts) are sized so their
// longest line fits the card, which keeps the page free of layout scripts.
const { SIZES } = require('./templates')

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
const escapeHtml = (text) => String(text).replace(/[&<>"']/g, c => ESCAPES[c])

const PADDING = 96
const MONO_WIDTH = 0.6 // advance of a monospace glyph, in em
const MONO_LINE = 1.15 // code
const ART_LINE = 1 // tool output: box-drawing and block characters only join up at a line height of 1

const FONTS = {
  sans: "-apple-system, 'Segoe UI', 'Helvetica Neue', Helvetica, Arial, sans-serif",
  serif: "Georgia, 'Times New Roman', Times, serif",
  mono: "Menlo, Consolas, 'DejaVu Sans Mono', 'Liberation Mono', monospace"
}

// Neutral palettes, independent of the app theme so a card looks the same whatever the owner's UI theme is
const PALETTES = {
  light: { bg: '#f6f5f1', fg: '#1d1d1b', muted: '#6e6c66', rule: '#d6d3cb', panel: '#ebe9e3', error: '#9a3412' },
  dark: { bg: '#161616', fg: '#ececea', muted: '#9b9a95', rule: '#3a3a38', panel: '#232322', error: '#fdba74' }
}

const len = (s) => [...s].length
const textLength = (segments) => segments.reduce((sum, s) => sum + (s.type === 'tool' ? 0 : len(s.value)), 0)
const isEmpty = (segments) => !segments.some(s => s.value.trim())

// The first size whose length limit the text fits
const stepSize = (length, steps) => steps.find(([max]) => length <= max)[1]

// A monospace block of lines sized to fit `width` x `height` pixels, between 8px and `max`
const fitMono = (lines, { width, height, max, lineHeight = MONO_LINE }) => {
  const cols = Math.max(1, ...lines.map(len))
  const byWidth = width / (cols * MONO_WIDTH)
  const byHeight = height / (lines.length * lineHeight)
  return Math.max(8, Math.min(max, Math.floor(Math.min(byWidth, byHeight))))
}

// Escaped HTML for expanded text: multi-line tool output becomes a fitted monospace block, one-line output
// stays inline, and inline tool errors are marked so they are easy to spot
const segmentsHtml = (segments, box) => segments.map(({ type, value }) => {
  if (type === 'text') return escapeHtml(value)
  if (type === 'error') return `<span class="tool-error">${escapeHtml(value)}</span>`
  if (!value.includes('\n')) return `<span class="tool-inline">${escapeHtml(value)}</span>`
  const size = fitMono(value.split('\n'), { ...box, max: 40, lineHeight: ART_LINE })
  return `<span class="tool-block" style="font-size: ${size}px">${escapeHtml(value)}</span>`
}).join('')

const BODIES = {
  quote: ({ quote, author, source }, box) => {
    const size = stepSize(textLength(quote), [[60, 72], [120, 60], [220, 50], [400, 42], [700, 34], [Infinity, 28]])
    const by = [author, source].filter(s => !isEmpty(s)).map(s => segmentsHtml(s, box))
    return [
      '<div class="mark" aria-hidden="true">“</div>',
      `<blockquote class="quote" style="font-size: ${size}px">${segmentsHtml(quote, box)}</blockquote>`,
      by.length ? `<p class="attribution">— ${by.join(', ')}</p>` : ''
    ].join('')
  },
  title: ({ kicker, title, subtitle }, box) => {
    const size = stepSize(textLength(title), [[30, 104], [60, 88], [120, 72], [200, 58], [Infinity, 48]])
    const subSize = stepSize(textLength(subtitle), [[120, 40], [300, 34], [Infinity, 28]])
    return [
      isEmpty(kicker) ? '' : `<p class="kicker">${segmentsHtml(kicker, box)}</p>`,
      `<h1 class="title" style="font-size: ${size}px">${segmentsHtml(title, box)}</h1>`,
      '<div class="rule"></div>',
      isEmpty(subtitle) ? '' : `<p class="subtitle" style="font-size: ${subSize}px">${segmentsHtml(subtitle, box)}</p>`
    ].join('')
  },
  stat: ({ value, label, note }, box) => {
    const size = stepSize(textLength(value), [[4, 260], [8, 200], [14, 140], [24, 100], [Infinity, 72]])
    const labelSize = stepSize(textLength(label), [[40, 52], [100, 42], [Infinity, 34]])
    return [
      `<p class="value" style="font-size: ${size}px">${segmentsHtml(value, box)}</p>`,
      `<p class="label" style="font-size: ${labelSize}px">${segmentsHtml(label, box)}</p>`,
      isEmpty(note) ? '' : `<p class="note">${segmentsHtml(note, box)}</p>`
    ].join('')
  },
  list: ({ title, items }, box) => {
    const total = items.reduce((sum, item) => sum + textLength(item), 0)
    const size = stepSize(total, [[150, 48], [400, 40], [800, 34], [Infinity, 28]])
    return [
      isEmpty(title) ? '' : `<h2 class="list-title">${segmentsHtml(title, box)}</h2>`,
      `<ul class="items" style="font-size: ${size}px">${items.map(item => `<li>${segmentsHtml(item, box)}</li>`).join('')}</ul>`
    ].join('')
  },
  code: ({ title, code, caption }, box) => {
    // The code panel's own padding (32px a side) comes off the room the lines have
    const plain = code.map(s => s.value).join('')
    const size = fitMono(plain.split('\n'), { width: box.width - 64, height: box.height * 0.7, max: 36 })
    return [
      isEmpty(title) ? '' : `<h2 class="code-title">${segmentsHtml(title, box)}</h2>`,
      `<pre class="code" style="font-size: ${size}px">${segmentsHtml(code, box)}</pre>`,
      isEmpty(caption) ? '' : `<p class="caption">${segmentsHtml(caption, box)}</p>`
    ].join('')
  }
}

const style = ({ width, height }) => {
  const palette = (name) => Object.entries(PALETTES[name]).map(([k, v]) => `--${k}: ${v};`).join(' ')
  return `
* { box-sizing: border-box; margin: 0; padding: 0; }
html, body { width: ${width}px; height: ${height}px; overflow: hidden; }
.theme-light { ${palette('light')} }
.theme-dark { ${palette('dark')} }
.card { width: ${width}px; height: ${height}px; padding: ${PADDING}px; display: flex; flex-direction: column; justify-content: center; gap: 36px; overflow: hidden; background: var(--bg); color: var(--fg); font-family: ${FONTS.sans}; font-size: 32px; line-height: 1.35; white-space: pre-wrap; overflow-wrap: anywhere; }
.tool-block { display: inline-block; white-space: pre; overflow-wrap: normal; font-family: ${FONTS.mono}; line-height: ${ART_LINE}; vertical-align: top; }
.tool-inline { white-space: pre; }
.tool-error { font-family: ${FONTS.mono}; font-size: 0.6em; color: var(--error); border: 2px dashed var(--error); padding: 0 0.3em; }
.mark { font-family: ${FONTS.serif}; font-size: 180px; line-height: 0.5; height: 70px; color: var(--muted); }
.quote { font-family: ${FONTS.serif}; line-height: 1.3; }
.attribution, .kicker, .note, .caption { color: var(--muted); }
.kicker { font-size: 30px; text-transform: uppercase; letter-spacing: 0.14em; }
.title { font-weight: 700; line-height: 1.08; letter-spacing: -0.01em; }
.rule { width: 120px; height: 6px; background: var(--fg); flex: none; }
.subtitle { color: var(--muted); }
.value { font-weight: 800; line-height: 1; letter-spacing: -0.03em; }
.label { font-weight: 600; }
.list-title, .code-title { font-size: 56px; font-weight: 700; line-height: 1.1; }
.items { list-style: none; display: flex; flex-direction: column; gap: 0.5em; }
.items li { position: relative; padding-left: 1.2em; }
.items li::before { content: ''; position: absolute; left: 0; top: 0.5em; width: 0.42em; height: 0.42em; background: var(--fg); }
.code { font-family: ${FONTS.mono}; line-height: ${MONO_LINE}; white-space: pre; overflow: hidden; background: var(--panel); border: 2px solid var(--rule); border-radius: 16px; padding: 32px; }
.code .tool-block { font-size: 1em !important; }
`
}

/**
 * The card page. fields holds expanded segments per field ({ type, value }[]); the list template's `items`
 * is an array of segment lists, one per item.
 */
const buildCardHtml = ({ template, theme, size, fields }) => {
  const dims = SIZES[size]
  const box = { width: dims.width - 2 * PADDING, height: dims.height - 2 * PADDING }
  return [
    '<!DOCTYPE html>',
    '<html lang="en"><head><meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">`,
    `<style>${style(dims)}</style></head>`,
    `<body><main class="card theme-${theme} tpl-${template}">${BODIES[template](fields, box)}</main></body></html>`
  ].join('')
}

module.exports = { escapeHtml, buildCardHtml }
