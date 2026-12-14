// Live-coding studio for streams, first part: the operator-approved audience input. Viewers send short
// suggestions through a public page while the operator has a session open and suggestions switched on; they
// wait as pending until the operator approves (optionally edited), rejects or blocks them. Approved suggestions
// go to the approved list (server/approved.js) that later parts consume, and the latest one shows on a
// read-only OBS overlay. Nothing a viewer sends reaches a model, a renderer or the stream without approval.
// State lives in data/void-plugin-livecode/; the approved list in the plugin's "approved" queue. While a session is
// live, chat gets its state as plugin context, and other plugins hear about new sessions (server/connections.js).
const crypto = require('crypto')
const { createSanitizer } = require('./sanitize')
const { createSubmitterIds } = require('./submitter')
const { createStore } = require('./store')
const { createApprovedList } = require('./approved')
const { createPublicRouter } = require('./public-routes')
const { createOwnerRouter } = require('./owner-routes')
const { registerPages } = require('./pages')
const { createConnections } = require('./connections')

// The key that signs submitter cookies and hashes addresses, created on first use (data/.../keys.json, 0600)
const submitterIdsFrom = (ctx) => {
  let ids = null
  const file = ctx.lib.resolveInside(ctx.dataDir, 'keys.json')
  return () => {
    ids ??= ctx.lib.updateJson(file, null, (keys) => keys?.submitterKey ? keys : { submitterKey: crypto.randomBytes(32).toString('hex') }, { mode: 0o600 })
      .then(keys => createSubmitterIds({ secret: keys.submitterKey }))
      .catch(err => { ids = null; throw err })
    return ids
  }
}

function mountLivecode (app, ctx, { limits } = {}) {
  const { express, queue, broadcast, chatContext, bus } = ctx.services
  if (!queue || !broadcast) throw new Error('void-plugin-livecode needs the queue and broadcast capabilities')
  const { lib } = ctx
  const store = createStore({ file: lib.resolveInside(ctx.dataDir, 'state.json'), lib })
  const approved = createApprovedList(queue)
  const sanitizer = createSanitizer({ detectInjection: lib.detectInjection, scrubSecrets: lib.scrubSecrets, HttpError: lib.HttpError })
  const onChange = () => broadcast('changed', {})
  const connections = createConnections({ store, approved, chatContext, bus, log: ctx.log })

  // Public routes first: the owner router below demands the owner key for everything that reaches it
  app.use(ctx.apiPath, createPublicRouter({
    express,
    store,
    sanitizer,
    submitters: submitterIdsFrom(ctx),
    lib,
    apiPath: ctx.apiPath,
    limits,
    onSuggestion: (item) => {
      if (item.signals.length) ctx.log.info(`⚠️ Suggestion ${item.id} flagged: ${item.signals.join(', ')}`)
      onChange()
    }
  }))
  app.use(ctx.apiPath, createOwnerRouter({ express, store, approved, sanitizer, lib, audit: ctx.audit, requireOwner: ctx.guards.requireOwner, onChange, connections }))
  registerPages(app, { mountPath: ctx.mountPath, apiPath: ctx.apiPath })
  ctx.log.info(`📡 Live code mounted at ${ctx.apiPath}; audience page ${ctx.mountPath}/join, overlay ${ctx.mountPath}/obs`)
}

module.exports = function livecodePlugin (app, ctx) {
  mountLivecode(app, ctx)
}
module.exports.mountLivecode = mountLivecode
