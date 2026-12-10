// HTML escaping for turn cards. Every user- or model-supplied string goes through escapeHtml
// before it reaches a card; formatNarration escapes first and only then applies the narration
// markup, so markup can never smuggle raw HTML in.
const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }

/** @param {unknown} value @returns {string} */
const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, ch => ESCAPES[ch])

// Narration markup, applied in order to already-escaped text
const MARKUP = [
  [/\{\{\{([^}]+)\}\}\}/g, '<span class="phosphor-glow">$1</span>'],
  [/\|\|\|([^|]+)\|\|\|/g, '<div class="frozen-cursor-block"><span class="frozen-text">$1</span><span class="frozen-cursor">█</span></div>'],
  [/\[\[\[([^\]]+)\]\]\]/g, '<span class="glow-accent">$1</span>'],
  [/\[\[([^\]]+)\]\]/g, '<span class="glow-base">$1</span>'],
  [/\*\*YOU ARE UNCONSCIOUS\*\*/g, '<div class="mud-status-notification unconscious">YOU ARE UNCONSCIOUS</div>'],
  [/\*\*YOU ARE CONSCIOUS\*\*/g, '<div class="mud-status-notification conscious">YOU ARE CONSCIOUS</div>'],
  [/\*\*([^*]+)\*\*/g, '<strong>$1</strong>'],
  [/\*([^*\n]+)\*/g, '<em class="glow-code">$1</em>']
]

/**
 * Escaped narration with `{{{x}}}`, `|||x|||`, `[[[x]]]`, `[[x]]`, `**x**` and `*x*` turned
 * into styled spans; line breaks are kept (the card styles use pre-wrap).
 * @param {unknown} text
 * @returns {string}
 */
const formatNarration = (text) => MARKUP
  .reduce((html, [pattern, replacement]) => html.replace(pattern, replacement), escapeHtml(text))
  .split('\n')
  .map(line => line.trim())
  .join('\n')

// Owner-authored CSS/JS inlined into a <style>/<script> element must not close that element early
const inlineSafe = (source, tag) => String(source ?? '').replace(new RegExp(`</(${tag})`, 'gi'), '<\\/$1')

module.exports = { escapeHtml, formatNarration, inlineSafe }
