// Knowledge plugin: server entry. The owner adds Wikipedia articles and web pages (documentation) as reference
// sources; each is fetched once through the SSRF-safe web capability, cleaned as untrusted text, cut into passages
// and stored as memories in the plugin's own scope (memoryScope capability, source "web"). Refreshing a source
// records a new revision whose changed passages supersede the old ones. Matching passages are offered to chat
// (chatContext capability). Nothing is fetched until the owner adds or refreshes a source, or asks for a source to be
// checked on a schedule (scheduled.js, through the schedule capability; off for every source by default). See README.md.
const { createSourceStore } = require('./store')
const { createIngest } = require('./ingest')
const { createKnowledgeContext, registerKnowledgeContext } = require('./context')
const { createRouter } = require('./routes')
const { createScheduledRefresh, JOB } = require('./scheduled')

module.exports = function knowledgePlugin (app, ctx) {
  const { express, web, memoryScope, chatContext, schedule } = ctx.services
  if (!web || !memoryScope || !schedule) throw new Error('void-plugin-knowledge needs the web, memoryScope and schedule capabilities')
  const store = createSourceStore({ file: ctx.lib.resolveInside(ctx.dataDir, 'sources.json'), lib: ctx.lib })
  const ingest = createIngest({ store, memoryScope, web, lib: ctx.lib, log: ctx.log.info })
  const context = createKnowledgeContext({ store, memoryScope })
  registerKnowledgeContext({ chatContext, context })
  const scheduled = createScheduledRefresh({ store, ingest, memoryScope, audit: ctx.audit, lib: ctx.lib, log: ctx.log.info })
  // One job for every scheduled source; it does nothing until the owner sets an interval on a source
  schedule.register({ ...JOB, run: ({ signal, log }) => scheduled.runDue({ signal, log }) })
  app.use(ctx.apiPath, createRouter({
    express,
    store,
    ingest,
    scheduled,
    schedule,
    context,
    memoryScope,
    web,
    lib: ctx.lib,
    audit: ctx.audit,
    requireOwner: ctx.guards.requireOwner
  }))
  ctx.log.info(`📚 Knowledge API mounted at ${ctx.apiPath}`)
}
