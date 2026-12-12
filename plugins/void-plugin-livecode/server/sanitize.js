// Text checks for the livecode plugin. Audience suggestions are untrusted: the untrusted-input sanitizer's
// injection heuristics run on the text as sent (their codes are kept for the operator, never excerpts), then
// control, bidi and zero-width characters are removed, whitespace collapsed, secret shapes redacted and the
// length capped. Operator text (session titles, edits) gets the same cleaning and caps.
const MAX_TEXT = 280
const MAX_NAME = 32
const MAX_TITLE = 80
const SUGGESTION_FIELDS = new Set(['text', 'name'])

// C0/C1 controls (whitespace is collapsed separately) and format characters (bidi overrides, zero-width
// characters, BOM, tag characters); a zero-width joiner stays so emoji sequences survive.
const CONTROL = /[\u0000-\u0008\u000E-\u001F\u007F-\u009F]/g
const FORMAT = /(?!\u200D)\p{Cf}/gu

const cleanText = (value) => value.normalize('NFC').replace(CONTROL, '').replace(FORMAT, '').replace(/\s+/g, ' ').trim()

const length = (text) => [...text].length

function createSanitizer ({ detectInjection, scrubSecrets, HttpError }) {
  const bad = (message) => new HttpError(400, message)

  // Cleaned text of 1..max characters (0..max when optional; empty is then null)
  const field = (value, { name, max, optional = false }) => {
    if (optional && (value === undefined || value === null)) return null
    if (typeof value !== 'string') throw bad(`${name} must be a string`)
    const text = cleanText(value)
    if (!text && optional) return null
    if (!text) throw bad(`${name} must not be empty`)
    if (length(text) > max) throw bad(`${name} must be at most ${max} characters`)
    return text
  }

  const codes = (value) => (typeof value === 'string' ? detectInjection(value).signals.map(s => s.code) : [])

  const suggestion = (body) => {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw bad('Send a JSON object with text and an optional name')
    const unknown = Object.keys(body).find(key => !SUGGESTION_FIELDS.has(key))
    if (unknown) throw bad(`Unknown field: ${unknown}`)
    const text = field(body.text, { name: 'text', max: MAX_TEXT })
    const name = field(body.name, { name: 'name', max: MAX_NAME, optional: true })
    return {
      text: scrubSecrets(text),
      name: name && scrubSecrets(name),
      signals: [...new Set([...codes(body.text), ...codes(body.name)])]
    }
  }

  const operatorText = (value, { field: name, max }) => field(value, { name, max })

  return { suggestion, operatorText }
}

module.exports = { createSanitizer, cleanText, MAX_TEXT, MAX_NAME, MAX_TITLE }
