// Peer chat plugin: server entry. Direct messages between this server and its federation peers, carried by the
// federation capability (sealed to the peer's server key, signed with this server's), kept in
// data/void-plugin-chat/. Off until the owner turns it on; only verified or explicitly allowed peers take part.
// A received message tells the open page which conversation changed (broadcast "chat:message" with the peer's
// server ID only); there is no notification, sound, badge, presence, typing or read state.
const { createStore } = require('./store')
const { createRateLimiter } = require('./policy')
const { createChat, KIND } = require('./chat')
const { createRouter } = require('./routes')

module.exports = function peerChatPlugin (app, ctx) {
  const { express, federation, broadcast } = ctx.services
  if (!federation) throw new Error('void-plugin-chat needs the federation capability')

  const store = createStore({ dataDir: ctx.dataDir, lib: ctx.lib })
  const chat = createChat({
    federation,
    store,
    limiter: createRateLimiter(),
    lib: ctx.lib,
    notify: (serverId) => broadcast?.('message', { serverId }),
    log: ctx.log
  })
  federation.onMessage(KIND, chat.receive)

  app.use(ctx.apiPath, createRouter({
    express,
    federation,
    store,
    chat,
    lib: ctx.lib,
    audit: ctx.audit,
    requireOwner: ctx.guards.requireOwner
  }))
  ctx.log.info(`💬 Peer chat API mounted at ${ctx.apiPath}`)
}
