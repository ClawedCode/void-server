// Cards plugin: server entry. Neutral text cards (quote, title, stat, list, code) filled with owner text,
// with inline {{@plugin.tool ...}} calls expanded through the tools capability, rendered to PNG by the
// sandboxed renderer (render capability) and kept in data/void-plugin-cards/renders/.
const { createCardBuilder } = require('./cards')
const { createRenderStore } = require('./store')
const { createRouter } = require('./routes')

module.exports = function cardsPlugin (app, ctx) {
  const { express, render, tools } = ctx.services
  if (!render || !tools) throw new Error('void-plugin-cards needs the render and tools capabilities')
  const store = createRenderStore({ dir: ctx.lib.resolveInside(ctx.dataDir, 'renders'), lib: ctx.lib })
  app.use(ctx.apiPath, createRouter({
    express,
    build: createCardBuilder({ tools }),
    store,
    render,
    tools,
    lib: ctx.lib,
    audit: ctx.audit,
    requireOwner: ctx.guards.requireOwner
  }))
  ctx.log.info(`🃏 Cards API mounted at ${ctx.apiPath}`)
}
