// Calendar plugin: server entry. Local events (title, time, optional notes) kept in data/void-plugin-calendar with
// their time zone; upcoming ones offered to chat (chatContext capability) when a message is about time; a passed
// event becomes a memory only when the owner clicks Remember; iCalendar import and export. See README.md.
const { createEventStore } = require('./store')
const { registerCalendarContext } = require('./context')
const { createRouter } = require('./routes')

module.exports = function calendarPlugin (app, ctx) {
  const { express, chatContext } = ctx.services
  const store = createEventStore({ file: ctx.lib.resolveInside(ctx.dataDir, 'events.json'), lib: ctx.lib })
  registerCalendarContext({ chatContext, store })
  app.use(ctx.apiPath, createRouter({ express, store, lib: ctx.lib, audit: ctx.audit, requireOwner: ctx.guards.requireOwner }))
  ctx.log.info(`📅 Calendar API mounted at ${ctx.apiPath}`)
}
