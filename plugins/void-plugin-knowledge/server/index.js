// Knowledge plugin: server entry. The owner adds Wikipedia articles and web pages (documentation) as reference
// sources; each is fetched once through the SSRF-safe web capability, cleaned as untrusted text, cut into passages
// and stored as memories in the plugin's own scope (memoryScope capability, source "web"). Refreshing a source
// records a new revision whose changed passages supersede the old ones. Matching passages are offered to chat
// (chatContext capability). Nothing is fetched until the owner adds or refreshes a source. See README.md.
const { createSourceStore } = require('./store')
const { createIngest } = require('./ingest')
const { createKnowledgeContext, registerKnowledgeContext } = require('./context')
const { createRouter } = require('./routes')

module.exports = function knowledgePlugin (app, ctx) {
  const { express, web, memoryScope, chatContext } = ctx.services
  if (!web || !memoryScope) throw new Error('void-plugin-knowledge needs the web and memoryScope capabilities')
  const store = createSourceStore({ file: ctx.lib.resolveInside(ctx.dataDir, 'sources.json'), lib: ctx.lib })
  const ingest = createIngest({ store, memoryScope, web, lib: ctx.lib, log: ctx.log.info })
  const context = createKnowledgeContext({ store, memoryScope })
  registerKnowledgeContext({ chatContext, context })
  app.use(ctx.apiPath, createRouter({
    express,
    store,
    ingest,
    context,
    memoryScope,
    web,
    lib: ctx.lib,
    audit: ctx.audit,
    requireOwner: ctx.guards.requireOwner
  }))
  ctx.log.info(`📚 Knowledge API mounted at ${ctx.apiPath}`)
}
