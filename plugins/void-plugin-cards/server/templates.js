// Card templates, themes and sizes, and the check every card request goes through: a known template, theme
// and size, only that template's fields, each a string within its length (and line) limit.
const badRequest = (message) => Object.assign(new Error(message), { status: 400 })

// lines: the most non-empty lines a field may have; perLine: each line is one item (expanded and shown on its own)
const field = (key, label, { max, required = false, multiline = false, lines = null, perLine = false, mono = false } = {}) =>
  ({ key, label, max, required, multiline, lines, perLine, mono })

const TEMPLATES = {
  quote: {
    name: 'Quote',
    fields: [
      field('quote', 'Quote', { max: 1000, required: true, multiline: true }),
      field('author', 'Author', { max: 120 }),
      field('source', 'Source', { max: 160 })
    ]
  },
  title: {
    name: 'Title',
    fields: [
      field('kicker', 'Kicker', { max: 120 }),
      field('title', 'Title', { max: 300, required: true, multiline: true }),
      field('subtitle', 'Subtitle', { max: 600, multiline: true })
    ]
  },
  stat: {
    name: 'Stat',
    fields: [
      field('value', 'Value', { max: 200, required: true }),
      field('label', 'Label', { max: 300, required: true }),
      field('note', 'Note', { max: 600, multiline: true })
    ]
  },
  list: {
    name: 'List',
    fields: [
      field('title', 'Title', { max: 200 }),
      field('items', 'Items (one per line)', { max: 2000, required: true, multiline: true, lines: 10, perLine: true })
    ]
  },
  code: {
    name: 'Code snippet',
    fields: [
      field('title', 'Title', { max: 200 }),
      field('code', 'Code', { max: 4000, required: true, multiline: true, lines: 40, mono: true }),
      field('caption', 'Caption', { max: 300 })
    ]
  }
}

const THEMES = ['light', 'dark']

const SIZES = {
  square: { name: 'Square', width: 1080, height: 1080 },
  portrait: { name: 'Portrait', width: 1080, height: 1350 },
  landscape: { name: 'Landscape', width: 1920, height: 1080 }
}

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

// Line endings normalized, tabs kept (code), other control characters dropped
const cleanText = (text) => text.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '')

// One of `ids`; `fallback` when left out (required when there is no fallback)
const pick = (value, ids, name, fallback) => {
  if (value === undefined && fallback !== undefined) return fallback
  if (typeof value !== 'string' || !ids.includes(value)) throw badRequest(`${name} must be one of ${ids.join(', ')}`)
  return value
}

/** Returns { template, theme, size, fields } with every field of the template present (as '' when left out). */
const validateCard = (input) => {
  if (!isPlainObject(input)) throw badRequest('Expected a card object')
  const template = pick(input.template, Object.keys(TEMPLATES), 'template')
  const theme = pick(input.theme, THEMES, 'theme', 'light')
  const size = pick(input.size, Object.keys(SIZES), 'size', 'square')
  if (!isPlainObject(input.fields)) throw badRequest('fields must be an object')
  const defs = TEMPLATES[template].fields
  for (const key of Object.keys(input.fields)) {
    if (!defs.some(f => f.key === key)) throw badRequest(`Unknown field "${key}" for the ${template} template`)
  }
  const fields = {}
  for (const def of defs) {
    const raw = input.fields[def.key] ?? ''
    if (typeof raw !== 'string') throw badRequest(`${def.label} must be text`)
    const text = cleanText(def.multiline ? raw : raw.replace(/\n/g, ' '))
    if ([...text].length > def.max) throw badRequest(`${def.label} must be at most ${def.max} characters`)
    if (def.required && !text.trim()) throw badRequest(`${def.label} is required`)
    if (def.lines && text.split('\n').filter(l => l.trim()).length > def.lines) throw badRequest(`${def.label} may have at most ${def.lines} lines`)
    fields[def.key] = text
  }
  return { template, theme, size, fields }
}

// The template list for the page: ids, names and field definitions
const describeTemplates = () => Object.entries(TEMPLATES).map(([id, t]) => ({ id, name: t.name, fields: t.fields }))
const describeSizes = () => Object.entries(SIZES).map(([id, s]) => ({ id, ...s }))

module.exports = { TEMPLATES, THEMES, SIZES, validateCard, describeTemplates, describeSizes }
