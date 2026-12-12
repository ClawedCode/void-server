// Builds a card from a request: validate, expand inline {{@plugin.tool ...}} calls field by field (list items
// line by line) with one call budget for the whole card, then fill the template. Resolves { card, html,
// calls, errors } where errors are the inline tool errors, each with the field it came from.
const { TEMPLATES, validateCard } = require('./templates')
const { buildCardHtml } = require('./html')

const MAX_CALLS = 16

const createCardBuilder = ({ tools }) => async (input) => {
  const card = validateCard(input)
  const errors = []
  let calls = 0

  const expand = async (key, text) => {
    const result = await tools.expandInline(text, { maxCalls: MAX_CALLS - calls })
    calls += result.calls
    errors.push(...result.errors.map(e => ({ field: key, name: e.name, message: e.message })))
    return result.segments
  }

  const fields = {}
  for (const def of TEMPLATES[card.template].fields) {
    const text = card.fields[def.key]
    if (!def.perLine) {
      fields[def.key] = await expand(def.key, text)
      continue
    }
    fields[def.key] = []
    for (const line of text.split('\n').filter(l => l.trim())) fields[def.key].push(await expand(def.key, line))
  }
  return { card, html: buildCardHtml({ ...card, fields }), calls, errors }
}

module.exports = { createCardBuilder }
