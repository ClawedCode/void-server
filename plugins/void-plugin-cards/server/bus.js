// The cards plugin on the plugin bus (bus capability): other plugins render a card with `cards.render`, declared in
// manifest.json with its input and output schemas. Text that arrives over the bus is not the owner's typing, so
// inline {{@plugin.tool ...}} calls in it never run: every field is set as literal text. Renders are expensive
// (a sandboxed Chromium page), so bus renders have their own limit on top of the bus's per-caller limits.
const { createCardBuilder } = require('./cards')
const { SIZES } = require('./templates')

const BUS_RENDERS_PER_MINUTE = 10
const literalTools = { expandInline: async (text) => ({ segments: [{ type: 'text', value: text }], calls: 0, errors: [] }) }

function registerBusMethods ({ bus, store, render, log, now = Date.now }) {
  const build = createCardBuilder({ tools: literalTools })
  let recent = []

  bus.handle('render', async (input, { from }) => {
    const t = now()
    recent = recent.filter(at => t - at < 60_000)
    if (recent.length >= BUS_RENDERS_PER_MINUTE) {
      throw Object.assign(new Error(`At most ${BUS_RENDERS_PER_MINUTE} cards a minute over the bus`), { status: 429 })
    }
    recent.push(t)
    const { card, html } = await build(input)
    const { width, height } = SIZES[card.size]
    const png = await render.htmlToPng(html, { width, height })
    const meta = await store.save({ card, width, height, png, requestedBy: from })
    log.info(`🃏 Rendered card ${meta.id} for ${from}`)
    const { id, template, theme, size, bytes, createdAt } = meta
    return { id, template, theme, size, width, height, bytes, createdAt }
  })
}

module.exports = { registerBusMethods, BUS_RENDERS_PER_MINUTE }
